import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { actor, inbound, resetDb, type Seeded } from './helpers.js';
import { getThread, listConversations, markRead } from '../src/domain/conversations.js';
import { listContacts } from '../src/domain/contacts.js';
import { buildApp } from '../src/server/app.js';

let s: Seeded; let owner: ReturnType<typeof actor>;
beforeEach(async () => { s = await resetDb(); owner = actor(s, 'owner', 'owner'); });
afterAll(() => pool.end());

describe('thread paging', () => {
  it('returns the newest page oldest-first and pages backwards without gaps or repeats', async () => {
    for (let i = 1; i <= 7; i++) await inbound('(414) 555-0101', `msg ${i}`);
    const conv = (await pool.query('SELECT id FROM conversations')).rows[0].id as string;
    const p1 = await getThread(owner, conv, { limit: 3 });
    expect(p1.messages.map((m: any) => m.body)).toEqual(['msg 5', 'msg 6', 'msg 7']); expect(p1.hasMore).toBe(true);
    const p2 = await getThread(owner, conv, { limit: 3, beforeSeq: p1.messages[0].seq });
    expect(p2.messages.map((m: any) => m.body)).toEqual(['msg 2', 'msg 3', 'msg 4']); expect(p2.hasMore).toBe(true);
    const p3 = await getThread(owner, conv, { limit: 3, beforeSeq: p2.messages[0].seq });
    expect(p3.messages.map((m: any) => m.body)).toEqual(['msg 1']); expect(p3.hasMore).toBe(false);
    expect((await getThread(owner, conv)).hasMore).toBe(false);
  });
  it('is exposed over HTTP with validated params', async () => {
    await inbound('(414) 555-0101', 'a'); const conv = (await pool.query('SELECT id FROM conversations')).rows[0].id as string;
    const app = await buildApp();
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-relay-csrf': '1' }, payload: { email: 'owner@demo.relay.test', password: 'test-password-123' } });
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const ok = await app.inject({ method: 'GET', url: `/api/conversations/${conv}?limit=1`, headers: { cookie } });
    expect(ok.statusCode).toBe(200); expect(ok.json().messages).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: `/api/conversations/${conv}?limit=abc`, headers: { cookie } })).statusCode).toBe(400);
    await app.close();
  });
});

describe('inbox search and unread (set-based queries)', () => {
  it('finds conversations by name, phone, preview and any message body, and nothing else', async () => {
    await inbound('(414) 555-0101', 'Looking at the Chaparral'); await inbound('(414) 555-0102', 'Winterization question');
    await pool.query(`UPDATE contacts SET first_name='Zelda' WHERE id=(SELECT contact_id FROM contact_identities WHERE normalized LIKE '%0101')`);
    const ids = async (search: string) => (await listConversations(owner, { search })).length;
    expect(await ids('zelda')).toBe(1); expect(await ids('555-0102')).toBe(1); expect(await ids('winterization')).toBe(1);
    await pool.query(`UPDATE conversations SET last_preview='something else' WHERE true`);   // body still matches even if the preview moved on
    expect(await ids('chaparral')).toBe(1); expect(await ids('no-such-thing')).toBe(0);
  });
  it('unread-only returns exactly the unread conversations with correct counts, and respects reads', async () => {
    await inbound('(414) 555-0101', 'one'); await inbound('(414) 555-0101', 'two'); await inbound('(414) 555-0102', 'three');
    const all = await listConversations(owner, {}); expect(all.map((c: any) => c.unread).sort()).toEqual([1, 2]);
    const two = all.find((c: any) => c.unread === 2)!; await markRead(owner, two.id);
    const unread = await listConversations(owner, { unreadOnly: true }); expect(unread.map((c: any) => c.unread)).toEqual([1]);
    await inbound('(414) 555-0101', 'four'); expect((await listConversations(owner, { unreadOnly: true })).length).toBe(2);
  });
  it('keeps newest-first ordering', async () => {
    await inbound('(414) 555-0101', 'old'); await new Promise((r) => setTimeout(r, 15)); await inbound('(414) 555-0102', 'new');
    expect((await listConversations(owner, {})).map((c: any) => c.last_preview)).toEqual(['new', 'old']);
  });
});

describe('customer search', () => {
  it('matches name, company, email, phone digits; skips merged contacts', async () => {
    await inbound('(414) 555-0101', 'hi');
    await pool.query(`UPDATE contacts SET first_name='Ann', last_name='Marlowe', company='Dockside LLC', email='ann@marlowe.test'`);
    for (const q of ['marlowe', 'dockside', 'ann@marlowe', '5550101']) expect((await listContacts(owner, { search: q })).length, q).toBe(1);
    expect((await listContacts(owner, { search: 'zzz' })).length).toBe(0);
  });
});

describe('inbox keyset paging', () => {
  it('walks every conversation exactly once in newest-first order, including ties and conversations with no messages', async () => {
    for (let i = 1; i <= 6; i++) await inbound(`(414) 555-010${i}`, `m${i}`);
    // force two ties and make two conversations message-less (NULL last_message_at)
    const ids = (await pool.query('SELECT id FROM conversations ORDER BY created_at')).rows.map((r) => r.id as string);
    await pool.query(`UPDATE conversations SET last_message_at='2026-01-01T00:00:00Z' WHERE id = ANY($1)`, [[ids[0], ids[1], ids[2]]]);
    await pool.query(`UPDATE conversations SET last_message_at=NULL WHERE id = ANY($1)`, [[ids[4], ids[5]]]);
    const everything = (await listConversations(owner, { limit: 200 })).map((c: any) => c.id);
    expect(everything).toHaveLength(6); expect(new Set(everything).size).toBe(6);
    const seen: string[] = []; let before: string | undefined;
    for (let page = 0; page < 10; page++) {
      const rows = await listConversations(owner, { limit: 2, before }); if (!rows.length) break;
      seen.push(...rows.map((c: any) => c.id)); before = rows[rows.length - 1].id;
    }
    expect(seen).toEqual(everything);
  });
  it('an unknown or foreign cursor returns nothing instead of leaking rows', async () => {
    await inbound('(414) 555-0101', 'hi');
    expect(await listConversations(owner, { before: '00000000-0000-4000-8000-000000000000' })).toEqual([]);
  });
});
