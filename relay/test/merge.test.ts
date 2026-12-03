import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { actor, drain, inbound, resetDb, type Seeded } from './helpers.js';
import { buildApp } from '../src/server/app.js';
import { addBoat, changeConsent, createContact, listContacts, openConversationFor } from '../src/domain/contacts.js';
import { addNote, getThread } from '../src/domain/conversations.js';
import { createTask } from '../src/domain/chat.js';
import { queueOutbound } from '../src/domain/messaging.js';
import { duplicateCandidates, dismissPair, listMerges, mergeContacts, previewMerge, undoMerge } from '../src/domain/merge.js';
import { getSummary } from '../src/domain/summary.js';

let s: Seeded; let owner: ReturnType<typeof actor>; let sam: ReturnType<typeof actor>;
beforeEach(async () => { s = await resetDb(); owner = { ...actor(s, 'owner', 'owner'), name: 'Owner' }; sam = { ...actor(s, 'sam', 'staff', ['sales']), name: 'Sam' }; });
afterAll(() => pool.end());
const n = async (sql: string, p: unknown[] = []) => Number((await pool.query(sql, p)).rows[0].n);
const merge = async (sv: string, dp: string, choices: Record<string, 'survivor' | 'duplicate'> = {}) => { const p = await previewMerge(owner, sv, dp); return mergeContacts(owner, { survivorId: sv, duplicateId: dp, choices, token: p.token, confirm: 'MERGE' }); };
const convOf = async (contactId: string) => (await pool.query('SELECT id FROM conversations WHERE contact_id=$1', [contactId])).rows[0]?.id as string | undefined;
const dumpCounts = async (ids: string[]) => Object.fromEntries(await Promise.all(['notes', 'tasks', 'customer_boats', 'contact_identities', 'conversations', 'consent_events', 'timeline_events'].map(async (t) => [t, await n(`SELECT count(*) AS n FROM ${t} WHERE contact_id = ANY($1::uuid[])`, [ids])])));

/** Two records for the same person: Pat Lee (survivor) and "Patrick Lee" (duplicate), different numbers, both with history on the same channel. */
async function pair() {
  const A = await createContact(owner, { firstName: 'Pat', lastName: 'Lee', phone: '(414) 555-0101', email: 'pat@example.com', tags: ['hot'] });
  const B = await createContact(owner, { firstName: 'Patrick', lastName: 'Lee', phone: '(414) 555-0202', company: 'Lee Marine', tags: ['storage'] });
  await openConversationFor(owner, A); await openConversationFor(owner, B);
  await inbound('(414) 555-0101', 'Hi, is the pontoon available?'); await inbound('(414) 555-0202', 'Also asking about winter storage');
  const ca = (await convOf(A))!; const cb = (await convOf(B))!;
  await addNote(owner, ca, 'Pat note'); await addNote(owner, cb, 'Patrick note'); await createTask(owner, { title: 'Call Patrick', contactId: B }); await addBoat(owner, B, { relation: 'owned', year: 2014, make: 'Bayliner', model: '175' });
  return { A, B, ca, cb };
}

describe('preview', () => {
  it('lists conflicts, what fills in, merged restrictions and what will move; admin only; stale previews refused', async () => {
    const { A, B } = await pair(); await expect(previewMerge(sam, A, B)).rejects.toThrow(/only the owner or an admin/);
    const p = await previewMerge(owner, A, B);
    expect(p.conflicts).toEqual([{ field: 'first_name', survivor: 'Pat', duplicate: 'Patrick' }]); expect(p.autoFill).toEqual([{ field: 'company', value: 'Lee Marine' }]);
    expect(p.counts).toMatchObject({ identitiesMoved: 1, conversationsFolded: 1, messagesMoved: 1, notes: 1, tasks: 1, customer_boats: 1 }); expect(p.warnings.join(' ')).toMatch(/DIFFERENT phone numbers/); expect(p.warnings.join(' ')).toMatch(/disagree/);
    await expect(previewMerge(owner, A, A)).rejects.toThrow(/two different/);
    await addNote(owner, (await convOf(B))!, 'changed after preview');   // does not change contact/conversation revision…
    await pool.query(`UPDATE contacts SET company='Changed Co' WHERE id=$1`, [B]);
    await expect(mergeContacts(owner, { survivorId: A, duplicateId: B, choices: { first_name: 'survivor' }, token: p.token, confirm: 'MERGE' })).rejects.toThrow(/changed since you reviewed/);
  });
  it('shows a restriction warning when one record is opted out', async () => {
    const { A, B } = await pair(); await changeConsent(owner, B, 'sms_stop', 'texted STOP'); const p = await previewMerge(owner, A, B);
    expect(p.restrictions.sms_opted_out).toEqual({ survivor: false, duplicate: true, merged: true }); expect(p.warnings.join(' ')).toMatch(/stays RESTRICTED/);
  });
});

describe('merging', () => {
  it('needs the typed word and a choice for every conflict', async () => {
    const { A, B } = await pair(); const p = await previewMerge(owner, A, B);
    await expect(mergeContacts(owner, { survivorId: A, duplicateId: B, token: p.token, confirm: 'yes' })).rejects.toThrow(/confirmation required/);
    await expect(mergeContacts(owner, { survivorId: A, duplicateId: B, token: p.token, confirm: 'MERGE' })).rejects.toMatchObject({ extra: { unresolved: ['first_name'] } });
    await expect(mergeContacts(sam, { survivorId: A, duplicateId: B, choices: { first_name: 'survivor' }, token: p.token, confirm: 'MERGE' })).rejects.toThrow(/only the owner or an admin/);
    expect(await n('SELECT count(*) AS n FROM contact_merges')).toBe(0);
  });
  it('moves everything to the survivor, applies the chosen details, unions tags, folds the two threads into one, and hides the duplicate', async () => {
    const { A, B, ca, cb } = await pair();
    const r = await merge(A, B, { first_name: 'duplicate' }); expect(r.ok).toBe(true);
    const sv = (await pool.query('SELECT first_name, last_name, company, email, tags FROM contacts WHERE id=$1', [A])).rows[0]; expect(sv).toMatchObject({ first_name: 'Patrick', last_name: 'Lee', company: 'Lee Marine', email: 'pat@example.com' }); expect([...sv.tags].sort()).toEqual(['hot', 'storage']);
    expect((await pool.query('SELECT merged_into FROM contacts WHERE id=$1', [B])).rows[0].merged_into).toBe(A);
    expect((await pool.query('SELECT normalized FROM contact_identities WHERE contact_id=$1 ORDER BY normalized', [A])).rows.map((x) => x.normalized)).toEqual(['+14145550101', '+14145550202']); expect(await n('SELECT count(*) AS n FROM contact_identities WHERE contact_id=$1', [B])).toBe(0);
    expect(await n('SELECT count(*) AS n FROM conversations WHERE contact_id=$1', [A])).toBe(1); expect(await convOf(B)).toBeUndefined(); expect(await n('SELECT count(*) AS n FROM conversations WHERE id=$1', [cb])).toBe(0);
    const t = await getThread(owner, ca); expect(t.messages.map((m) => m.body)).toEqual(['Hi, is the pontoon available?', 'Also asking about winter storage']); expect(t.notes.map((x) => x.body).sort()).toEqual(['Pat note', 'Patrick note']);
    expect(await n('SELECT count(*) AS n FROM tasks WHERE contact_id=$1', [A])).toBe(1); expect(await n('SELECT count(*) AS n FROM customer_boats WHERE contact_id=$1', [A])).toBe(1);
    expect((await listContacts(owner, {})).map((c: { id: string }) => c.id)).toEqual([A]);   // the duplicate no longer appears
    expect(await n(`SELECT count(*) AS n FROM timeline_events WHERE contact_id=$1 AND summary LIKE 'Merged with%'`, [A])).toBe(1); expect(await n(`SELECT count(*) AS n FROM audit_events WHERE action='contact.merge'`)).toBe(1);
  });
  it('texts from the duplicate’s old number now land in the survivor’s thread (no new contact)', async () => {
    const { A, B, ca } = await pair(); await merge(A, B, { first_name: 'survivor' }); const before = await n('SELECT count(*) AS n FROM contacts');
    await inbound('(414) 555-0202', 'it is Pat again from my other phone');
    expect(await n('SELECT count(*) AS n FROM contacts')).toBe(before); expect((await getThread(owner, ca)).messages.at(-1)!.body).toContain('other phone');
  });
  it('a conversation on a channel the survivor has no thread on is moved, keeping its id', async () => {
    const { A, B } = await pair();
    const ch2 = (await pool.query(`INSERT INTO channels (workspace_id, kind, provider, address, is_simulated) VALUES ($1,'sms','simulator','+12625550199',true) RETURNING id`, [s.workspaceId])).rows[0].id;
    const ident = (await pool.query('SELECT id FROM contact_identities WHERE contact_id=$1', [B])).rows[0].id;
    const c2 = (await pool.query(`INSERT INTO conversations (workspace_id, contact_id, channel_id, contact_identity_id) VALUES ($1,$2,$3,$4) RETURNING id`, [s.workspaceId, B, ch2, ident])).rows[0].id;
    const p = await previewMerge(owner, A, B); expect(p.conversations.map((c) => c.plan).sort()).toEqual(['fold', 'move']);
    await merge(A, B, { first_name: 'survivor' }); expect((await pool.query('SELECT contact_id FROM conversations WHERE id=$1', [c2])).rows[0].contact_id).toBe(A);
  });
  it('a merge can never make anyone more contactable: either side’s opt-out wins and queued texts are stopped', async () => {
    const { A, B } = await pair(); await changeConsent(owner, B, 'sms_stop', 'texted STOP');
    await merge(A, B, { first_name: 'survivor' }); expect((await pool.query('SELECT sms_opted_out FROM contacts WHERE id=$1', [A])).rows[0].sms_opted_out).toBe(true);
    const r = await queueOutbound({ workspaceId: s.workspaceId, conversationId: (await convOf(A))!, body: 'Hi', senderType: 'staff', senderUserId: owner.userId, idempotencyKey: 'm-1' }); expect(r).toMatchObject({ ok: false, reason: 'sms_opted_out' });
    expect(await n(`SELECT count(*) AS n FROM consent_events WHERE contact_id=$1 AND type='sms_stop'`, [A])).toBe(1);   // the proof of the opt-out moved with it
  });
  it('the opposite direction too, and marketing consent never rises on its own', async () => {
    const { A, B } = await pair(); await changeConsent(owner, A, 'do_not_text_set'); await changeConsent(owner, A, 'marketing_opt_in', 'web form 2026'); await changeConsent(owner, B, 'marketing_opt_out');
    await merge(A, B, { first_name: 'survivor' }); expect((await pool.query('SELECT do_not_text, marketing_status FROM contacts WHERE id=$1', [A])).rows[0]).toMatchObject({ do_not_text: true, marketing_status: 'opted_out' });
  });
  it('one-sided marketing opt-in is NOT carried over as consent', async () => {
    const { A, B } = await pair(); await changeConsent(owner, B, 'marketing_opt_in', 'web form'); await merge(A, B, { first_name: 'survivor' });
    expect((await pool.query('SELECT marketing_status FROM contacts WHERE id=$1', [A])).rows[0].marketing_status).toBe('opt_in_not_received');
  });
  it('needs-reply and human control are preserved; queued automation on the folded thread is fenced out', async () => {
    const { A, B, ca, cb } = await pair(); await pool.query(`UPDATE conversations SET responsibility='waiting_on_customer', handling_mode='sandra' WHERE id=$1`, [ca]); await pool.query(`UPDATE conversations SET responsibility='needs_our_reply', handling_mode='human' WHERE id=$1`, [cb]);
    const rev = Number((await pool.query('SELECT revision FROM conversations WHERE id=$1', [ca])).rows[0].revision); await merge(A, B, { first_name: 'survivor' });
    const c = (await pool.query('SELECT responsibility, handling_mode, revision FROM conversations WHERE id=$1', [ca])).rows[0]; expect(c).toMatchObject({ responsibility: 'needs_our_reply', handling_mode: 'human' }); expect(Number(c.revision)).toBeGreaterThan(rev);
  });
  it('summaries are rebuilt from the merged record and the duplicate’s summary state is removed', async () => {
    const { A, B } = await pair(); await drain(); await merge(A, B, { first_name: 'survivor' }); await drain();
    expect(await n('SELECT count(*) AS n FROM summary_state WHERE contact_id=$1', [B])).toBe(0); const sum = await getSummary(owner, A); expect(sum.status).not.toBe('none');
  });
  it('the same two records cannot be merged twice, and a merged record cannot be merged again', async () => {
    const { A, B } = await pair(); await merge(A, B, { first_name: 'survivor' }); await expect(previewMerge(owner, A, B)).rejects.toThrow(/already been merged/);
    const C = await createContact(owner, { firstName: 'Other', phone: '(414) 555-0303' }); await expect(previewMerge(owner, C, B)).rejects.toThrow(/already been merged/);
  });
  it('two simultaneous merges of the same duplicate: exactly one wins', async () => {
    const { A, B } = await pair(); const C = await createContact(owner, { firstName: 'Pat', lastName: 'Lee', phone: '(414) 555-0404' });
    const pA = await previewMerge(owner, A, B); const pC = await previewMerge(owner, C, B);
    const rs = await Promise.allSettled([mergeContacts(owner, { survivorId: A, duplicateId: B, choices: { first_name: 'survivor' }, token: pA.token, confirm: 'MERGE' }), mergeContacts(owner, { survivorId: C, duplicateId: B, choices: { first_name: 'survivor' }, token: pC.token, confirm: 'MERGE' })]);
    expect(rs.filter((x) => x.status === 'fulfilled')).toHaveLength(1); expect(await n('SELECT count(*) AS n FROM contact_merges')).toBe(1);
  });
  it('a failed merge leaves nothing half-done', async () => {
    const { A, B } = await pair(); const p = await previewMerge(owner, A, B); const before = await dumpCounts([A, B]);
    await pool.query(`ALTER TABLE contact_merges ADD CONSTRAINT boom CHECK (status <> 'merged')`);   // force the final insert to fail
    await expect(mergeContacts(owner, { survivorId: A, duplicateId: B, choices: { first_name: 'survivor' }, token: p.token, confirm: 'MERGE' })).rejects.toThrow();
    await pool.query('ALTER TABLE contact_merges DROP CONSTRAINT boom'); expect(await dumpCounts([A, B])).toEqual(before); expect((await pool.query('SELECT merged_into FROM contacts WHERE id=$1', [B])).rows[0].merged_into).toBeNull();
  });
});

describe('undo', () => {
  it('puts everything back exactly: separate records, own numbers, own threads, own notes/tasks/boats, original details and tags', async () => {
    const { A, B, ca, cb } = await pair(); const before = await dumpCounts([A, B]); const aBefore = (await pool.query('SELECT first_name, last_name, company, email, tags FROM contacts WHERE id=$1', [A])).rows[0];
    const r = await merge(A, B, { first_name: 'duplicate' });
    await expect(undoMerge(owner, r.mergeId, 'undo')).rejects.toThrow(/confirmation/); await expect(undoMerge(sam, r.mergeId, 'UNDO MERGE')).rejects.toThrow(/only the owner or an admin/);
    const u = await undoMerge(owner, r.mergeId, 'UNDO MERGE'); expect(u.ok).toBe(true);
    expect(await dumpCounts([A, B])).toEqual({ ...before, timeline_events: expect.any(Number) });
    expect((await pool.query('SELECT first_name, last_name, company, email, tags FROM contacts WHERE id=$1', [A])).rows[0]).toEqual(aBefore);
    expect((await pool.query('SELECT merged_into FROM contacts WHERE id=$1', [B])).rows[0].merged_into).toBeNull();
    expect((await pool.query('SELECT normalized FROM contact_identities WHERE contact_id=$1', [B])).rows[0].normalized).toBe('+14145550202'); expect((await pool.query('SELECT is_primary FROM contact_identities WHERE contact_id=$1', [B])).rows[0].is_primary).toBe(true);
    expect((await getThread(owner, ca)).messages.map((m) => m.body)).toEqual(['Hi, is the pontoon available?']); expect((await getThread(owner, cb)).messages.map((m) => m.body)).toEqual(['Also asking about winter storage']);
    expect((await getThread(owner, cb)).notes.map((x) => x.body)).toContain('Patrick note');   // contact-level notes list for the person
    expect((await listContacts(owner, {})).map((c: { id: string }) => c.id).sort()).toEqual([A, B].sort());
    await expect(undoMerge(owner, r.mergeId, 'UNDO MERGE')).rejects.toThrow(/already undone/); expect((await listMerges(owner))[0].status).toBe('undone');
    await inbound('(414) 555-0202', 'texting the old number again'); expect((await getThread(owner, cb)).messages.at(-1)!.body).toContain('old number');   // routing is back to the separate record
  });
  it('anything created after the merge stays with the survivor, and edits made after the merge are not overwritten', async () => {
    const { A, B, ca } = await pair(); const r = await merge(A, B, { first_name: 'survivor' });
    await inbound('(414) 555-0101', 'new text after the merge'); await pool.query(`UPDATE contacts SET email='new@example.com' WHERE id=$1`, [A]);
    const u = await undoMerge(owner, r.mergeId, 'UNDO MERGE');
    expect((await getThread(owner, ca)).messages.map((m) => m.body)).toContain('new text after the merge'); expect((await pool.query('SELECT email FROM contacts WHERE id=$1', [A])).rows[0].email).toBe('new@example.com'); expect(JSON.stringify(u.report)).toContain('email was changed after the merge');
  });
  it('restrictions that came from the duplicate go back to it, but are not removed from the survivor if it was restricted before', async () => {
    const { A, B } = await pair(); await changeConsent(owner, B, 'sms_stop', 'texted STOP'); const r = await merge(A, B, { first_name: 'survivor' }); await undoMerge(owner, r.mergeId, 'UNDO MERGE');
    expect((await pool.query('SELECT sms_opted_out FROM contacts WHERE id=$1', [B])).rows[0].sms_opted_out).toBe(true); expect((await pool.query('SELECT sms_opted_out FROM contacts WHERE id=$1', [A])).rows[0].sms_opted_out).toBe(false);   // opted-out status belongs to the person who sent STOP
  });
  it('refuses while the survivor has itself been merged into another record', async () => {
    const { A, B } = await pair(); const C = await createContact(owner, { firstName: 'Pat', lastName: 'Lee', phone: '(414) 555-0505' });
    const r1 = await merge(A, B, { first_name: 'survivor' }); await merge(C, A, { first_name: 'survivor' }); await expect(undoMerge(owner, r1.mergeId, 'UNDO MERGE')).rejects.toThrow(/undo that merge first/);
  });
});

describe('finding duplicates', () => {
  it('suggests pairs by phone, email or full name, flags shared-number-only pairs, and honours “not the same person”', async () => {
    const a = await createContact(owner, { firstName: 'Jo', lastName: 'Kim', phone: '(414) 555-0601', email: 'jo@example.com' });
    const b = await createContact(owner, { firstName: 'Joanne', lastName: 'Kim', phone: '(414) 555-0602', email: 'JO@example.com' });
    const c = await createContact(owner, { firstName: 'Sam', phone: '(414) 555-0701' }); const d = await createContact(owner, { firstName: 'Sara', phone: '(414) 555-0701' });
    const e1 = await createContact(owner, { firstName: 'Al', lastName: 'Ng', phone: '(414) 555-0801' }); await createContact(owner, { firstName: 'al', lastName: 'ng', phone: '(414) 555-0802' });
    const cands = await duplicateCandidates(owner); expect(cands).toHaveLength(3);
    expect(cands.find((x) => [x.a.id, x.b.id].includes(a))!.reasons).toEqual(['same email']); expect(cands.find((x) => [x.a.id, x.b.id].includes(c))).toMatchObject({ sharedNumberOnly: true });
    expect(cands.find((x) => [x.a.id, x.b.id].includes(e1))!.reasons).toEqual(['same name']);
    await dismissPair(owner, c, d); expect((await duplicateCandidates(owner))).toHaveLength(2); await expect(duplicateCandidates(sam)).rejects.toThrow(/only the owner or an admin/);
    await merge(a, b, { first_name: 'survivor' }); expect((await duplicateCandidates(owner))).toHaveLength(1);
  });
});

describe('HTTP', () => {
  it('preview → merge → undo through the API; staff are refused', async () => {
    const { A, B } = await pair(); const app = await buildApp();
    const login = async (email: string) => String((await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-relay-csrf': '1' }, payload: { email, password: 'test-password-123' } })).headers['set-cookie']).split(';')[0];
    const h = { cookie: await login('owner@demo.relay.test'), 'x-relay-csrf': '1' }; const hs = { cookie: await login('sam@demo.relay.test'), 'x-relay-csrf': '1' };
    expect((await app.inject({ method: 'GET', url: '/api/contacts/duplicates', headers: hs })).statusCode).toBe(403);
    const pv = (await app.inject({ method: 'POST', url: '/api/contacts/merge/preview', headers: h, payload: { survivorId: A, duplicateId: B } })).json();
    const m = await app.inject({ method: 'POST', url: '/api/contacts/merge', headers: h, payload: { survivorId: A, duplicateId: B, choices: { first_name: 'survivor' }, token: pv.token, confirm: 'MERGE' } }); expect(m.statusCode).toBe(200);
    const u = await app.inject({ method: 'POST', url: `/api/contacts/merges/${m.json().mergeId}/undo`, headers: h, payload: { confirm: 'UNDO MERGE' } }); expect(u.statusCode).toBe(200);
    await app.close();
  });
});
