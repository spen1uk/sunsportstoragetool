import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { actor, inbound, resetDb, type Seeded } from './helpers.js';
import { addBoat, removeBoat, updateBoat, getContact } from '../src/domain/contacts.js';
import { setDepartment } from '../src/domain/conversations.js';
import { buildApp } from '../src/server/app.js';

let s: Seeded; let owner: ReturnType<typeof actor>; let sue: ReturnType<typeof actor>; let cid: string;
beforeEach(async () => { s = await resetDb(); owner = actor(s, 'owner', 'owner'); sue = actor(s, 'sue', 'staff', ['service']); await inbound('(414) 555-0101', 'hi'); cid = (await pool.query('SELECT contact_id FROM conversations')).rows[0].contact_id; });
afterAll(() => pool.end());

describe('customer boats', () => {
  it('adds, partially updates, confirms and removes, with audit entries', async () => {
    const id = await addBoat(owner, cid, { relation: 'interested', year: 2018, make: 'Sea Ray', model: 'Sundancer' });
    expect((await getContact(owner, cid)).boats[0]).toMatchObject({ relation: 'interested', year: 2018, make: 'Sea Ray', confirmed: false, provenance: 'staff_entered' });
    await updateBoat(owner, cid, id, { model: 'SLX 250' });
    await updateBoat(owner, cid, id, { confirmed: true });
    expect((await getContact(owner, cid)).boats[0]).toMatchObject({ make: 'Sea Ray', model: 'SLX 250', year: 2018, confirmed: true });
    await removeBoat(owner, cid, id); expect((await getContact(owner, cid)).boats).toEqual([]);
    expect((await pool.query(`SELECT action FROM audit_events WHERE action LIKE 'boat.%' ORDER BY created_at`)).rows.map((r) => r.action)).toEqual(['boat.add', 'boat.update', 'boat.update', 'boat.remove']);
  });
  it('a customer-stated boat keeps its provenance when only confirmed changes', async () => {
    const id = await addBoat(owner, cid, { relation: 'owned', make: 'Yamaha', provenance: 'customer_stated' });
    await updateBoat(owner, cid, id, { confirmed: true }); expect((await getContact(owner, cid)).boats[0].provenance).toBe('customer_stated');
    await updateBoat(owner, cid, id, { model: '242X' }); expect((await getContact(owner, cid)).boats[0].provenance).toBe('staff_entered');   // a staff correction
  });
  it('validates input', async () => {
    await expect(addBoat(owner, cid, { relation: 'owned' })).rejects.toThrow(/at least/);
    await expect(addBoat(owner, cid, { relation: 'owned', year: 1500, make: 'x' })).rejects.toThrow();
    await expect(addBoat(owner, cid, { relation: 'nope' as never, make: 'x' })).rejects.toThrow();
    const id = await addBoat(owner, cid, { relation: 'owned', make: 'Only' });
    await expect(updateBoat(owner, cid, id, { make: '' })).rejects.toThrow(/at least/);   // cannot blank the last identifying field
  });
  it('cannot touch another customer\'s boat or a customer you cannot see', async () => {
    const id = await addBoat(owner, cid, { relation: 'owned', make: 'Mine' });
    await inbound('(414) 555-0102', 'x'); const other = (await pool.query('SELECT contact_id FROM conversations WHERE contact_id<>$1', [cid])).rows[0].contact_id;
    await expect(updateBoat(owner, other, id, { make: 'Hijack' })).rejects.toThrow(/boat not found/); await expect(removeBoat(owner, other, id)).rejects.toThrow(/boat not found/);
    const conv = (await pool.query('SELECT id FROM conversations WHERE contact_id=$1', [cid])).rows[0].id; await setDepartment(owner, conv, s.departments.financing);
    await expect(addBoat(sue, cid, { relation: 'owned', make: 'x' })).rejects.toThrow(/not found/);
  });
  it('works over HTTP', async () => {
    const app = await buildApp();
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-relay-csrf': '1' }, payload: { email: 'owner@demo.relay.test', password: 'test-password-123' } });
    const h = { cookie: String(login.headers['set-cookie']).split(';')[0], 'x-relay-csrf': '1' };
    const add = await app.inject({ method: 'POST', url: `/api/contacts/${cid}/boats`, headers: h, payload: { relation: 'trade_in', year: 2010, make: 'Bayliner' } }); expect(add.statusCode).toBe(200);
    const id = add.json().id;
    expect((await app.inject({ method: 'PATCH', url: `/api/contacts/${cid}/boats/${id}`, headers: h, payload: { confirmed: true } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/contacts/${cid}/boats`, headers: h, payload: { relation: 'owned' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: `/api/contacts/${cid}/boats/${id}`, headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/api/contacts/${cid}/boats/${id}`, headers: h })).statusCode).toBe(404);
    await app.close();
  });
});
