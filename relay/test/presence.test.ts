import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { pool } from '../src/db/pool.js';
import { config } from '../src/config.js';
import { actor, inbound, resetDb, type Seeded } from './helpers.js';
import { beat, prunePresence, viewerCounts, viewers } from '../src/domain/presence.js';
import { setDepartment } from '../src/domain/conversations.js';
import { buildApp } from '../src/server/app.js';

let s: Seeded; let owner: ReturnType<typeof actor>; let sam: ReturnType<typeof actor>; let sue: ReturnType<typeof actor>; let conv: string;
beforeEach(async () => {
  s = await resetDb(); owner = { ...actor(s, 'owner', 'owner'), name: 'Owner' }; sam = { ...actor(s, 'sam', 'staff', ['sales']), name: 'Sam' }; sue = { ...actor(s, 'sue', 'staff', ['service']), name: 'Sue' };
  await inbound('(414) 555-0101', 'hi'); conv = (await pool.query('SELECT id FROM conversations')).rows[0].id;
});
afterAll(() => pool.end());

describe('presence', () => {
  it('shows other people who are in the conversation, never yourself', async () => {
    await beat(sam, conv); await beat(owner, conv);
    expect((await viewers(owner, conv)).map((v) => v.name)).toEqual(['Sam Sales']); expect((await viewers(sam, conv)).map((v) => v.name)).toEqual(['Demo Owner']);
  });
  it('a person is in one conversation at a time; leaving clears them', async () => {
    await inbound('(414) 555-0102', 'second'); const other = (await pool.query('SELECT id FROM conversations WHERE id<>$1', [conv])).rows[0].id;
    await beat(sam, conv); expect((await viewers(owner, conv))).toHaveLength(1); await beat(sam, other); expect(await viewers(owner, conv)).toHaveLength(0); expect(await viewers(owner, other)).toHaveLength(1);
    await beat(sam, null); expect(await viewers(owner, other)).toHaveLength(0);
  });
  it('a viewer who stops sending heartbeats disappears after the window; old rows are pruned', async () => {
    await beat(sam, conv); await pool.query(`UPDATE presence SET seen_at = now() - interval '40 seconds'`); expect(await viewers(owner, conv)).toHaveLength(0);
    await pool.query(`UPDATE presence SET seen_at = now() - interval '2 hours'`); expect(await prunePresence()).toBe(1);
  });
  it('cannot be used to look at, or learn about, conversations you cannot see', async () => {
    await setDepartment(owner, conv, s.departments.financing);
    await expect(beat(sam, conv)).rejects.toThrow(/not found/); await expect(viewers(sam, conv)).rejects.toThrow(/not found/); await beat(owner, conv); expect(await viewerCounts(sam, [conv])).toEqual({});   // someone IS there, but sam must not even learn a count for a conversation he cannot see
    expect(await viewerCounts(sue, [conv])).toEqual({});
  });
  it('counts for the list are per conversation and exclude yourself', async () => {
    await beat(sam, conv); await beat(sue, conv); expect(await viewerCounts(owner, [conv])).toEqual({ [conv]: 2 }); expect(await viewerCounts(sam, [conv])).toEqual({ [conv]: 1 }); expect(await viewerCounts(owner, [])).toEqual({});
  });
  it('realtime events fire when someone enters, switches or leaves, but NOT on every heartbeat', async () => {
    const c = new pg.Client({ connectionString: config.databaseUrl }); await c.connect(); await c.query('LISTEN relay_events'); const got: string[] = [];
    c.on('notification', (m) => { const e = JSON.parse(m.payload ?? '{}'); if (e.type === 'presence') got.push(e.data.conversationId); });
    await beat(sam, conv); await beat(sam, conv); await beat(sam, conv); await new Promise((r) => setTimeout(r, 200)); expect(got).toEqual([conv]);
    await beat(sam, null); await new Promise((r) => setTimeout(r, 200)); expect(got).toEqual([conv, conv]); await c.end();
  });
  it('HTTP: heartbeat and viewers; unauthenticated requests are refused', async () => {
    const app = await buildApp(); const login = async (e: string) => String((await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-relay-csrf': '1' }, payload: { email: e, password: 'test-password-123' } })).headers['set-cookie']).split(';')[0];
    const hs = { cookie: await login('sam@demo.relay.test'), 'x-relay-csrf': '1' }; const ho = { cookie: await login('owner@demo.relay.test'), 'x-relay-csrf': '1' };
    expect((await app.inject({ method: 'POST', url: '/api/presence', headers: hs, payload: { conversationId: conv } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/conversations/${conv}/viewers`, headers: ho })).json().map((v: { name: string }) => v.name)).toEqual(['Sam Sales']);
    expect((await app.inject({ method: 'POST', url: '/api/presence', headers: { 'x-relay-csrf': '1' }, payload: { conversationId: conv } })).statusCode).toBe(401);
    await app.close();
  });
});
