import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDb } from './helpers.ts';
import { seedStructure } from '../seed.ts';
import { TRADING, INVESTING, SYSTEMS } from '../roster.ts';
import * as S from '../systems.ts';

const kids = (db: any, parent: string) => db.prepare('SELECT * FROM agents WHERE parent_id=? ORDER BY sort').all(parent) as any[];
const names = (d: any) => (JSON.parse(d.members) as any[]).map((m) => m.name);

test('the business universe: nine systems around Jarvis in Luke\'s priority order, every one PLANNED (nothing is connected), Health is gone', () => {
  const db = makeDb(); const sys = S.list(db).filter((s) => s.id !== 'proj');
  assert.deepEqual(sys.map((s) => s.name), ['Sun Sport Marine', "Luke's Crypto Investing Systems", 'Getting It Pure', 'Relay', 'Clipping', 'Real Estate', 'Boatvana', 'Boot Business', 'Baseline']);
  assert.deepEqual(sys.map((s) => s.tier), [1, 1, 1, 1, 2, 3, 3, 3, 3]);
  for (const s of sys) assert.equal(s.status, 'planned', `${s.id} must not claim to be live`);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM agents WHERE id IN ('health','trading','investing')").get()!.c, 0);
  assert.equal(S.list(db).find((s) => s.id === 'crypto')!.private, true, 'the crypto systems are private');
  assert.equal(S.list(db).find((s) => s.id === 'ssm')!.head, 'Sandra');
});

test('the crypto system has its four moons; the old Trading and Investing rosters live inside them with their groups; shared engines and review decisions are kept', () => {
  const db = makeDb(); const moons = kids(db, 'crypto');
  assert.deepEqual(moons.map((m) => m.name), ['DCA', 'Asset Rotation', 'Buy & Hold', 'Trading']);
  const trading = moons.find((m) => m.id === 'crypto-trading'), rotation = moons.find((m) => m.id === 'crypto-rotation'), hold = moons.find((m) => m.id === 'crypto-hold');
  assert.equal(names(trading).length, 17); assert.ok(names(trading).includes('Risk Manager') && names(trading).includes('Reconciler') && names(trading).includes('Go-Live Gatekeeper'));
  assert.deepEqual([...new Set((JSON.parse(trading.members) as any[]).map((m) => m.group))], ['Inputs', 'Risk', 'Execution', 'Records', 'Learning', 'Oversight']);
  assert.ok(names(rotation).includes('Indicator Researcher') && names(rotation).includes('Overfitting Critic') && !names(rotation).includes('Buy & Hold Steward'));
  assert.deepEqual(names(hold), ['Buy & Hold Steward', 'Tax Lot Tracker']);
  const all = [...TRADING.depts, ...INVESTING.depts].flatMap((d) => d.members);
  assert.equal(all.find((m) => m.name === 'Reporter')!.claimed, 'jarvis'); assert.equal(all.find((m) => m.name === 'Ask the System')!.claimed, 'jarvis');
  assert.equal(all.find((m) => m.name === 'Go-Live Gatekeeper')!.claimed, 'not_built');
  assert.equal(SYSTEMS.flatMap((s) => s.moons).flatMap((m) => m.members).length, all.length, 'every member of the old rosters is in exactly one moon');
});

test('moons for the other businesses match what Luke listed', () => {
  const db = makeDb(); const m = (id: string) => kids(db, id).map((x) => x.name);
  assert.deepEqual(m('ssm'), ['Sales', 'Service', 'Parts', 'Marketing', 'Expansion', 'Growth', 'The Hub (AI command)']);
  assert.deepEqual(m('gip'), ['Social posting', 'Video editing', 'Comments & DMs', 'Website', 'Distribution', 'Products']);
  assert.deepEqual(m('relay'), ['Product build', 'Demo & sales', 'Competitor watch', 'Sun Sport Marine pilot']);
  assert.ok(m('realestate').includes('Multifamily') && m('boatvana').includes('Inventory & listings') && m('boot').includes('Partners (Cass and Reid)'));
});

test('connections: every new system has a planned head-agent connection; the old two are kept; honest about keys and trades', () => {
  const db = makeDb(); const rows = db.prepare("SELECT id,status,note FROM connections WHERE id LIKE 'sys-%' OR id IN ('trading-system','investing-system')").all() as any[];
  assert.ok(rows.length >= 10); assert.ok(rows.every((x) => x.status === 'planned'));
  assert.match(rows.find((x) => x.id === 'trading-system')!.note, /never holds exchange keys[\s\S]*never places trades/); assert.match(rows.find((x) => x.id === 'sys-crypto')!.note, /Private/);
});

test('re-seeding refreshes planned text but never overwrites a system that has been connected, or Luke\'s own focus, pause and additions', () => {
  const db = makeDb(); db.prepare("UPDATE agents SET description='stale text' WHERE id='crypto-trading'").run(); seedStructure(db);
  assert.notEqual((db.prepare("SELECT description FROM agents WHERE id='crypto-trading'").get() as any).description, 'stale text');
  S.update(db, 'relay', { focus: 'finish the demo', paused: true }); const mine = S.addSystem(db, { name: 'Dock Rentals' }); S.addMoon(db, mine, { name: 'Pricing' });
  db.prepare("UPDATE agents SET status_kind='connected', description='LIVE heartbeat ok' WHERE id='gip'").run(); seedStructure(db);
  const g = db.prepare("SELECT status_kind,description FROM agents WHERE id='gip'").get() as any; assert.deepEqual([g.status_kind, g.description], ['connected', 'LIVE heartbeat ok']);
  const r = S.get(db, 'relay')!; assert.deepEqual([r.focus, r.paused], ['finish the demo', true]); assert.ok(S.get(db, mine)!.moons.length === 1);
});
