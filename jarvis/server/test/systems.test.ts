import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { makeDb } from './helpers.ts';
import * as S from '../systems.ts';
import * as gw from '../llm/gateway.ts';
import type { CompletionRequest, Completion, Provider, ToolCall } from '../llm/types.ts';
import * as A from '../agent.ts';
import * as sandra from '../sandra.ts';
import { converse } from '../converse.ts';
import { buildContext } from '../context.ts';
import { seedStructure } from '../seed.ts';
import * as goalsMod from '../goals.ts';
const createGoal = (db: any, title: string, owner: string) => goalsMod.create(db, { title, ownerAgent: owner });

const orig = gw.registry.providers; afterEach(() => { gw.registry.providers = orig; sandra._hooks.setFetch(null); delete process.env.SANDRA_DIGEST_TOKEN; });

test('this week\'s focus: at most three systems at once, each change is logged, clearing frees a slot', () => {
  const db = makeDb(); S.update(db, 'ssm', { focus: 'heated storage launch' }); S.update(db, 'crypto', { focus: 'build the DCA system' }); S.update(db, 'gip', { focus: 'weekly content queue' });
  assert.throws(() => S.update(db, 'relay', { focus: 'finish the demo' }), /Only 3 systems/); S.update(db, 'gip', { focus: 'a different focus' });   // changing an existing one is fine
  S.update(db, 'gip', { focus: '' }); S.update(db, 'relay', { focus: 'finish the demo' }); assert.equal(S.list(db).filter((s) => s.focus).length, 3);
  assert.deepEqual((S.get(db, 'gip')!.log as any[]).map((l) => l.text).reverse(), ['weekly content queue', 'a different focus', '(focus cleared)']);
  assert.throws(() => S.update(db, 'ssm', { focus: 'the wifi password is hunter2hunter2' }), /secret/);
});

test('Luke can add systems and moons; only what he added can be removed; seeded systems cannot; status can never be set by hand', () => {
  const db = makeDb(); const sid = S.addSystem(db, { name: 'Dock Rentals', description: 'rent docks by the season' }); const mid = S.addMoon(db, sid, { name: 'Pricing' });
  const s = S.get(db, sid)!; assert.deepEqual([s.status, s.moons.map((m) => m.id)], ['planned', [mid]]); assert.ok(s.priority > 9);
  assert.equal(S.removeUserMade(db, 'ssm'), false); assert.equal(S.removeUserMade(db, sid), true); assert.equal(S.get(db, sid), null);
  assert.throws(() => S.update(db, 'ssm', { status: 'connected' } as any)); for (let i = 0; i < 14; i++) try { S.addMoon(db, 'relay', { name: `Extra ${i}` }); } catch { /* cap */ }
  assert.throws(() => S.addMoon(db, 'relay', { name: 'One too many' }), /at most 14/); assert.throws(() => S.addSystem(db, { name: 'Excluded api key sk-ant-abcdefghijklmnopqrstuvwxyz0123456789' }), /secret/);
});

test('notes, decisions and the money ledger per system; dependencies only between real systems; pause is recorded', () => {
  const db = makeDb(); S.addLog(db, 'relay', 'decision', 'Price Relay at half of Kenect for the first ten customers'); S.addLog(db, 'relay', 'note', 'Demo works on Sun Sport Marine test data');
  S.addMoney(db, 'gip', { kind: 'income', dollars: 49.5, label: 'Spreadsheet sale' }, Date.now()); S.addMoney(db, 'gip', { kind: 'expense', dollars: 20, label: 'Video editor subscription' }, Date.now());
  const g = S.get(db, 'gip')!; assert.deepEqual([g.ledger.monthIncomeCents, g.ledger.monthExpenseCents], [4950, 2000]); assert.equal((S.get(db, 'relay')!.log as any[]).length, 2);
  S.update(db, 'gip', { dependsOn: ['crypto', 'nonsense', 'gip'] }); assert.deepEqual(S.get(db, 'gip')!.dependsOn, ['crypto']);
  S.update(db, 'relay', { paused: true }); assert.equal(S.get(db, 'relay')!.paused, true); assert.ok(db.prepare("SELECT 1 FROM audit WHERE action='system.paused'").get());
  assert.throws(() => S.addMoney(db, 'gip', { kind: 'income', dollars: -5, label: 'x' })); assert.throws(() => S.addMoney(db, 'nope', { kind: 'income', dollars: 5, label: 'xx' }), /No such system/);
});

test('goals owned by a system or one of its moons show on its page', () => {
  const db = makeDb(); createGoal(db, 'Run the DCA system by March', 'crypto-dca'); createGoal(db, 'Open a second location', 'ssm'); createGoal(db, 'Unrelated', 'proj');
  assert.deepEqual(S.get(db, 'crypto')!.goals.map((g) => g.title), ['Run the DCA system by March']); assert.equal(S.get(db, 'ssm')!.goals.length, 1);
});

test('the starter brief for a head agent: what it is, its moons, the read-only contract, the right private rules, and no secrets', () => {
  const db = makeDb(); S.update(db, 'crypto', { focus: 'build DCA first' }); const b = S.starterBrief(db, 'crypto')!;
  assert.match(b, /head AI agent of \*\*Luke's Crypto Investing Systems\*\*/); assert.match(b, /DCA[\s\S]*Asset Rotation[\s\S]*Buy & Hold[\s\S]*Trading/); assert.match(b, /ONE read-only digest route/); assert.match(b, /PRIVATE[\s\S]*Never hold exchange keys in Jarvis/); assert.match(b, /paper first/); assert.match(b, /priority #2[\s\S]*build DCA first/);
  assert.match(S.starterBrief(db, 'gip')!, /approval queue[\s\S]*rate limits/); assert.match(S.starterBrief(db, 'relay')!, /carrier registration/); assert.equal(S.starterBrief(db, 'nope'), null);
  for (const sp of S.list(db)) assert.doesNotMatch(S.starterBrief(db, sp.id)!, /sk-ant|api[_ -]?key\s*[:=]|password\s*[:=]/i);
});

test('Jarvis knows his businesses: the chat context lists them in priority order with focus and honest status', () => {
  const db = makeDb(); S.update(db, 'ssm', { focus: 'heated storage launch' }); const c = buildContext(db);
  assert.match(c, /LUKE'S BUSINESSES[\s\S]*#1 Sun Sport Marine: planned, this week: heated storage launch[\s\S]*#2 Luke's Crypto Investing Systems \(private\): planned/); assert.match(c, /Boot Business: planned, not started/);
});

test('the chat brain manages the universe by talking: list, focus, notes, money, add a system; and it cannot mark anything connected', async () => {
  const db = makeDb(); A.setMode(db, 'smart'); const reqs: CompletionRequest[] = [];
  const plan: { name: string; input: any }[] = [{ name: 'systems', input: { action: 'list' } }, { name: 'systems', input: { action: 'set_focus', system: 'relay', text: 'finish the demo' } }, { name: 'systems', input: { action: 'add_note', system: 'getting it pure', text: 'Wix site needs a new homepage' } }, { name: 'systems', input: { action: 'add_money', system: 'gip', money_kind: 'income', dollars: 25, text: 'First sale' } }, { name: 'systems', input: { action: 'add_system', name: 'Dock Rentals', text: 'rent docks' } }, { name: 'systems', input: { action: 'show', system: 'crypto' } }, { name: 'systems', input: { action: 'set_focus', system: 'nonsense', text: 'x' } }];
  gw.registry.providers = { anthropic: { id: 'anthropic', available: () => true, async complete(req) { reqs.push(req); const n = reqs.filter((x) => x.tools).length - 1; const first = n === 0; return { text: first ? '' : 'All sorted, sir.', toolCalls: first ? plan.map((p, i) => ({ id: `t${i}`, name: p.name, input: p.input }) as ToolCall) : undefined, content: first ? plan.map((p, i) => ({ type: 'tool_use', id: `t${i}`, name: p.name, input: p.input })) : [{ type: 'text', text: 'All sorted, sir.' }], model: req.model, stopReason: first ? 'tool_use' : 'end_turn', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0 } } as Completion; } } as Provider };
  const r = await converse(db, 'organize my businesses'); assert.equal(r.text, 'All sorted, sir.');
  const res = (reqs.filter((x) => x.tools)[1].blocks as any[]).filter((b) => b.role === 'user' && Array.isArray(b.content)).flatMap((b) => b.content).map((x: any) => String(x.content));
  assert.match(res[0], /#1 Sun Sport Marine[\s\S]*#2 Luke's Crypto/); assert.match(res[1], /FOCUS SET for Relay/); assert.match(res[2], /SAVED to Getting It Pure/); assert.match(res[3], /RECORDED income of \$25/); assert.match(res[4], /ADDED system Dock Rentals/); assert.match(res[5], /private[\s\S]*Moons: DCA; Asset Rotation/); assert.match(res[6], /FAILED: no system matching/);
  assert.equal(S.get(db, 'relay')!.focus, 'finish the demo'); assert.equal(S.get(db, 'gip')!.ledger.monthIncomeCents, 2500);
  assert.equal((db.prepare("SELECT status_kind s FROM agents WHERE id='relay'").get() as any).s, 'planned', 'no tool can mark a system connected');
});

test('Sun Sport Marine shows as connected only when Sandra\'s digest really works, goes stale if it then fails, and never connects without a token', async () => {
  const db = makeDb(); process.env.SANDRA_DIGEST_TOKEN = 'tok-1234567890abcdef'; sandra.setUrl(db, 'http://localhost:5290'); const st = () => (db.prepare("SELECT status_kind s FROM agents WHERE id='ssm'").get() as any).s;
  const fake = (status: number, body: unknown = { units: { total: 4 } }) => sandra._hooks.setFetch(async () => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) }));
  fake(401); await sandra.fetchDigest(db, { fresh: true }); assert.equal(st(), 'planned'); fake(200); await sandra.fetchDigest(db, { fresh: true, at: Date.now() + 1 }); assert.equal(st(), 'connected');
  fake(500); await sandra.fetchDigest(db, { fresh: true, at: Date.now() + 2 }); assert.equal(st(), 'stale');
});

test('upgrade: a database from before this change (old Trading, Investing and Health systems, goals and delegations pointing at them) is carried over cleanly', () => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON'); const dir = path.join(import.meta.dirname, '..', 'migrations'); const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const f of files.filter((x) => x < '041')) { db.exec(fs.readFileSync(path.join(dir, f), 'utf8')); db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(f, 'x'); }
  const ag = db.prepare("INSERT INTO agents(id,name,role,parent_id,status_kind,description,sort,members) VALUES(?,?,?,?,?,?,?,'[]')");
  ag.run('jarvis', 'Jarvis', 'ceo', null, 'live', '', 0); for (const [i, n, p] of [['trading', 'Trading', 'jarvis'], ['trading-risk', 'Risk', 'trading'], ['investing', 'Investing', 'jarvis'], ['investing-data', 'Data', 'investing'], ['health', 'Health', 'jarvis']] as const) ag.run(i, n, i.includes('-') ? 'employee' : 'manager', p, 'planned', '', 1);
  db.prepare("INSERT INTO layouts(key,json,updated_at) VALUES('universe','{}',1)").run();
  db.prepare("INSERT INTO goals(id,title,why,horizon,target_date,owner_agent,status,created_at,updated_at) VALUES('g1','Go live safely','','short',NULL,'trading','active',1,1)").run();
  for (const f of files.filter((x) => x >= '041')) { db.exec('BEGIN'); db.exec(fs.readFileSync(path.join(dir, f), 'utf8')); db.exec('COMMIT'); }
  assert.equal((db.prepare("SELECT COUNT(*) c FROM agents WHERE id IN ('trading','trading-risk','investing','investing-data','health')").get() as any).c, 0); assert.equal((db.prepare("SELECT owner_agent o FROM goals WHERE id='g1'").get() as any).o, 'crypto-trading');
  assert.equal((db.prepare("SELECT COUNT(*) c FROM layouts WHERE key='universe'").get() as any).c, 0);
  seedStructure(db as any); assert.equal((db.prepare("SELECT COUNT(*) c FROM agents WHERE role='manager'").get() as any).c, 10); assert.ok(db.prepare("SELECT 1 FROM agents WHERE id='crypto-trading'").get());
});
