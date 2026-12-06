import type { PoolClient } from 'pg';
import { tx, pool } from '../db/pool.js';
import { type Actor, HttpError, requireConversation, visibilitySql, isAdmin, atLeastManager } from './authz.js';
import { publish, audit } from './events.js';
import { emitServiceEvent } from './service-events.js';

export const RESPONSIBILITIES = ['needs_our_reply', 'waiting_on_customer', 'waiting_on_staff', 'scheduled', 'closed'] as const;
export const HANDLING_MODES = ['human', 'sandra', 'draft_only', 'paused'] as const;

/** Allowed manual responsibility corrections (authorized staff). 'closed' is only reachable via close/reopen to keep status in sync. */
const MANUAL_RESPONSIBILITY = new Set(['needs_our_reply', 'waiting_on_customer', 'waiting_on_staff']);

export async function listConversations(a: Actor, q: { status?: string; responsibility?: string; assignee?: string; department?: string; search?: string; unreadOnly?: boolean; limit?: number; before?: string; tag?: string }) {
  const params: unknown[] = [a.workspaceId, a.userId];
  const where: string[] = ['c.workspace_id=$1'];
  const v = visibilitySql(a, 'c', 3); params.push(...v.params); where.push(v.sql);
  const add = (cond: string, val: unknown) => { params.push(val); where.push(cond.replace('?', `$${params.length}`)); };
  if (q.status) add('c.status=?', q.status);
  if (q.responsibility) add('c.responsibility=?', q.responsibility);
  if (q.assignee === 'me') add('c.assignee_user_id=?', a.userId);
  else if (q.assignee === 'unassigned') where.push('c.assignee_user_id IS NULL');
  else if (q.assignee) add('c.assignee_user_id=?', q.assignee);
  if (q.department) add('c.department_id=?', q.department);
  if (q.tag) add('? = ANY(c.tags)', q.tag);
  if (q.search) {
    params.push(`%${q.search}%`);
    const i = params.length;
    // Candidate ids come from trigram-indexed lookups (UNION), evaluated once - not one subquery per conversation.
    where.push(`c.id IN (
      SELECT c2.id FROM conversations c2 JOIN contacts ct2 ON ct2.id=c2.contact_id WHERE c2.workspace_id=$1 AND (ct2.first_name ILIKE $${i} OR ct2.last_name ILIKE $${i} OR ct2.company ILIKE $${i})
      UNION SELECT id FROM conversations WHERE workspace_id=$1 AND last_preview ILIKE $${i}
      UNION SELECT c3.id FROM conversations c3 JOIN contact_identities ci ON ci.contact_id=c3.contact_id WHERE c3.workspace_id=$1 AND ci.original_value ILIKE $${i}
      UNION SELECT conversation_id FROM messages WHERE workspace_id=$1 AND body ILIKE $${i})`);
  }
  // Filter with a cheap EXISTS (partial index); the exact unread COUNT is computed only for the rows actually returned.
  if (q.unreadOnly) where.push(`EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.direction='inbound' AND m.imported_batch_id IS NULL AND m.seq > COALESCE(cr.last_read_seq,0))`);
  // Keyset paging: rows strictly after the cursor conversation in (last_message_at DESC NULLS LAST, id DESC) order.
  if (q.before) {
    params.push(q.before); const b = params.length;
    where.push(`EXISTS (SELECT 1 FROM conversations k WHERE k.id=$${b} AND k.workspace_id=$1 AND (
      (k.last_message_at IS NOT NULL AND (c.last_message_at IS NULL OR c.last_message_at < k.last_message_at OR (c.last_message_at = k.last_message_at AND c.id < k.id)))
      OR (k.last_message_at IS NULL AND c.last_message_at IS NULL AND c.id < k.id)))`);
  }
  params.push(Math.min(q.limit ?? 100, 200));
  const r = await pool.query(
    `SELECT x.*, COALESCE((SELECT count(*) FROM messages m WHERE m.conversation_id=x.id AND m.direction='inbound' AND m.imported_batch_id IS NULL
              AND m.seq > COALESCE((SELECT last_read_seq FROM conversation_reads WHERE conversation_id=x.id AND user_id=$2),0)),0)::int AS unread
     FROM (SELECT c.id, c.contact_id, c.status, c.responsibility, c.handling_mode, c.assignee_user_id, c.department_id, c.tags, c.revision,
            c.last_message_at, c.last_preview, c.last_inbound_at, c.last_outbound_at, ch.kind AS channel, ch.is_simulated,
            ct.first_name, ct.last_name, ct.company, ci.original_value AS phone, d.name AS department_name, u.name AS assignee_name
     FROM conversations c JOIN contacts ct ON ct.id=c.contact_id JOIN channels ch ON ch.id=c.channel_id
     LEFT JOIN contact_identities ci ON ci.id=c.contact_identity_id LEFT JOIN departments d ON d.id=c.department_id
     LEFT JOIN users u ON u.id=c.assignee_user_id LEFT JOIN conversation_reads cr ON cr.conversation_id=c.id AND cr.user_id=$2
     WHERE ${where.join(' AND ')} ORDER BY c.last_message_at DESC NULLS LAST, c.id DESC LIMIT $${params.length}) x
     ORDER BY x.last_message_at DESC NULLS LAST, x.id DESC`, params);
  return r.rows;
}

export const THREAD_PAGE = 200;
/** Newest `limit` messages (oldest-first), plus hasMore. `beforeSeq` pages backwards: messages strictly older than that message. */
export async function getThread(a: Actor, conversationId: string, opts: { beforeSeq?: number; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? THREAD_PAGE, 1), 1000);
  await requireConversation(pool, a, conversationId);
  const conv = (await pool.query(
    `SELECT c.*, ch.is_simulated, ch.provider, ch.address AS channel_address, trim(coalesce(ct.first_name,'')||' '||coalesce(ct.last_name,'')) AS contact_name FROM conversations c JOIN channels ch ON ch.id=c.channel_id JOIN contacts ct ON ct.id=c.contact_id WHERE c.id=$1`, [conversationId])).rows[0];
  const rows = (await pool.query(
    `SELECT m.id, m.seq, m.direction, m.sender_type, m.sender_user_id, u.name AS sender_name, m.purpose, m.body, m.status, m.status_detail, m.created_at, m.source_ts, m.imported_batch_id,
       COALESCE((SELECT json_agg(json_build_object('id', a.id, 'filename', a.filename, 'content_type', a.content_type) ORDER BY a.created_at) FROM message_attachments ma JOIN media_assets a ON a.id=ma.media_id WHERE ma.message_id=m.id), '[]'::json) AS attachments
     FROM messages m LEFT JOIN users u ON u.id=m.sender_user_id WHERE m.conversation_id=$1 ${opts.beforeSeq ? 'AND (m.created_at, m.seq) < (SELECT created_at, seq FROM messages WHERE seq=$3 AND conversation_id=$1)' : ''} ORDER BY m.created_at DESC, m.seq DESC LIMIT $2`,
    opts.beforeSeq ? [conversationId, limit + 1, opts.beforeSeq] : [conversationId, limit + 1])).rows;
  const hasMore = rows.length > limit; const messages = rows.slice(0, limit).reverse();
  const notes = (await pool.query(
    `SELECT n.id, n.body, n.created_at, u.name AS author_name FROM notes n LEFT JOIN users u ON u.id=n.author_user_id WHERE n.contact_id=$1 ORDER BY n.created_at DESC`, [conv.contact_id])).rows;
  return { conversation: conv, messages, notes, hasMore };
}

async function lockConv(c: PoolClient, a: Actor, id: string) {
  await requireConversation(c, a, id);
  return (await c.query('SELECT * FROM conversations WHERE id=$1 FOR UPDATE', [id])).rows[0];
}
async function timeline(c: PoolClient, a: Actor, conv: { id: string; contact_id: string }, type: string, summary: string) {
  await c.query(`INSERT INTO timeline_events (workspace_id, contact_id, conversation_id, type, summary, actor_user_id) VALUES ($1,$2,$3,$4,$5,$6)`, [a.workspaceId, conv.contact_id, conv.id, type, summary, a.userId]);
}

/** Assign (or unassign with null). Assignee must be a workspace member who can see the department. Bumps the fence. */
export async function assign(a: Actor, conversationId: string, assigneeId: string | null) {
  return tx(async (c) => {
    const conv = await lockConv(c, a, conversationId);
    if (assigneeId) {
      const m = (await c.query(
        `SELECT m.role, COALESCE(array_agg(md.department_id) FILTER (WHERE md.department_id IS NOT NULL), '{}') AS deps
         FROM memberships m LEFT JOIN membership_departments md ON md.membership_id=m.id WHERE m.workspace_id=$1 AND m.user_id=$2 GROUP BY m.id`, [a.workspaceId, assigneeId])).rows[0];
      if (!m) throw new HttpError(400, 'assignee is not a member of this workspace');
      if (conv.department_id && !['owner', 'admin'].includes(m.role)) {
        const d = (await c.query('SELECT restricted FROM departments WHERE id=$1', [conv.department_id])).rows[0];
        if (!m.deps.includes(conv.department_id) && (d.restricted || m.role === 'staff')) throw new HttpError(400, 'assignee lacks access to this department');
      }
    }
    await c.query('UPDATE conversations SET assignee_user_id=$2, revision=revision+1 WHERE id=$1', [conversationId, assigneeId]);
    await timeline(c, a, conv, 'assignment', assigneeId ? 'Conversation assigned' : 'Conversation unassigned');
    await audit(c, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'conversation.assign', targetType: 'conversation', targetId: conversationId, meta: { assigneeId } });
    await emitServiceEvent(c, a.workspaceId, 'conversation.assigned', { conversationId, contactId: conv.contact_id, payload: { assigneeId } });
    await publish(c, a.workspaceId, 'conversation.updated', { conversationId });
  });
}

/** Employee takeover: assigns to self, sets Human handling, bumps fence → any queued/delayed Sandra/automation send is rejected server-side. */
export async function takeover(a: Actor, conversationId: string) {
  return tx(async (c) => {
    const conv = await lockConv(c, a, conversationId);
    await c.query(`UPDATE conversations SET handling_mode='human', assignee_user_id=$2, revision=revision+1, last_takeover_at=now() WHERE id=$1`, [conversationId, a.userId]);
    // Anything automation/Sandra still has queued (not yet sent) is suppressed now, not just fenced later.
    await c.query(`UPDATE messages SET status='suppressed', status_detail='employee_takeover' WHERE conversation_id=$1 AND status='queued' AND sender_type IN ('sandra','automation')`, [conversationId]);
    await timeline(c, a, conv, 'handling_mode', 'Employee took over (Human handling)');
    await audit(c, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'conversation.takeover', targetType: 'conversation', targetId: conversationId });
    await emitServiceEvent(c, a.workspaceId, 'conversation.takeover', { conversationId, contactId: conv.contact_id, payload: {} });
    await publish(c, a.workspaceId, 'conversation.updated', { conversationId });
  });
}

export async function setHandlingMode(a: Actor, conversationId: string, mode: string) {
  if (!HANDLING_MODES.includes(mode as never)) throw new HttpError(400, 'invalid handling mode');
  if (mode === 'sandra' && !atLeastManager(a)) throw new HttpError(403, 'only managers/admins may hand a conversation to Sandra');
  return tx(async (c) => {
    const conv = await lockConv(c, a, conversationId);
    await c.query('UPDATE conversations SET handling_mode=$2, revision=revision+1 WHERE id=$1', [conversationId, mode]);
    if (mode !== 'sandra') await c.query(`UPDATE messages SET status='suppressed', status_detail='handling_mode_changed' WHERE conversation_id=$1 AND status='queued' AND sender_type IN ('sandra','automation')`, [conversationId]);
    await timeline(c, a, conv, 'handling_mode', `Handling mode set to ${mode}`);
    await audit(c, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'conversation.handling_mode', targetType: 'conversation', targetId: conversationId, meta: { mode } });
    await emitServiceEvent(c, a.workspaceId, 'conversation.handling_changed', { conversationId, contactId: conv.contact_id, payload: { mode } });
    await publish(c, a.workspaceId, 'conversation.updated', { conversationId });
  });
}

/** Manual correction of responsibility state. */
export async function setResponsibility(a: Actor, conversationId: string, state: string) {
  if (!MANUAL_RESPONSIBILITY.has(state)) throw new HttpError(400, 'invalid responsibility state (use close/reopen for closed)');
  return tx(async (c) => {
    const conv = await lockConv(c, a, conversationId);
    if (conv.status === 'closed') throw new HttpError(409, 'conversation is closed; reopen first');
    await c.query('UPDATE conversations SET responsibility=$2 WHERE id=$1', [conversationId, state]);
    await timeline(c, a, conv, 'status_change', `Responsibility corrected to ${state}`);
    await audit(c, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'conversation.responsibility', targetType: 'conversation', targetId: conversationId, meta: { state } });
    await publish(c, a.workspaceId, 'conversation.updated', { conversationId });
  });
}

export async function setOpen(a: Actor, conversationId: string, open: boolean) {
  return tx(async (c) => {
    const conv = await lockConv(c, a, conversationId);
    await c.query(`UPDATE conversations SET status=$2, responsibility=$3, revision=revision+1 WHERE id=$1`, [conversationId, open ? 'open' : 'closed', open ? 'needs_our_reply' : 'closed']);
    if (!open) await c.query(`UPDATE messages SET status='suppressed', status_detail='conversation_closed' WHERE conversation_id=$1 AND status='queued' AND sender_type IN ('sandra','automation') AND purpose<>'compliance'`, [conversationId]);
    await timeline(c, a, conv, 'status_change', open ? 'Conversation reopened' : 'Conversation closed');
    await emitServiceEvent(c, a.workspaceId, 'conversation.status_changed', { conversationId, contactId: conv.contact_id, payload: { open } });
    await publish(c, a.workspaceId, 'conversation.updated', { conversationId });
  });
}

export async function setDepartment(a: Actor, conversationId: string, departmentId: string | null) {
  return tx(async (c) => {
    const conv = await lockConv(c, a, conversationId);
    if (departmentId) {
      const d = (await c.query('SELECT 1 FROM departments WHERE id=$1 AND workspace_id=$2', [departmentId, a.workspaceId])).rowCount;
      if (!d) throw new HttpError(400, 'unknown department');
      if (!isAdmin(a) && !a.departmentIds.includes(departmentId) && a.role === 'staff') throw new HttpError(403, 'not a member of that department');
    }
    await c.query('UPDATE conversations SET department_id=$2 WHERE id=$1', [conversationId, departmentId]);
    await timeline(c, a, conv, 'assignment', 'Department changed');
    await publish(c, a.workspaceId, 'conversation.updated', { conversationId });
  });
}

export const MAX_TAGS = 20;
export const cleanTag = (t: string) => t.trim().replace(/\s+/g, ' ').slice(0, 40);
/** Add and/or remove tags on a conversation. Tags are labels only: they never change who owes the next move and never bump the send fence. */
export async function updateTags(a: Actor, conversationId: string, change: { add?: string; remove?: string }) {
  return tx(async (c) => {
    const conv = await lockConv(c, a, conversationId);
    const original: string[] = conv.tags ?? [];
    let tags: string[] = original;
    if (change.remove) { const r = cleanTag(change.remove).toLowerCase(); tags = tags.filter((t) => t.toLowerCase() !== r); }
    if (change.add) {
      const t = cleanTag(change.add);
      if (!t) throw new HttpError(400, 'tag cannot be empty');
      if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) { if (tags.length >= MAX_TAGS) throw new HttpError(400, `a conversation can have at most ${MAX_TAGS} tags`); tags = [...tags, t]; }
    }
    if (tags.length === original.length && tags.every((t, i) => t === original[i])) return tags;   // nothing changed: no write, no history entry
    await c.query('UPDATE conversations SET tags=$2 WHERE id=$1', [conversationId, tags]);
    await timeline(c, a, conv, 'tag', change.add ? `Tag added: ${cleanTag(change.add)}` : `Tag removed: ${cleanTag(change.remove ?? '')}`);
    await publish(c, a.workspaceId, 'conversation.updated', { conversationId });
    return tags;
  });
}

export async function markRead(a: Actor, conversationId: string) {
  await requireConversation(pool, a, conversationId);
  await pool.query(
    `INSERT INTO conversation_reads (conversation_id, user_id, last_read_seq)
     SELECT $1, $2, COALESCE(max(seq),0) FROM messages WHERE conversation_id=$1
     ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_seq = GREATEST(conversation_reads.last_read_seq, EXCLUDED.last_read_seq)`, [conversationId, a.userId]);
}

export async function addNote(a: Actor, conversationId: string, body: string) {
  if (!body.trim()) throw new HttpError(400, 'note is empty');
  return tx(async (c) => {
    const conv = await lockConv(c, a, conversationId);
    const n = await c.query(`INSERT INTO notes (workspace_id, contact_id, conversation_id, author_user_id, body) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [a.workspaceId, conv.contact_id, conversationId, a.userId, body]);
    await c.query(`INSERT INTO timeline_events (workspace_id, contact_id, conversation_id, type, summary, actor_user_id, origin_table, origin_id) VALUES ($1,$2,$3,'note','Internal note added',$4,'notes',$5)`, [a.workspaceId, conv.contact_id, conversationId, a.userId, n.rows[0].id]);
    await publish(c, a.workspaceId, 'conversation.updated', { conversationId });
    return n.rows[0].id as string;
  });
}
