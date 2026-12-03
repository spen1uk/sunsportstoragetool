import { createInterface } from 'node:readline';
import { pool, tx } from './pool.js';
import { migrate } from './migrate.js';
import { hashPassword } from '../domain/auth.js';
import { assertTimezone } from '../domain/time.js';
import { DEPARTMENTS, STARTER_TEMPLATES } from './defaults.js';
import { audit } from '../domain/events.js';

export interface InitInput { businessName: string; timezone: string; ownerName: string; ownerEmail: string; ownerPassword: string }

/**
 * First-time setup of a REAL installation: one workspace, the standard departments, one owner, neutral starter templates.
 * No demo users, no demo customers, no simulated channel, no fake numbers. Refuses to run if a workspace already exists.
 */
export async function initWorkspace(i: InitInput) {
  const name = i.businessName.trim(); const email = i.ownerEmail.trim().toLowerCase();
  if (!name || name.length > 120) throw new Error('business name is required (max 120 characters)');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('owner email is not a valid email address');
  if (!i.ownerName.trim()) throw new Error('owner name is required');
  if (i.ownerPassword.length < 12) throw new Error('password must be at least 12 characters');
  assertTimezone(i.timezone);
  await migrate();
  const hash = await hashPassword(i.ownerPassword);
  return tx(async (c) => {
    await c.query('LOCK TABLE workspaces IN EXCLUSIVE MODE');
    if ((await c.query('SELECT 1 FROM workspaces LIMIT 1')).rowCount) throw new Error('this installation already has a workspace; refusing to create another');
    const ws = (await c.query('INSERT INTO workspaces (name, timezone) VALUES ($1,$2) RETURNING id', [name, i.timezone])).rows[0].id as string;
    for (const [key, dname, restricted] of DEPARTMENTS) await c.query('INSERT INTO departments (workspace_id,key,name,restricted) VALUES ($1,$2,$3,$4)', [ws, key, dname, restricted]);
    const u = (await c.query('INSERT INTO users (email,name,password_hash) VALUES ($1,$2,$3) RETURNING id', [email, i.ownerName.trim(), hash])).rows[0].id as string;
    await c.query(`INSERT INTO memberships (workspace_id,user_id,role) VALUES ($1,$2,'owner')`, [ws, u]);
    for (const [category, tname, body] of STARTER_TEMPLATES) {
      const t = (await c.query('INSERT INTO templates (workspace_id, category, name, created_by) VALUES ($1,$2,$3,$4) RETURNING id', [ws, category, tname, u])).rows[0].id;
      await c.query('INSERT INTO template_versions (template_id, version, body, created_by) VALUES ($1,1,$2,$3)', [t, body, u]);
    }
    await audit(c, { workspaceId: ws, actorUserId: u, action: 'workspace.init', targetType: 'workspace', targetId: ws, meta: { owner: email } });
    return { workspaceId: ws, ownerUserId: u };
  });
}

function ask(q: string, hidden = false): Promise<string> {
  // Not at a keyboard (script, service, CI): never hang waiting for an answer. Optional questions take their default; required ones fail with a clear message.
  if (!process.stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) { (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => { if (s.includes(q)) process.stdout.write(s); }; }   // echo nothing while typing a password
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a); });
  });
}

// CLI: values come from INIT_* environment variables, or are asked for interactively (the password is never echoed or logged).
if (process.argv[1]?.endsWith('init.ts') || process.argv[1]?.endsWith('init.js')) {
  (async () => {
    const e = process.env;
    const input: InitInput = {
      businessName: e.INIT_BUSINESS_NAME ?? ((await ask('Business name [Sun Sport Marine]: ')) || 'Sun Sport Marine'),
      timezone: e.INIT_TIMEZONE ?? ((await ask('Time zone [America/Chicago]: ')) || 'America/Chicago'),
      ownerName: e.INIT_OWNER_NAME ?? (await ask('Owner name: ')),   // empty when not interactive: initWorkspace then reports exactly what is missing
      ownerEmail: e.INIT_OWNER_EMAIL ?? (await ask('Owner email (your login): ')),
      ownerPassword: e.INIT_OWNER_PASSWORD ?? (await ask('Owner password (12+ characters, not shown): ', true)),
    };
    const r = await initWorkspace(input);
    console.log(`Created workspace ${r.workspaceId}. Log in as ${input.ownerEmail}. No demo data was added.`);
    await pool.end();
  })().catch((err) => { console.error(`init failed: ${err.message}`); process.exit(1); });
}
