import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { actor, inbound, resetDb, type Seeded } from './helpers.js';
import { listConversations, updateTags, MAX_TAGS, setDepartment } from '../src/domain/conversations.js';
import { buildApp } from '../src/server/app.js';

let s: Seeded; let owner: ReturnType<typeof actor>; let sue: ReturnType<typeof actor>; let conv: string;
beforeEach(async () => { s = await resetDb(); owner = actor(s, 'owner', 'owner'); sue = actor(s, 'sue', 'staff', ['service']); await inbound('(414) 555-0101', 'hi'); conv = (await pool.query('SELECT id FROM conversations')).rows[0].id; });
afterAll(() => pool.end());

describe('conversation tags', () => {
  it('adds, removes, dedupes case-insensitively, trims, and never touches the send fence or responsibility', async () => {
    const before = (await pool.query('SELECT revision, responsibility FROM conversations WHERE id=$1', [conv])).rows[0];
    expect(await updateTags(owner, conv, { add: '  Hot   Lead ' })).toEqual(['Hot Lead']);
    expect(await updateTags(owner, conv, { add: 'hot lead' })).toEqual(['Hot Lead']);
    expect(await updateTags(owner, conv, { add: 'trade-in' })).toEqual(['Hot Lead', 'trade-in']);
    expect(await updateTags(owner, conv, { remove: 'HOT LEAD' })).toEqual(['trade-in']);
    expect((await pool.query('SELECT revision, responsibility FROM conversations WHERE id=$1', [conv])).rows[0]).toEqual(before);
    expect((await pool.query(`SELECT count(*)::int n FROM timeline_events WHERE type='tag'`)).rows[0].n).toBe(3);
  });
  it('rejects empty tags and more than the maximum', async () => {
    await expect(updateTags(owner, conv, { add: '   ' })).rejects.toThrow(/empty/);
    for (let i = 0; i < MAX_TAGS; i++) await updateTags(owner, conv, { add: `t${i}` });
    await expect(updateTags(owner, conv, { add: 'one-too-many' })).rejects.toThrow(/at most/);
  });
  it('people cannot tag conversations they cannot see', async () => {
    await setDepartment(owner, conv, s.departments.financing);
    await expect(updateTags(sue, conv, { add: 'nope' })).rejects.toThrow(/not found/);
  });
  it('the inbox can filter by tag (exact, case-insensitive-safe via stored case)', async () => {
    await inbound('(414) 555-0102', 'other'); await updateTags(owner, conv, { add: 'vip' });
    expect((await listConversations(owner, { tag: 'vip' })).map((c: any) => c.id)).toEqual([conv]); expect(await listConversations(owner, { tag: 'nothing' })).toEqual([]);
  });
  it('works over HTTP and validates the body', async () => {
    const app = await buildApp();
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-relay-csrf': '1' }, payload: { email: 'owner@demo.relay.test', password: 'test-password-123' } });
    const h = { cookie: String(login.headers['set-cookie']).split(';')[0], 'x-relay-csrf': '1' };
    expect((await app.inject({ method: 'POST', url: `/api/conversations/${conv}/tags`, headers: h, payload: { add: 'web' } })).json()).toEqual({ tags: ['web'] });
    expect((await app.inject({ method: 'POST', url: `/api/conversations/${conv}/tags`, headers: h, payload: { add: 'a', remove: 'b' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `/api/conversations/${conv}/tags`, headers: h, payload: {} })).statusCode).toBe(400);
    const cid = (await pool.query('SELECT contact_id FROM conversations')).rows[0].contact_id;
    expect((await app.inject({ method: 'PATCH', url: `/api/contacts/${cid}`, headers: h, payload: { tags: ['x'.repeat(41)] } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: `/api/contacts/${cid}`, headers: h, payload: { tags: ['customer'] } })).statusCode).toBe(200);
    await app.close();
  });
});
