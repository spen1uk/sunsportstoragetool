import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeDb } from './helpers.ts';
import * as U from '../updater.ts';
import * as S from '../systems.ts';
import { seedStructure } from '../seed.ts';

const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }).trim();
/** A fake GitHub (bare repo), Luke's Mac (a clone) and a second clone where "Claude Code" pushes new work. */
function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-')), origin = path.join(dir, 'origin.git'), mac = path.join(dir, 'mac'), dev = path.join(dir, 'dev');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]); execFileSync('git', ['clone', '-q', origin, mac]); fs.mkdirSync(path.join(mac, 'jarvis')); fs.writeFileSync(path.join(mac, 'jarvis', 'a.txt'), 'one'); sh(mac, 'add', '-A'); sh(mac, 'commit', '-qm', 'first'); sh(mac, 'push', '-q', 'origin', 'main');
  execFileSync('git', ['clone', '-q', origin, dev]); return { mac, dev, push: (file: string, text: string, msg: string) => { fs.mkdirSync(path.dirname(path.join(dev, file)), { recursive: true }); fs.writeFileSync(path.join(dev, file), text); sh(dev, 'add', '-A'); sh(dev, 'commit', '-qm', msg); sh(dev, 'push', '-q', 'origin', 'main'); } };
}
const fake = (calls: string[], failNpm = false) => { const real = U._exec.run; U._exec.run = async (cmd, args, cwd, ms) => { if (cmd === 'npm') { calls.push(`npm ${args.join(' ')}`); return failNpm ? { ok: false, out: 'boom: vite exploded' } : { ok: true, out: '' }; } return real(cmd, args, cwd, ms); }; return () => { U._exec.run = real; }; };

test('updates from the dashboard: sees what is new, applies it as a plain fast-forward, rebuilds only what changed, and can go back', async () => {
  const w = world(), db = makeDb(), calls: string[] = [], restore = fake(calls);
  try {
    let st = await U.check(db, w.mac); assert.deepEqual([st.ok, st.behind, st.ahead, st.dirty, st.branch], [true, 0, 0, false, 'main']); assert.equal((await U.apply(db, { root: w.mac })).message, 'Jarvis is already up to date.');
    w.push('jarvis/a.txt', 'two', 'Change a'); w.push('jarvis/web/src/x.tsx', 'x', 'New screen');
    st = await U.check(db, w.mac); assert.deepEqual([st.behind, st.commits.map((c) => c.subject)], [2, ['New screen', 'Change a']]); assert.equal(U.cached(db).behind, 2);
    const r = await U.apply(db, { root: w.mac }); assert.equal(r.ok, true); assert.match(r.message, /Updated from [0-9a-f]+ to [0-9a-f]+ \(2 changes\)/); assert.equal(fs.readFileSync(path.join(w.mac, 'jarvis/a.txt'), 'utf8'), 'two');
    assert.deepEqual(calls, ['npm run build'], 'only the dashboard changed: no reinstall, one rebuild'); assert.equal(U.cached(db).canUndo, true); assert.ok(db.prepare("SELECT 1 FROM audit WHERE action='update.applied'").get());
    w.push('jarvis/package-lock.json', '{}', 'New package'); calls.length = 0; await U.apply(db, { root: w.mac }); assert.deepEqual(calls, ['npm ci --ignore-scripts --no-audit --no-fund', 'npm run build']);
    const u = await U.undo(db, { root: w.mac }); assert.equal(u.ok, true); assert.equal(fs.existsSync(path.join(w.mac, 'jarvis/package-lock.json')), false, 'went back one update'); assert.equal((await U.undo(db, { root: w.mac })).ok, false, 'nothing further to undo');
  } finally { restore(); }
});

test('safe by construction: refuses over local edits or local-only commits, rolls back if the build fails, and never uses a forced overwrite', async () => {
  const w = world(), db = makeDb(), calls: string[] = [], restore = fake(calls);
  try {
    w.push('jarvis/a.txt', 'two', 'Change a'); fs.writeFileSync(path.join(w.mac, 'jarvis/a.txt'), 'my own edit');
    let r = await U.apply(db, { root: w.mac }); assert.equal(r.ok, false); assert.match(r.message, /changes on this Mac/); assert.equal(fs.readFileSync(path.join(w.mac, 'jarvis/a.txt'), 'utf8'), 'my own edit', 'nothing was touched');
    sh(w.mac, 'checkout', '--', '.'); fs.writeFileSync(path.join(w.mac, 'jarvis/local.txt'), 'x'); sh(w.mac, 'add', '-A'); sh(w.mac, 'commit', '-qm', 'local only'); r = await U.apply(db, { root: w.mac }); assert.equal(r.ok, false); assert.match(r.message, /GitHub does not/);
    sh(w.mac, 'reset', '--hard', 'HEAD~1', '-q'); const head = sh(w.mac, 'rev-parse', 'HEAD'); restore(); const restore2 = fake(calls, true); try {
    w.push('jarvis/web/src/y.tsx', 'y', 'Breaks the build'); r = await U.apply(db, { root: w.mac }); assert.equal(r.ok, false); assert.match(r.message, /Building the dashboard failed[\s\S]*put Jarvis back exactly as it was/); assert.equal(sh(w.mac, 'rev-parse', 'HEAD'), head, 'rolled back');
    assert.ok(db.prepare("SELECT 1 FROM audit WHERE action='update.rolled_back'").get()); } finally { restore2(); }
  } finally { restore(); }
  const src = fs.readFileSync(new URL('../updater.ts', import.meta.url), 'utf8'); assert.doesNotMatch(src, /--force|push |checkout -f|clean -/); assert.match(src, /--ff-only/);
  assert.equal((await U.check(makeDb(), os.tmpdir())).ok, false, 'a folder that is not a git checkout says so instead of crashing');
});

test('over HTTP the update routes exist and applying needs a fresh passkey or passphrase', () => {
  const http = fs.readFileSync(new URL('../http.ts', import.meta.url), 'utf8'); assert.match(http, /'\/api\/update\/apply'[\s\S]{0,200}step-up confirmation required/); assert.match(http, /'\/api\/update\/undo'[\s\S]{0,200}step-up confirmation required/);
});

test('parts of a business: paste a list, edit one, remove one; removed built-in parts stay removed after a restart; bullets, numbers and dashes are understood', () => {
  const db = makeDb(); const before = S.get(db, 'ssm')!.moons.length;
  const r = S.addMoons(db, 'ssm', '- Inventory: boats on the lot and trade-ins\n2) Storage - heated, cold and outdoor units\nWebsite\nSales: duplicate of an existing part\n\n• Reviews & reputation: new reviews and replies');
  assert.deepEqual(r.added, ['Inventory', 'Storage', 'Website', 'Reviews & reputation']); assert.deepEqual(r.skipped, ['Sales']); assert.equal(S.get(db, 'ssm')!.moons.length, before + 4);
  assert.equal(S.get(db, 'ssm')!.moons.find((m) => m.name === 'Storage')!.blurb, 'heated, cold and outdoor units');
  const inv = S.get(db, 'ssm')!.moons.find((m) => m.name === 'Inventory')!; S.editMoon(db, 'ssm', inv.id, { name: 'Boat inventory', blurb: 'new and used boats' }); assert.equal(S.get(db, 'ssm')!.moons.find((m) => m.id === inv.id)!.name, 'Boat inventory');
  assert.equal(S.removeMoon(db, 'ssm', 'ssm-parts'), true); seedStructure(db); assert.ok(!S.get(db, 'ssm')!.moons.some((m) => m.id === 'ssm-parts'), 'a removed built-in part is not put back'); assert.ok(S.get(db, 'ssm')!.moons.some((m) => m.id === 'ssm-sales'));
  assert.equal(S.removeMoon(db, 'ssm', inv.id), true); assert.equal(S.removeMoon(db, 'ssm', 'nope'), false); assert.equal(S.removeMoon(db, 'relay', 'ssm-sales'), false, 'only from the business it belongs to');
  const big = Array.from({ length: 30 }, (_, i) => `Part ${i}`).join('\n'); const r2 = S.addMoons(db, 'relay', big); assert.equal(r2.full, true); assert.equal(S.get(db, 'relay')!.moons.length, 14);
  assert.throws(() => S.addMoons(db, 'nope', 'x y'), /No such system/); assert.deepEqual(S.addMoons(db, 'gip', 'password: hunter2 api key sk-ant-abcdefghijklmnopqrstuvwxyz0123456789').added, []);
});
