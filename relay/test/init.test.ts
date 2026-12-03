import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { initWorkspace } from '../src/db/init.js';
import { migrate } from '../src/db/migrate.js';
import { login } from '../src/domain/auth.js';
import { buildApp } from '../src/server/app.js';

const good = { businessName: 'Sun Sport Marine', timezone: 'America/Chicago', ownerName: 'Pat Owner', ownerEmail: 'Pat@Example.com', ownerPassword: 'a-long-password-123' };
beforeEach(async () => { await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); });
afterAll(() => pool.end());
const n = async (sql: string) => Number((await pool.query(sql)).rows[0].n);

describe('first-time setup of a real installation', () => {
  it('creates one workspace, the standard departments, one owner and neutral templates — and nothing demo', async () => {
    const r = await initWorkspace(good);
    expect(await n('SELECT count(*) AS n FROM workspaces')).toBe(1); expect(await n('SELECT count(*) AS n FROM users')).toBe(1);
    expect((await pool.query('SELECT key, restricted FROM departments ORDER BY key')).rows.map((d) => `${d.key}${d.restricted ? '*' : ''}`)).toEqual(['brokerage', 'financing*', 'sales', 'service', 'storage']);
    expect((await pool.query(`SELECT role FROM memberships WHERE workspace_id=$1`, [r.workspaceId])).rows).toEqual([{ role: 'owner' }]);
    expect(await n('SELECT count(*) AS n FROM channels')).toBe(0);       // no simulated channel, no fake number
    expect(await n('SELECT count(*) AS n FROM contacts')).toBe(0); expect(await n('SELECT count(*) AS n FROM conversations')).toBe(0);
    expect(await n('SELECT count(*) AS n FROM templates')).toBeGreaterThan(0);
    expect((await pool.query('SELECT email FROM users')).rows[0].email).toBe('pat@example.com');
    expect(await n(`SELECT count(*) AS n FROM audit_events WHERE action='workspace.init'`)).toBe(1);
  });
  it('the owner can log in with the chosen password, and the demo accounts do not exist', async () => {
    await initWorkspace(good);
    expect(await login('pat@example.com', 'a-long-password-123')).toBeTruthy(); expect(await login('pat@example.com', 'wrong-password-123')).toBeNull();
    expect(await login('owner@demo.relay.test', 'relay-demo-password')).toBeNull();
    const app = await buildApp(); const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-relay-csrf': '1' }, payload: { email: 'pat@example.com', password: 'a-long-password-123' } });
    expect(r.statusCode).toBe(200); await app.close();
  });
  it('refuses to run twice, and refuses weak or malformed input', async () => {
    await initWorkspace(good); await expect(initWorkspace(good)).rejects.toThrow(/already has a workspace/);
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await expect(initWorkspace({ ...good, ownerPassword: 'short' })).rejects.toThrow(/12 characters/);
    await expect(initWorkspace({ ...good, ownerEmail: 'not-an-email' })).rejects.toThrow(/valid email/);
    await expect(initWorkspace({ ...good, businessName: '  ' })).rejects.toThrow(/business name/);
    await expect(initWorkspace({ ...good, timezone: 'Mars/Base' })).rejects.toThrow(/timezone/);
    await migrate(); expect(await n('SELECT count(*) AS n FROM workspaces')).toBe(0);   // a refused setup leaves nothing behind
  });
  it('concurrent setups cannot create two workspaces', async () => {
    const rs = await Promise.allSettled([initWorkspace(good), initWorkspace({ ...good, ownerEmail: 'other@example.com' })]);
    expect(rs.filter((x) => x.status === 'fulfilled')).toHaveLength(1); expect(await n('SELECT count(*) AS n FROM workspaces')).toBe(1);
  });
});
