// Finds where Jarvis stops while starting: `npm run trace:start`. It loads every part of Jarvis one at a time and prints each name BEFORE it loads it,
// then runs the start-up steps one at a time. The last line printed is where it is stuck. It never starts the web server and writes nothing to your data.
import fs from 'node:fs';
import path from 'node:path';
const here = path.resolve(import.meta.dirname, '..', 'server');
const t0 = Date.now(), say = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
say(`node ${process.version} on ${process.platform}`);
const src = fs.readFileSync(path.join(here, 'index.ts'), 'utf8');
const mods = [...src.matchAll(/^import .*? from '(\.\/[^']+)';/gm)].map((m) => m[1]);
const seen = new Set<string>();
const bring = async (m: string) => { if (seen.has(m)) return; seen.add(m); say(`loading ${m} ...`); const t = Date.now(); await import(path.join(here, m.replace(/^\.\//, ''))); say(`  ok (${Date.now() - t} ms)`); };
for (const m of ['./config.ts', './db.ts', './llm/secrets.ts', './llm/gateway.ts', './http.ts', './converse.ts', ...mods]) await bring(m);
say('all parts loaded. Now the start-up steps:');
const { openDb } = await import(path.join(here, 'db.ts')); const { dbPath } = await import(path.join(here, 'config.ts'));
say(`opening the database at ${dbPath()} ...`); const t1 = Date.now(); const db = openDb(dbPath()); say(`  ok (${Date.now() - t1} ms)`);
const steps: [string, string, string][] = [['./evals/run.ts', 'sweepStale', 'evals'], ['./foundry.ts', 'sweepStale', 'foundry'], ['./browser.ts', 'sweepStale', 'browser'], ['./founder.ts', 'sweepStale', 'founder'], ['./seed.ts', 'seedStructure', 'seed'], ['./categorize.ts', 'backfill', 'categories']];
for (const [m, fn, label] of steps) { say(`step: ${label} ...`); const mod = await import(path.join(here, m.replace(/^\.\//, ''))); (mod as any)[fn](db, ...(fn === 'sweepStale' && (label === 'evals' || label === 'foundry') ? [Date.now() + 601_000] : [])); say('  ok'); }
say('step: git version ...'); const { execFileSync } = await import('node:child_process'); try { execFileSync('git', ['log', '-1', '--format=%h'], { cwd: path.resolve(here, '..'), encoding: 'utf8', timeout: 5000 }); say('  ok'); } catch (e) { say(`  git failed or timed out: ${(e as Error).message.slice(0, 100)}`); }
say('Everything before the web server starts works. If `npm start` still shows nothing, tell Claude: the problem is in starting the server itself.'); process.exit(0);
