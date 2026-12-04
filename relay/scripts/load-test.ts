/**
 * Load / capacity test. Builds a large SYNTHETIC dataset in a throwaway database, then measures real API latency (HTTP, real auth),
 * inbound ingestion and outbound queue+worker throughput. Refuses to run against any database whose name doesn't contain "load" or "test".
 *   createdb relay_load; DATABASE_URL=postgres://relay:relay_dev_only@localhost:5432/relay_load RELAY_RATE_LIMIT_MAX=1000000 \
 *     LOAD_CONTACTS=20000 LOAD_MESSAGES=400000 npx tsx scripts/load-test.ts
 * Uses the in-process simulator SMS provider: nothing is sent anywhere. Numbers describe THIS machine, not a production promise.
 */
import { performance } from 'node:perf_hooks';
import { pool } from '../src/db/pool.js';
import { seed } from '../src/db/seed.js';
import { buildApp } from '../src/server/app.js';
import { processWebhookEvent } from '../src/domain/inbound.js';
import { queueOutbound } from '../src/domain/messaging.js';
import { runOne } from '../src/domain/queue.js';
import { handlers } from '../src/worker/handlers.js';

const dbName = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1);
if (!/load|test/.test(dbName)) { console.error(`refusing to run against database "${dbName}" (name must contain load or test)`); process.exit(2); }
const N_CONTACTS = Number(process.env.LOAD_CONTACTS ?? 20000), N_MSGS = Number(process.env.LOAD_MESSAGES ?? 400000), BIG = Number(process.env.LOAD_BIG_THREAD ?? 5000);
const PORT = 4391;
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0; };
const rows: string[][] = [];
const fmt = (n: number) => n.toFixed(1);

async function main() {
  console.log(`DB ${dbName}: ${N_CONTACTS} contacts, ${N_MSGS} messages (+1 thread of ${BIG})`);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const s = await seed({ password: 'load-test-password' });
  const ws = s.workspaceId;
  const ch = (await pool.query(`SELECT id FROM channels WHERE workspace_id=$1`, [ws])).rows[0].id as string;

  let t = performance.now();
  await pool.query(`INSERT INTO contacts (workspace_id, first_name, last_name, email, tags, created_at)
    SELECT $1, (ARRAY['Casey','Jordan','Sam','Riley','Taylor','Morgan','Alex','Drew'])[1+i%8], 'Load'||i, 'load'||i||'@example.test', CASE WHEN i%10=0 THEN ARRAY['vip'] ELSE '{}' END, now() - (i||' minutes')::interval
    FROM generate_series(1,$2) i`, [ws, N_CONTACTS]);
  await pool.query(`INSERT INTO contact_identities (workspace_id, contact_id, kind, original_value, normalized, is_primary)
    SELECT workspace_id, id, 'phone', '(414) 2'||lpad((row_number() over (order by created_at))::text,6,'0'), '+14142'||lpad((row_number() over (order by created_at))::text,6,'0'), true FROM contacts WHERE workspace_id=$1`, [ws]);
  await pool.query(`INSERT INTO conversations (workspace_id, contact_id, channel_id, contact_identity_id, department_id, responsibility, assignee_user_id, last_message_at, last_inbound_at, last_preview)
    SELECT c.workspace_id, c.id, $2, i.id, (SELECT id FROM departments WHERE workspace_id=$1 AND key='sales'), (ARRAY['needs_our_reply','waiting_on_customer','needs_our_reply','closed'])[1+(row_number() over ())%4]::text,
           CASE WHEN random()<0.5 THEN $3::uuid END, c.created_at, c.created_at, 'hello' FROM contacts c JOIN contact_identities i ON i.contact_id=c.id WHERE c.workspace_id=$1`, [ws, ch, s.users.sam]);
  await pool.query(`UPDATE conversations SET status='closed' WHERE responsibility='closed' AND workspace_id=$1`, [ws]);
  await pool.query(`INSERT INTO messages (workspace_id, conversation_id, direction, sender_type, body, status, created_at)
    SELECT $1, c.id, CASE WHEN g%2=0 THEN 'inbound' ELSE 'outbound' END, CASE WHEN g%2=0 THEN 'customer' ELSE 'staff' END,
           'Synthetic message '||g||' about a boat, budget and a storage question for the load test.', CASE WHEN g%2=0 THEN 'received' ELSE 'delivered' END, now() - ((g%100000)||' seconds')::interval
    FROM (SELECT id, row_number() over () AS rn FROM conversations WHERE workspace_id=$1) c
    JOIN generate_series(1,$2) g ON (g % $3) + 1 = c.rn`, [ws, N_MSGS, N_CONTACTS]);
  const big = (await pool.query(`SELECT id FROM conversations WHERE workspace_id=$1 ORDER BY created_at LIMIT 1`, [ws])).rows[0].id as string;
  await pool.query(`INSERT INTO messages (workspace_id, conversation_id, direction, sender_type, body, status, created_at)
    SELECT $1, $2, CASE WHEN g%2=0 THEN 'inbound' ELSE 'outbound' END, CASE WHEN g%2=0 THEN 'customer' ELSE 'staff' END, 'Long thread message '||g, 'delivered', now() - (g||' minutes')::interval FROM generate_series(1,$3) g`, [ws, big, BIG]);
  await pool.query('ANALYZE');
  const counts = (await pool.query(`SELECT (SELECT count(*) FROM contacts) c, (SELECT count(*) FROM conversations) v, (SELECT count(*) FROM messages) m, pg_size_pretty(pg_database_size(current_database())) sz`)).rows[0];
  console.log(`generated in ${fmt((performance.now() - t) / 1000)}s:`, counts);

  process.env.RELAY_RATE_LIMIT_MAX ??= '1000000';
  const app = await buildApp(); await app.listen({ port: PORT, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${PORT}`;
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-relay-csrf': '1' }, body: JSON.stringify({ email: 'owner@demo.relay.test', password: 'load-test-password' }) });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  if (!cookie) throw new Error('login failed');
  const get = async (path: string) => { const r = await fetch(base + path, { headers: { cookie, 'x-relay-csrf': '1' } }); const body = await r.arrayBuffer(); return { status: r.status, bytes: body.byteLength }; };

  const randConv = async () => (await pool.query(`SELECT id FROM conversations WHERE workspace_id=$1 ORDER BY random() LIMIT 1`, [ws])).rows[0].id as string;
  const randContact = async () => (await pool.query(`SELECT id FROM contacts WHERE workspace_id=$1 ORDER BY random() LIMIT 1`, [ws])).rows[0].id as string;
  const bench = async (name: string, path: string | (() => Promise<string> | string), n: number, conc: number) => {
    const lat: number[] = []; let bad = 0, bytes = 0; const t0 = performance.now(); let next = 0;
    const paths = await Promise.all(Array.from({ length: n }, async () => (typeof path === "function" ? path() : path)));
    await Promise.all(Array.from({ length: conc }, async () => { while (next < n) { const i = next++; const a = performance.now(); const r = await get(paths[i]); lat.push(performance.now() - a); bytes = Math.max(bytes, r.bytes); if (r.status !== 200) bad++; } }));
    const wall = (performance.now() - t0) / 1000;
    rows.push([name, String(conc), String(n), fmt(pct(lat, 50)), fmt(pct(lat, 95)), fmt(Math.max(...lat)), fmt(n / wall), `${(bytes / 1024).toFixed(0)} KB`, String(bad)]);
  };
  for (const conc of [1, 10]) {
    await bench('inbox: open conversations', '/api/conversations?status=open', 40, conc);
    await bench('inbox: needs our reply', '/api/conversations?responsibility=needs_our_reply', 40, conc);
    await bench('inbox: unread only', '/api/conversations?unread=1', 20, conc);
    await bench('inbox: text search', '/api/conversations?search=Load123', 40, conc);
    await bench('contacts: list', '/api/contacts', 40, conc);
    await bench('contacts: search', '/api/contacts?search=Load77', 40, conc);
    await bench('thread (typical, ~20 msgs)', async () => `/api/conversations/${await randConv()}`, 60, conc);
    await bench(`thread (${BIG}-message history)`, `/api/conversations/${big}`, 10, conc);
    await bench('contact detail', async () => `/api/contacts/${await randContact()}`, 60, conc);
  }
  await bench('duplicate candidates', '/api/contacts/duplicates', 3, 1);

  // inbound ingestion (domain level, real DB writes + dedupe + fence bump)
  const phones = (await pool.query(`SELECT normalized FROM contact_identities WHERE workspace_id=$1 ORDER BY random() LIMIT 3000`, [ws])).rows.map((r) => r.normalized as string);
  const ing = async (label: string, list: string[], conc: number) => {
    const t0 = performance.now(); let i = 0, err = 0;
    await Promise.all(Array.from({ length: conc }, async () => { while (i < list.length) { const p = list[i++]; try { await processWebhookEvent('simulator', { type: 'inbound', eventId: `ld-${label}-${i}-${Math.random()}`, providerMessageId: `ldpm-${label}-${i}-${Math.random()}`, from: p, to: '+12625550100', body: 'Is the Sea Ray still available?', occurredAt: new Date() }); } catch (e) { if (!err++) console.log("first inbound error:", (e as Error).message); } } }));
    const sec = (performance.now() - t0) / 1000; console.log(`inbound ${label}: ${list.length} msgs, concurrency ${conc}: ${fmt(list.length / sec)} msg/s, errors ${err}`);
  };
  await ing('serial', phones.slice(0, 500), 1); await ing('parallel', phones.slice(500, 3000), 8);

  // outbound: queue + worker drain
  const targets = (await pool.query(`SELECT id FROM conversations WHERE workspace_id=$1 AND status='open' ORDER BY random() LIMIT 1000`, [ws])).rows.map((r) => r.id as string);
  t = performance.now(); let qi = 0, qerr = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (qi < targets.length) { const id = targets[qi++]; try { await queueOutbound({ workspaceId: ws, conversationId: id, body: 'Load test reply', senderType: 'staff', senderUserId: s.users.owner, idempotencyKey: `ld-out-${id}-${Math.random()}`, force: true }); } catch { qerr++; } } }));
  const qsec = (performance.now() - t) / 1000;
  t = performance.now(); let drained = 0; while (await runOne(handlers)) drained++;
  const dsec = (performance.now() - t) / 1000;
  const st = (await pool.query(`SELECT status, count(*)::int n FROM messages WHERE body='Load test reply' GROUP BY status`)).rows;
  console.log(`outbound: queued ${targets.length - qerr}/${targets.length} in ${fmt(qsec)}s (${fmt(targets.length / qsec)}/s, errors ${qerr}); worker drained ${drained} jobs in ${fmt(dsec)}s (${fmt(drained / dsec)}/s); statuses`, JSON.stringify(st));

  console.log('\nAPI latency (ms), HTTP with auth, real Postgres');
  console.log(['endpoint', 'conc', 'n', 'p50', 'p95', 'max', 'req/s', 'max body', 'non-200'].join(' | '));
  for (const r of rows) console.log(r.join(' | '));
  await app.close(); await pool.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
