import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool, tx } from '../db/pool.js';
import { HttpError, isAdmin, type Actor } from './authz.js';
import { audit, publish } from './events.js';
import { touchSummary } from './summary.js';

/**
 * Reviewed, reversible merge of two contact records that are the same person.
 *  - Never automatic: candidates are only SUGGESTED; an owner/admin reviews a preview, resolves every field conflict, and types MERGE.
 *  - The survivor keeps its identity; everything attached to the duplicate moves to it. The duplicate row is kept (marked merged) so the merge can be UNDONE.
 *  - Communication restrictions follow the MOST RESTRICTIVE rule: if either person had opted out / was do-not-text / blocked, the merged person is too.
 *    A merge can never make anyone more contactable than they were.
 *  - Stale previews are refused (the token covers both contacts and their conversations).
 */
const FIELDS = ['first_name', 'last_name', 'company', 'email'] as const;
const FLAGS = ['inbound_blocked', 'outbound_blocked', 'do_not_text', 'do_not_email', 'sms_opted_out', 'email_unsubscribed'] as const;
const admin = (a: Actor) => { if (!isAdmin(a)) throw new HttpError(403, 'only the owner or an admin can merge contacts'); };
const norm = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Rows moved by id from the duplicate to the survivor (column: contact_id). A unique-constraint clash deletes the duplicate's copy (recorded). */
const CONTACT_TABLES: { table: string; conflict?: boolean }[] = [
  { table: 'notes' }, { table: 'tasks' }, { table: 'customer_boats' }, { table: 'media_assets' }, { table: 'outreach_packages' }, { table: 'payment_requests' },
  { table: 'timeline_events' }, { table: 'consent_events' }, { table: 'workflow_runs' }, { table: 'service_events' }, { table: 'broadcast_recipients', conflict: true },
];
/** Rows moved from the duplicate's conversation into the survivor's conversation when both have one on the same channel. */
const CONVERSATION_TABLES: { table: string; conflict?: boolean }[] = [
  { table: 'messages' }, { table: 'notes' }, { table: 'tasks' }, { table: 'timeline_events' }, { table: 'scheduled_sends' }, { table: 'voice_drafts' }, { table: 'assistant_drafts' },
  { table: 'notifications' }, { table: 'payment_requests' }, { table: 'service_events' }, { table: 'workflow_runs', conflict: true },
];
const DERIVED = ['match_results', 'summary_chunks', 'conversation_summaries', 'summary_state'];   // rebuilt from the merged record

interface ContactRow { id: string; updated_at: Date; merged_into: string | null; erased_at: Date | null; tags: string[]; marketing_status: string; [k: string]: any }

async function loadContact(c: Pick<PoolClient, 'query'>, ws: string, id: string, lock = false): Promise<ContactRow> {
  const r = (await c.query(`SELECT * FROM contacts WHERE id=$1 AND workspace_id=$2 ${lock ? 'FOR UPDATE' : ''}`, [id, ws])).rows[0];
  if (!r) throw new HttpError(404, 'contact not found');
  if (r.merged_into) throw new HttpError(409, 'that contact has already been merged into another record');
  if (r.erased_at) throw new HttpError(409, 'an erased contact cannot be merged');
  return r;
}
const count = async (c: Pick<PoolClient, 'query'>, sql: string, p: unknown[]) => Number((await c.query(sql, p)).rows[0].n);

export interface MergePreview {
  survivor: any; duplicate: any; conflicts: { field: string; survivor: string; duplicate: string }[]; autoFill: { field: string; value: string }[];
  restrictions: Record<string, { survivor: unknown; duplicate: unknown; merged: unknown }>; conversations: { channel: string; plan: 'fold' | 'move' }[];
  counts: Record<string, number>; warnings: string[]; token: string;
}

export async function buildPreview(c: Pick<PoolClient, 'query'>, ws: string, survivorId: string, duplicateId: string, lock = false): Promise<MergePreview> {
  if (survivorId === duplicateId) throw new HttpError(400, 'choose two different contacts');
  const [x, y] = [survivorId, duplicateId].sort(); const first = await loadContact(c, ws, x, lock); const second = await loadContact(c, ws, y, lock);   // lock in a fixed order: no deadlocks
  const s = first.id === survivorId ? first : second; const d = first.id === survivorId ? second : first;
  const conflicts: MergePreview['conflicts'] = []; const autoFill: MergePreview['autoFill'] = [];
  for (const f of FIELDS) { if (d[f] && s[f] && norm(d[f]) !== norm(s[f])) conflicts.push({ field: f, survivor: s[f], duplicate: d[f] }); else if (d[f] && !s[f]) autoFill.push({ field: f, value: d[f] }); }
  const restrictions: MergePreview['restrictions'] = {};
  for (const f of FLAGS) restrictions[f] = { survivor: s[f], duplicate: d[f], merged: !!(s[f] || d[f]) };
  const mk = s.marketing_status === 'opted_out' || d.marketing_status === 'opted_out' ? 'opted_out' : s.marketing_status === 'opt_in' && d.marketing_status === 'opt_in' ? 'opt_in' : 'opt_in_not_received';
  restrictions.marketing_status = { survivor: s.marketing_status, duplicate: d.marketing_status, merged: mk };
  const sc = (await c.query(`SELECT c.id, c.channel_id, c.revision, ch.address FROM conversations c JOIN channels ch ON ch.id=c.channel_id WHERE c.contact_id=$1`, [s.id])).rows;
  const dc = (await c.query(`SELECT c.id, c.channel_id, c.revision, ch.address FROM conversations c JOIN channels ch ON ch.id=c.channel_id WHERE c.contact_id=$1`, [d.id])).rows;
  const conversations = dc.map((r) => ({ channel: r.address as string, plan: (sc.some((q) => q.channel_id === r.channel_id) ? 'fold' : 'move') as 'fold' | 'move' }));
  const sIdent = (await c.query(`SELECT normalized, original_value FROM contact_identities WHERE contact_id=$1`, [s.id])).rows; const dIdent = (await c.query(`SELECT id, normalized FROM contact_identities WHERE contact_id=$1`, [d.id])).rows;
  const sameNumbers = dIdent.filter((i) => sIdent.some((q) => q.normalized === i.normalized)).length;
  const counts: Record<string, number> = { identitiesMoved: dIdent.length - sameNumbers, identitiesAlreadyOnSurvivor: sameNumbers, conversationsMoved: conversations.filter((q) => q.plan === 'move').length, conversationsFolded: conversations.filter((q) => q.plan === 'fold').length };
  counts.messagesMoved = dc.length ? await count(c, 'SELECT count(*) AS n FROM messages WHERE conversation_id = ANY($1::uuid[])', [dc.map((r) => r.id)]) : 0;
  for (const t of ['notes', 'tasks', 'customer_boats', 'media_assets', 'payment_requests', 'consent_events']) counts[t] = await count(c, `SELECT count(*) AS n FROM ${t} WHERE contact_id=$1`, [d.id]);
  const warnings: string[] = [];
  if (s.sms_opted_out !== d.sms_opted_out || s.do_not_text !== d.do_not_text || s.outbound_blocked !== d.outbound_blocked) warnings.push('One record is opted out / do-not-text / blocked and the other is not. The merged contact stays RESTRICTED: a merge never makes anyone more contactable.');
  if (conflicts.length) warnings.push('The two records disagree on some details. Choose which to keep for each.');
  if (sIdent.some((q) => !dIdent.some((r) => r.normalized === q.normalized)) && dIdent.some((r) => !sIdent.some((q) => q.normalized === r.normalized))) warnings.push('The records use DIFFERENT phone numbers. Make sure they are really the same person: after the merge, texts from either number go to one record.');
  const sh = sIdent.filter((q) => dIdent.some((r) => r.normalized === q.normalized)); if (sh.length && conflicts.some((q) => q.field === 'first_name' || q.field === 'last_name')) warnings.push('They share a phone number but have different names. Shared numbers can be two people (a couple, a family): only merge if you are sure.');
  if (s.import_batch_id || d.import_batch_id) warnings.push('At least one record came from an import; rolling back that import later will not remove a merged contact.');
  // The token covers what the reviewer SAW: every detail and restriction on both records, their numbers, their threads (and revisions) and what is attached. Any change invalidates the preview.
  const state = (r: ContactRow) => [...FIELDS, ...FLAGS, 'marketing_status', 'tags'].map((k) => r[k]);
  const token = createHash('sha256').update(JSON.stringify([s.id, state(s), d.id, state(d), sc.map((r) => [r.id, r.revision]), dc.map((r) => [r.id, r.revision]), sIdent.map((q) => q.normalized), dIdent.map((q) => q.normalized), counts])).digest('hex');
  const slim = (r: ContactRow, idents: { original_value?: string; normalized: string }[]) => ({ id: r.id, first_name: r.first_name, last_name: r.last_name, company: r.company, email: r.email, tags: r.tags, phones: idents.map((i) => i.original_value ?? i.normalized), created_at: r.created_at });
  const dFull = (await c.query('SELECT original_value, normalized FROM contact_identities WHERE contact_id=$1', [d.id])).rows;
  return { survivor: slim(s, sIdent), duplicate: slim(d, dFull), conflicts, autoFill, restrictions, conversations, counts, warnings, token };
}

export async function previewMerge(a: Actor, survivorId: string, duplicateId: string) { admin(a); return buildPreview(pool, a.workspaceId, survivorId, duplicateId); }

/** Move rows by id and record exactly which ones moved. `conflict`: a unique clash deletes the duplicate's row (recorded) instead of failing. */
async function relocate(c: PoolClient, snap: any, table: string, col: string, from: string, to: string, conflict: boolean) {
  const ids = (await c.query(`SELECT id FROM ${table} WHERE ${col}=$1`, [from])).rows.map((r) => r.id as string);
  if (!ids.length) return;
  const moved: string[] = []; const removed: any[] = [];
  if (!conflict) { await c.query(`UPDATE ${table} SET ${col}=$2 WHERE ${col}=$1`, [from, to]); moved.push(...ids); }
  else for (const id of ids) {
    await c.query('SAVEPOINT rel');
    try { await c.query(`UPDATE ${table} SET ${col}=$2 WHERE id=$1`, [id, to]); moved.push(id); await c.query('RELEASE SAVEPOINT rel'); }
    catch (e) { await c.query('ROLLBACK TO SAVEPOINT rel'); if ((e as { code?: string }).code !== '23505') throw e; removed.push((await c.query(`SELECT to_jsonb(t) AS r FROM ${table} t WHERE id=$1`, [id])).rows[0].r); await c.query(`DELETE FROM ${table} WHERE id=$1`, [id]); }
  }
  if (moved.length) (snap.moved ??= []).push({ table, col, from, to, ids: moved });
  if (removed.length) (snap.deleted ??= []).push({ table, rows: removed });
}

export async function mergeContacts(a: Actor, input: { survivorId: string; duplicateId: string; choices?: Record<string, 'survivor' | 'duplicate'>; token: string; confirm: string }) {
  admin(a); if (input.confirm !== 'MERGE') throw new HttpError(400, 'confirmation required: send {"confirm":"MERGE"}');
  return tx(async (c) => {
    const p = await buildPreview(c, a.workspaceId, input.survivorId, input.duplicateId, true);
    if (p.token !== input.token) throw new HttpError(409, 'these records changed since you reviewed them; review the merge again');
    const choices = input.choices ?? {}; const unresolved = p.conflicts.filter((q) => !['survivor', 'duplicate'].includes(choices[q.field] as string));
    if (unresolved.length) throw new HttpError(409, `choose which value to keep for: ${unresolved.map((q) => q.field).join(', ')}`, { unresolved: unresolved.map((q) => q.field) });
    const sId = input.survivorId; const dId = input.duplicateId;
    const s = (await c.query('SELECT * FROM contacts WHERE id=$1', [sId])).rows[0]; const d = (await c.query('SELECT * FROM contacts WHERE id=$1', [dId])).rows[0];
    const snap: any = { survivorBefore: Object.fromEntries([...FIELDS, ...FLAGS, 'marketing_status', 'tags'].map((k) => [k, s[k]])) };

    // 1. phone numbers / emails
    const dIdent = (await c.query('SELECT * FROM contact_identities WHERE contact_id=$1', [dId])).rows;
    for (const i of dIdent) {
      const clash = (await c.query('SELECT 1 FROM contact_identities WHERE contact_id=$1 AND workspace_id=$2 AND kind=$3 AND normalized=$4', [sId, a.workspaceId, i.kind, i.normalized])).rowCount;
      if (clash) { (snap.deleted ??= []).push({ table: 'contact_identities', rows: [i] }); await c.query('DELETE FROM contact_identities WHERE id=$1', [i.id]); }
      else { await c.query('UPDATE contact_identities SET contact_id=$2, is_primary=false WHERE id=$1', [i.id, sId]); (snap.moved ??= []).push({ table: 'contact_identities', col: 'contact_id', from: dId, to: sId, ids: [i.id], wasPrimary: { [i.id]: i.is_primary } }); }
    }
    // 2. conversations: same channel → fold the threads together; otherwise re-point the conversation
    const dConvs = (await c.query('SELECT * FROM conversations WHERE contact_id=$1', [dId])).rows;
    for (const dc of dConvs) {
      const sc = (await c.query('SELECT * FROM conversations WHERE contact_id=$1 AND channel_id=$2 FOR UPDATE', [sId, dc.channel_id])).rows[0];
      if (!sc) {
        await c.query('UPDATE conversations SET contact_id=$2, revision=revision+1 WHERE id=$1', [dc.id, sId]);
        (snap.repointed ??= []).push(dc.id);
        // The survivor now owns this thread: its identity pointer follows the moved identity (unchanged id). Anything queued from automation is fenced out by the revision bump.
        continue;
      }
      for (const t of CONVERSATION_TABLES) await relocate(c, snap, t.table, 'conversation_id', dc.id, sc.id, !!t.conflict);
      const reads = (await c.query('SELECT to_jsonb(r) AS r FROM conversation_reads r WHERE conversation_id=$1', [dc.id])).rows.map((r) => r.r);
      if (reads.length) { (snap.deleted ??= []).push({ table: 'conversation_reads', rows: reads }); await c.query('DELETE FROM conversation_reads WHERE conversation_id=$1', [dc.id]); }
      // Merge thread state conservatively: a person still needs a reply if either thread did; a human stays in charge if either was human.
      const resp = sc.responsibility === 'needs_our_reply' || dc.responsibility === 'needs_our_reply' ? 'needs_our_reply' : sc.responsibility;
      const mode = sc.handling_mode === dc.handling_mode ? sc.handling_mode : (['human', 'paused', 'draft_only'].find((m) => m === sc.handling_mode || m === dc.handling_mode) ?? 'human');
      const status = sc.status === 'open' || dc.status === 'open' ? 'open' : 'closed';
      await c.query(`UPDATE conversations SET responsibility=CASE WHEN $2='open' AND $3='closed' THEN 'needs_our_reply' ELSE $3 END, handling_mode=$4, status=$2, assignee_user_id=COALESCE(assignee_user_id,$5), tags=(SELECT coalesce(array_agg(DISTINCT t),'{}') FROM unnest(tags || $6::text[]) t),
        last_message_at=GREATEST(last_message_at,$7::timestamptz), last_inbound_at=GREATEST(last_inbound_at,$8::timestamptz), last_outbound_at=GREATEST(last_outbound_at,$9::timestamptz), revision=revision+1 WHERE id=$1`,
        [sc.id, status, resp, mode, dc.assignee_user_id, dc.tags, dc.last_message_at, dc.last_inbound_at, dc.last_outbound_at]);
      await c.query(`UPDATE messages SET status='suppressed', status_detail='contact_merged' WHERE conversation_id=$1 AND status='queued' AND sender_type IN ('sandra','automation')`, [sc.id]);
      (snap.folded ??= []).push({ dupConv: dc, into: sc.id });
      await c.query('DELETE FROM conversations WHERE id=$1', [dc.id]);
    }
    // 3. everything else attached to the person
    for (const t of CONTACT_TABLES) await relocate(c, snap, t.table, 'contact_id', dId, sId, !!t.conflict);
    const rl = (await c.query('SELECT broadcast_id FROM review_request_log WHERE contact_id=$1', [dId])).rows.map((r) => r.broadcast_id as string);
    for (const bid of rl) { await c.query('SAVEPOINT rrl'); try { await c.query('UPDATE review_request_log SET contact_id=$2 WHERE contact_id=$1 AND broadcast_id=$3', [dId, sId, bid]); (snap.reviewLog ??= []).push(bid); await c.query('RELEASE SAVEPOINT rrl'); } catch (e) { await c.query('ROLLBACK TO SAVEPOINT rrl'); if ((e as { code?: string }).code !== '23505') throw e; await c.query('DELETE FROM review_request_log WHERE contact_id=$1 AND broadcast_id=$2', [dId, bid]); } }
    const ol = (await c.query('UPDATE outreach_log SET contact_id=$2 WHERE contact_id=$1 RETURNING to_jsonb(outreach_log) AS r', [dId, sId])).rows.map((r) => r.r); if (ol.length) snap.outreachLog = ol;
    const pref = (await c.query('SELECT to_jsonb(p) AS r FROM contact_preferences p WHERE contact_id=$1', [dId])).rows[0];
    if (pref) { const sp = (await c.query('SELECT 1 FROM contact_preferences WHERE contact_id=$1', [sId])).rowCount; if (sp) { (snap.deleted ??= []).push({ table: 'contact_preferences', rows: [pref.r] }); await c.query('DELETE FROM contact_preferences WHERE contact_id=$1', [dId]); } else { await c.query('UPDATE contact_preferences SET contact_id=$2 WHERE contact_id=$1', [dId, sId]); snap.prefsMoved = true; } }
    const chat = (await c.query(`SELECT id FROM chat_channels WHERE contact_id=$1 AND kind='customer'`, [dId])).rows[0];
    if (chat && !(await c.query(`SELECT 1 FROM chat_channels WHERE contact_id=$1 AND kind='customer'`, [sId])).rowCount) { await c.query('UPDATE chat_channels SET contact_id=$2 WHERE id=$1', [chat.id, sId]); snap.chatChannel = chat.id; }
    for (const t of DERIVED) await c.query(`DELETE FROM ${t} WHERE contact_id=$1`, [dId]);

    // 4. the surviving record: chosen details, merged tags, most restrictive communication state
    const set: Record<string, unknown> = {};
    for (const f of FIELDS) { const ch = p.conflicts.some((q) => q.field === f) ? choices[f] : (s[f] ? 'survivor' : 'duplicate'); set[f] = ch === 'duplicate' ? d[f] : s[f]; }
    for (const f of FLAGS) set[f] = !!(s[f] || d[f]);
    set.marketing_status = p.restrictions.marketing_status.merged;
    set.tags = [...new Set([...(s.tags as string[]), ...(d.tags as string[])])];
    const cols = Object.keys(set); await c.query(`UPDATE contacts SET ${cols.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1`, [sId, ...cols.map((k) => set[k])]);
    snap.survivorAfter = set;
    await c.query('UPDATE contacts SET merged_into=$2, updated_at=now() WHERE id=$1', [dId, sId]);
    // 5. opt-outs are never lost: if either side was opted out, queued non-compliance messages for the survivor are stopped now
    if (set.sms_opted_out || set.do_not_text || set.outbound_blocked) await c.query(`UPDATE messages SET status='suppressed', status_detail='contact_merged_restricted' WHERE conversation_id IN (SELECT id FROM conversations WHERE contact_id=$1) AND status='queued' AND purpose<>'compliance'`, [sId]);
    const who = (r: any) => [r.first_name, r.last_name].filter(Boolean).join(' ') || 'a contact';
    await c.query(`INSERT INTO timeline_events (workspace_id, contact_id, type, summary, actor_user_id) VALUES ($1,$2,'contact',$3,$4)`, [a.workspaceId, sId, `Merged with ${who(d)} (duplicate record)`, a.userId]);
    await touchSummary(c, a.workspaceId, sId);
    const m = (await c.query(`INSERT INTO contact_merges (workspace_id, survivor_id, duplicate_id, choices, snapshot, summary, performed_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [a.workspaceId, sId, dId, JSON.stringify(choices), JSON.stringify(snap), JSON.stringify(p.counts), a.userId])).rows[0].id as string;
    await audit(c, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'contact.merge', targetType: 'contact', targetId: sId, meta: { mergeId: m, duplicateId: dId, ...p.counts } });
    await publish(c, a.workspaceId, 'conversation.updated', {});
    return { ok: true, mergeId: m, summary: p.counts };
  });
}

/** Put a merge back: the duplicate becomes its own record again with the things that moved. Anything created AFTER the merge stays with the survivor and is reported. */
export async function undoMerge(a: Actor, mergeId: string, confirm: string) {
  admin(a); if (confirm !== 'UNDO MERGE') throw new HttpError(400, 'confirmation required: send {"confirm":"UNDO MERGE"}');
  return tx(async (c) => {
    const m = (await c.query('SELECT * FROM contact_merges WHERE id=$1 AND workspace_id=$2 FOR UPDATE', [mergeId, a.workspaceId])).rows[0];
    if (!m) throw new HttpError(404, 'merge not found'); if (m.status !== 'merged') throw new HttpError(409, 'this merge was already undone');
    const [x, y] = [m.survivor_id, m.duplicate_id].sort(); await c.query('SELECT 1 FROM contacts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [[x, y]]);
    const sv = (await c.query('SELECT * FROM contacts WHERE id=$1', [m.survivor_id])).rows[0];
    if (sv.merged_into) throw new HttpError(409, 'the surviving record was itself merged into another one; undo that merge first');
    const snap = m.snapshot; const report: Record<string, unknown> = { kept: [] as string[] };
    // thread first: recreate folded conversations, then move rows back
    for (const f of snap.folded ?? []) await c.query(`INSERT INTO conversations SELECT * FROM jsonb_populate_record(NULL::conversations, $1::jsonb)`, [JSON.stringify(f.dupConv)]);
    for (const mv of snap.moved ?? []) {
      const r = await c.query(`UPDATE ${mv.table} SET ${mv.col}=$2 WHERE id = ANY($1::uuid[]) AND ${mv.col}=$3`, [mv.ids, mv.col === 'contact_id' ? m.duplicate_id : mv.from, mv.to]);
      if (mv.wasPrimary) for (const [id, was] of Object.entries(mv.wasPrimary)) if (was) await c.query('UPDATE contact_identities SET is_primary=true WHERE id=$1 AND contact_id=$2', [id, m.duplicate_id]);
      if ((r.rowCount ?? 0) < mv.ids.length) (report.kept as string[]).push(`${mv.ids.length - (r.rowCount ?? 0)} ${mv.table} row(s) changed since the merge and were left where they are`);
    }
    for (const dl of snap.deleted ?? []) for (const row of dl.rows) { await c.query('SAVEPOINT back'); try { await c.query(`INSERT INTO ${dl.table} SELECT * FROM jsonb_populate_record(NULL::${dl.table}, $1::jsonb)`, [JSON.stringify(row)]); await c.query('RELEASE SAVEPOINT back'); } catch { await c.query('ROLLBACK TO SAVEPOINT back'); (report.kept as string[]).push(`a ${dl.table} row could not be restored`); } }
    for (const id of snap.repointed ?? []) await c.query('UPDATE conversations SET contact_id=$2, revision=revision+1 WHERE id=$1 AND contact_id=$3', [id, m.duplicate_id, m.survivor_id]);
    for (const bid of snap.reviewLog ?? []) await c.query('UPDATE review_request_log SET contact_id=$2 WHERE contact_id=$1 AND broadcast_id=$3', [m.survivor_id, m.duplicate_id, bid]);
    for (const row of snap.outreachLog ?? []) await c.query(`UPDATE outreach_log o SET contact_id=$2 WHERE o.contact_id=$1 AND (to_jsonb(o) - 'contact_id') = ($3::jsonb - 'contact_id')`, [m.survivor_id, m.duplicate_id, JSON.stringify(row)]);
    if (snap.prefsMoved) await c.query('UPDATE contact_preferences SET contact_id=$2 WHERE contact_id=$1', [m.survivor_id, m.duplicate_id]);
    if (snap.chatChannel) await c.query('UPDATE chat_channels SET contact_id=$2 WHERE id=$1 AND contact_id=$3', [snap.chatChannel, m.duplicate_id, m.survivor_id]);
    // the survivor's own details return to what they were, but only where nobody has edited them since
    const after = snap.survivorAfter; const before = snap.survivorBefore; const back: Record<string, unknown> = {};
    for (const k of Object.keys(after)) { if (k === 'tags') { const added = (after.tags as string[]).filter((t) => !(before.tags as string[]).includes(t)); back.tags = (sv.tags as string[]).filter((t) => !added.includes(t)); continue; } if (JSON.stringify(sv[k]) === JSON.stringify(after[k])) back[k] = before[k]; else (report.kept as string[]).push(`${k} was changed after the merge and was left as it is`); }
    // The duplicate's own flags were never touched by the merge, so it returns exactly as it was. The survivor's flags return only if unchanged since.
    const cols = Object.keys(back); if (cols.length) await c.query(`UPDATE contacts SET ${cols.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1`, [m.survivor_id, ...cols.map((k) => back[k])]);
    await c.query('UPDATE contacts SET merged_into=NULL, updated_at=now() WHERE id=$1', [m.duplicate_id]);
    await c.query(`INSERT INTO timeline_events (workspace_id, contact_id, type, summary, actor_user_id) VALUES ($1,$2,'contact','Merge undone: this record is separate again',$3), ($1,$4,'contact','A merge with another record was undone',$3)`, [a.workspaceId, m.duplicate_id, a.userId, m.survivor_id]);
    await touchSummary(c, a.workspaceId, m.survivor_id); await touchSummary(c, a.workspaceId, m.duplicate_id);
    await c.query(`UPDATE contact_merges SET status='undone', undone_by=$2, undone_at=now(), undo_report=$3 WHERE id=$1`, [mergeId, a.userId, JSON.stringify(report)]);
    await audit(c, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'contact.merge.undo', targetType: 'contact', targetId: m.survivor_id, meta: { mergeId, duplicateId: m.duplicate_id } });
    await publish(c, a.workspaceId, 'conversation.updated', {});
    return { ok: true, report };
  });
}

export async function listMerges(a: Actor) { admin(a); return (await pool.query(`SELECT m.id, m.status, m.performed_at, m.undone_at, m.summary, m.undo_report, s.first_name AS s_first, s.last_name AS s_last, d.first_name AS d_first, d.last_name AS d_last, m.survivor_id, m.duplicate_id FROM contact_merges m JOIN contacts s ON s.id=m.survivor_id JOIN contacts d ON d.id=m.duplicate_id WHERE m.workspace_id=$1 ORDER BY m.performed_at DESC LIMIT 100`, [a.workspaceId])).rows; }

/** Suggestions only: pairs that share a number, an email, or a full name. Never merged automatically (shared numbers are often two people). */
export async function duplicateCandidates(a: Actor) {
  admin(a);
  const rows = (await pool.query(`
    WITH c AS (SELECT id, first_name, last_name, email, created_at FROM contacts WHERE workspace_id=$1 AND merged_into IS NULL AND erased_at IS NULL),
    pairs AS (
      SELECT LEAST(a.contact_id,b.contact_id) AS x, GREATEST(a.contact_id,b.contact_id) AS y, 'same phone number' AS reason FROM contact_identities a JOIN contact_identities b ON a.workspace_id=b.workspace_id AND a.kind=b.kind AND a.normalized=b.normalized AND a.contact_id<b.contact_id WHERE a.workspace_id=$1 AND a.kind='phone'
      UNION ALL SELECT LEAST(a.id,b.id), GREATEST(a.id,b.id), 'same email' FROM c a JOIN c b ON a.id<b.id AND a.email IS NOT NULL AND lower(a.email)=lower(b.email)
      UNION ALL SELECT LEAST(a.id,b.id), GREATEST(a.id,b.id), 'same name' FROM c a JOIN c b ON a.id<b.id AND coalesce(a.first_name,'')<>'' AND coalesce(a.last_name,'')<>'' AND lower(a.first_name)=lower(b.first_name) AND lower(a.last_name)=lower(b.last_name))
    SELECT p.x, p.y, array_agg(DISTINCT p.reason) AS reasons FROM pairs p JOIN c ON c.id=p.x JOIN c c2 ON c2.id=p.y
    WHERE NOT EXISTS (SELECT 1 FROM merge_dismissals d WHERE d.workspace_id=$1 AND d.contact_a=p.x AND d.contact_b=p.y) GROUP BY p.x, p.y ORDER BY min(c.created_at) LIMIT 100`, [a.workspaceId])).rows;
  const ids = [...new Set(rows.flatMap((r) => [r.x, r.y]))];
  const info = new Map((await pool.query(`SELECT ct.id, ct.first_name, ct.last_name, ct.email, ct.created_at, (SELECT string_agg(original_value, ', ') FROM contact_identities i WHERE i.contact_id=ct.id) AS phones FROM contacts ct WHERE ct.id = ANY($1::uuid[])`, [ids])).rows.map((r) => [r.id, r]));
  return rows.map((r) => ({ a: info.get(r.x), b: info.get(r.y), reasons: r.reasons as string[], sharedNumberOnly: (r.reasons as string[]).length === 1 && r.reasons[0] === 'same phone number' }));
}
export async function dismissPair(a: Actor, x: string, y: string) {
  admin(a); const [p, q] = [x, y].sort(); await loadContact(pool, a.workspaceId, p); await loadContact(pool, a.workspaceId, q);
  await pool.query('INSERT INTO merge_dismissals (workspace_id, contact_a, contact_b, dismissed_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [a.workspaceId, p, q, a.userId]);
  await audit(pool, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'contact.merge.dismiss', targetType: 'contact', targetId: p, meta: { other: q } });
}
