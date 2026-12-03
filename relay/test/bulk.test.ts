import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { actor, inbound, resetDb, type Seeded } from './helpers.js';
import { buildApp } from '../src/server/app.js';
import { applyBulk, previewBulk, type BulkAction } from '../src/domain/bulk.js';
import { setDepartment, setHandlingMode, setOpen, markRead } from '../src/domain/conversations.js';
import { queueOutbound } from '../src/domain/messaging.js';

let s: Seeded; let owner: ReturnType<typeof actor>; let sam: ReturnType<typeof actor>; let ids: string[];
beforeEach(async () => {
  s = await resetDb(); owner = { ...actor(s, 'owner', 'owner'), name: 'Owner' }; sam = { ...actor(s, 'sam', 'staff', ['sales']), name: 'Sam' }; ids = [];
  for (let i = 1; i <= 5; i++) { await inbound(`(414) 555-010${i}`, `hello ${i}`); }
  ids = (await pool.query('SELECT id FROM conversations ORDER BY created_at')).rows.map((r) => r.id);
});
afterAll(() => pool.end());
const n = async (sql: string, p: unknown[] = []) => Number((await pool.query(sql, p)).rows[0].n);
const run = async (a: typeof owner, action: BulkAction, list = ids) => { const p = await previewBulk(a, { conversationIds: list, action }); return applyBulk(a, { conversationIds: list, action, token: p.token, confirm: true }); };

describe('preview', () => {
  it('changes nothing, and says exactly what would happen to each conversation', async () => {
    const before = await pool.query('SELECT id, status, tags, assignee_user_id FROM conversations ORDER BY id');
    const p = await previewBulk(owner, { conversationIds: ids, action: { type: 'add_tag', tag: 'boat-show' } });
    expect(p.counts).toEqual({ total: 5, willChange: 5, unchanged: 0, skipped: 0 }); expect(p.items[0]).toMatchObject({ outcome: 'change', to: '+ boat-show' }); expect(p.note).toMatch(/never send/);
    expect((await pool.query('SELECT id, status, tags, assignee_user_id FROM conversations ORDER BY id')).rows).toEqual(before.rows); expect(await n(`SELECT count(*) AS n FROM audit_events WHERE action='bulk.apply'`)).toBe(0);
  });
  it('separates will-change, no-change and skipped with reasons', async () => {
    await setOpen(owner, ids[0], false); await pool.query(`UPDATE conversations SET tags='{vip}' WHERE id=$1`, [ids[1]]);
    expect((await previewBulk(owner, { conversationIds: ids, action: { type: 'close' } })).counts).toMatchObject({ willChange: 4, unchanged: 1 });
    const t = await previewBulk(owner, { conversationIds: [...ids, '00000000-0000-4000-8000-000000000000'], action: { type: 'add_tag', tag: 'vip' } });
    expect(t.counts).toMatchObject({ unchanged: 1, skipped: 1 }); expect(t.items.find((i) => i.outcome === 'skip')!.reason).toMatch(/no access/);
  });
  it('refuses oversized, empty and forbidden actions (no "give to Sandra", no sending)', async () => {
    await expect(previewBulk(owner, { conversationIds: [], action: { type: 'close' } })).rejects.toThrow();
    await expect(previewBulk(owner, { conversationIds: Array.from({ length: 201 }, () => '00000000-0000-4000-8000-000000000000'), action: { type: 'close' } })).rejects.toThrow();
    await expect(previewBulk(owner, { conversationIds: ids, action: { type: 'handling', mode: 'sandra' } })).rejects.toThrow();
    await expect(previewBulk(owner, { conversationIds: ids, action: { type: 'send', body: 'x' } })).rejects.toThrow();
  });
});

describe('applying', () => {
  it('requires the preview token and the confirmation; a changed world means "preview again"', async () => {
    const action: BulkAction = { type: 'close' }; const p = await previewBulk(owner, { conversationIds: ids, action });
    await expect(applyBulk(owner, { conversationIds: ids, action, token: p.token })).rejects.toThrow(); await expect(applyBulk(owner, { conversationIds: ids, action, token: 'x'.repeat(64), confirm: true })).rejects.toThrow(/preview again/);
    await inbound('(414) 555-0101', 'a new text arrives between preview and apply'); await expect(applyBulk(owner, { conversationIds: ids, action, token: p.token, confirm: true })).rejects.toThrow(/preview again/);
    expect(await n(`SELECT count(*) AS n FROM conversations WHERE status='closed'`)).toBe(0);
  });
  it('assign / unassign', async () => {
    const r = await run(owner, { type: 'assign', userId: s.users.sam }); expect(r.counts).toMatchObject({ changed: 5, failed: 0 }); expect(await n('SELECT count(*) AS n FROM conversations WHERE assignee_user_id=$1', [s.users.sam])).toBe(5);
    expect((await run(owner, { type: 'assign', userId: s.users.sam })).counts).toMatchObject({ changed: 0, unchanged: 5 });   // idempotent
    await run(owner, { type: 'assign', userId: null }); expect(await n('SELECT count(*) AS n FROM conversations WHERE assignee_user_id IS NOT NULL')).toBe(0);
  });
  it('close and reopen; closing also stops queued automation sends', async () => {
    await setHandlingMode(owner, ids[0], 'human'); await pool.query(`UPDATE conversations SET handling_mode='sandra' WHERE id=$1`, [ids[0]]);
    const rev = Number((await pool.query('SELECT revision FROM conversations WHERE id=$1', [ids[0]])).rows[0].revision);
    await queueOutbound({ workspaceId: s.workspaceId, conversationId: ids[0], body: 'auto', senderType: 'sandra', idempotencyKey: 'b-1', expectedRevision: rev });
    await run(owner, { type: 'close' }); expect(await n(`SELECT count(*) AS n FROM conversations WHERE status='closed'`)).toBe(5);
    expect((await pool.query(`SELECT status, status_detail FROM messages WHERE idempotency_key='b-1'`)).rows[0]).toMatchObject({ status: 'suppressed', status_detail: 'conversation_closed' });
    await run(owner, { type: 'reopen' }); expect(await n(`SELECT count(*) AS n FROM conversations WHERE status='open' AND responsibility='needs_our_reply'`)).toBe(5);
  });
  it('department, tags and handling mode', async () => {
    await run(owner, { type: 'department', departmentId: s.departments.sales }); expect(await n('SELECT count(*) AS n FROM conversations WHERE department_id=$1', [s.departments.sales])).toBe(5);
    await run(owner, { type: 'add_tag', tag: 'boat-show' }); await run(owner, { type: 'add_tag', tag: 'boat-show' }); expect(await n(`SELECT count(*) AS n FROM conversations WHERE tags = ARRAY['boat-show']`)).toBe(5);   // never duplicated
    await run(owner, { type: 'remove_tag', tag: 'boat-show' }); expect(await n(`SELECT count(*) AS n FROM conversations WHERE cardinality(tags)=0`)).toBe(5);
    await run(owner, { type: 'handling', mode: 'paused' }); expect(await n(`SELECT count(*) AS n FROM conversations WHERE handling_mode='paused'`)).toBe(5);
  });
  it('mark read', async () => {
    const unread = async () => (await import('../src/domain/conversations.js')).listConversations(owner, {}).then((l) => l.filter((c: { unread: number }) => c.unread > 0).length);
    expect(await unread()).toBe(5); await run(owner, { type: 'mark_read' }); expect(await unread()).toBe(0); expect((await run(owner, { type: 'mark_read' })).counts.unchanged).toBe(5);
  });
  it('NEVER sends or schedules anything, whatever the action', async () => {
    for (const a of [{ type: 'assign', userId: s.users.sam }, { type: 'close' }, { type: 'reopen' }, { type: 'add_tag', tag: 'x' }, { type: 'mark_read' }, { type: 'handling', mode: 'human' }] as BulkAction[]) await run(owner, a);
    expect(await n(`SELECT count(*) AS n FROM messages WHERE direction='outbound'`)).toBe(0); expect(await n(`SELECT count(*) AS n FROM jobs WHERE kind IN ('send_message','scheduled_send')`)).toBe(0);
  });
  it('writes ONE audit entry with counts and no customer details', async () => {
    await run(owner, { type: 'add_tag', tag: 'secret-tag-xyz' }); const a = (await pool.query(`SELECT meta FROM audit_events WHERE action='bulk.apply'`)).rows;
    expect(a).toHaveLength(1); expect(a[0].meta).toMatchObject({ action: 'add_tag', total: 5, changed: 5, failed: 0 }); expect(JSON.stringify(a[0].meta)).not.toMatch(/hello|555|secret-tag/);
  });
});

describe('authorization is per conversation, exactly as for a single action', () => {
  it('staff can only touch conversations they can see; the rest are skipped, not leaked', async () => {
    await setDepartment(owner, ids[0], s.departments.financing); await setDepartment(owner, ids[1], s.departments.service);
    const p = await previewBulk(sam, { conversationIds: ids, action: { type: 'add_tag', tag: 'mine' } });
    expect(p.counts).toMatchObject({ willChange: 3, skipped: 2 }); expect(p.items.filter((i) => i.outcome === 'skip').every((i) => i.name === '(not available to you)' && /no access/.test(i.reason!))).toBe(true);   // no names or hints for hidden conversations
    await run(sam, { type: 'add_tag', tag: 'mine' }); expect(await n(`SELECT count(*) AS n FROM conversations WHERE 'mine' = ANY(tags)`)).toBe(3);
    expect(await n(`SELECT count(*) AS n FROM conversations WHERE id = ANY($1::uuid[]) AND 'mine' = ANY(tags)`, [[ids[0], ids[1]]])).toBe(0);
  });
  it('assigning to someone without access to the department is skipped with the reason', async () => {
    await setDepartment(owner, ids[0], s.departments.financing); const p = await previewBulk(owner, { conversationIds: [ids[0], ids[2]], action: { type: 'assign', userId: s.users.sam } });
    expect(p.items.find((i) => i.id === ids[0])).toMatchObject({ outcome: 'skip', reason: expect.stringContaining('no access to Financing') }); expect(p.items.find((i) => i.id === ids[2])!.outcome).toBe('change');
    const r = await run(owner, { type: 'assign', userId: s.users.sam }, [ids[0], ids[2]]); expect(r.counts).toMatchObject({ changed: 1, skipped: 1 });
  });
  it('staff cannot move conversations into a department they are not in; unknown people/departments are refused', async () => {
    expect((await previewBulk(sam, { conversationIds: [ids[2]], action: { type: 'department', departmentId: s.departments.service } })).items[0]).toMatchObject({ outcome: 'skip', reason: expect.stringContaining('not a member') });
    await expect(previewBulk(owner, { conversationIds: ids, action: { type: 'assign', userId: '00000000-0000-4000-8000-000000000000' } })).rejects.toThrow(/not a member/);
    await expect(previewBulk(owner, { conversationIds: ids, action: { type: 'department', departmentId: '00000000-0000-4000-8000-000000000000' } })).rejects.toThrow(/unknown department/);
  });
});

describe('HTTP', () => {
  it('preview and apply through the API', async () => {
    const app = await buildApp(); const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-relay-csrf': '1' }, payload: { email: 'owner@demo.relay.test', password: 'test-password-123' } });
    const h = { cookie: String(r.headers['set-cookie']).split(';')[0], 'x-relay-csrf': '1' }; const body = { conversationIds: ids, action: { type: 'add_tag', tag: 'api' } };
    const pv = (await app.inject({ method: 'POST', url: '/api/bulk/preview', headers: h, payload: body })).json(); expect(pv.counts.willChange).toBe(5);
    const ap = await app.inject({ method: 'POST', url: '/api/bulk/apply', headers: h, payload: { ...body, token: pv.token, confirm: true } }); expect(ap.statusCode).toBe(200); expect(ap.json().counts.changed).toBe(5);
    expect((await app.inject({ method: 'POST', url: '/api/bulk/apply', headers: h, payload: { ...body, token: pv.token } })).statusCode).toBe(400);
    await app.close(); void markRead;
  });
});
