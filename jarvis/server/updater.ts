import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { type DB, getMeta, setMeta } from './db.ts';
import { audit } from './audit.ts';

/**
 * Update Jarvis from the dashboard, with no Terminal. It only ever does what a careful person would do by hand, with fixed commands and no user-supplied arguments:
 *   fetch the branch Jarvis is already on (from "origin"), show what is new, and, when Luke confirms with his passkey or passphrase, fast-forward to it
 *   (never a merge, never a forced overwrite), reinstall packages only if the package files changed, rebuild the dashboard, and restart.
 * It refuses if any Jarvis file has local edits or the local copy has commits the remote does not. If install or build fails the update is rolled back to the previous commit.
 * "Undo last update" returns to the previous commit the same way. Restart: under the macOS auto-start (JARVIS_SUPERVISED=1) the process exits and launchd starts it again;
 * otherwise it starts a fresh copy in the background first.
 */
export const ROOT = path.resolve(import.meta.dirname, '..');
const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
type Ran = { ok: boolean; out: string };
export const _exec = { run: (cmd: string, args: string[], cwd: string, ms: number): Promise<Ran> => new Promise((resolve) => { execFile(cmd === 'npm' ? path.join(path.dirname(process.execPath), 'npm') : cmd, args, { cwd, timeout: ms, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH ?? '/usr/bin:/bin'}:/usr/local/bin:/opt/homebrew/bin`, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true' } }, (e, stdout, stderr) => resolve({ ok: !e, out: `${stdout}${stderr}`.trim() })); }) };
const git = (root: string, args: string[], ms = 30_000) => _exec.run('git', args, root, ms);

export type UpdateState = { ok: boolean; error?: string; branch: string; current: string; latest: string; behind: number; ahead: number; dirty: boolean; commits: { hash: string; subject: string }[]; checkedAt: number; supervised: boolean; canUndo: boolean; last: { at: number; from: string; to: string } | null };
const base = (): UpdateState => ({ ok: false, branch: '', current: '', latest: '', behind: 0, ahead: 0, dirty: false, commits: [], checkedAt: Date.now(), supervised: process.env.JARVIS_SUPERVISED === '1', canUndo: false, last: null });
const fail = (db: DB | null, s: UpdateState, error: string): UpdateState => { s.error = error; if (db) setMeta(db, 'update:state', JSON.stringify(s)); return s; };

/** Looks at the remote (a fetch only changes git's own bookkeeping, never your files). */
export async function check(db: DB, root = ROOT): Promise<UpdateState> {
  const s = base(); const b = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!b.ok || !SAFE_BRANCH.test(b.out)) return fail(db, s, b.ok ? 'Jarvis is not on a named branch, so I cannot update it from here.' : 'This copy of Jarvis is not a git checkout, so it cannot update itself.');
  s.branch = b.out; const f = await git(root, ['fetch', '--quiet', 'origin', s.branch], 90_000);
  if (!f.ok) return fail(db, s, 'I could not reach GitHub to look for updates. Check your internet connection and try again.');
  const [cur, lat, behind, ahead, dirty, log] = await Promise.all([git(root, ['rev-parse', '--short', 'HEAD']), git(root, ['rev-parse', '--short', `origin/${s.branch}`]), git(root, ['rev-list', '--count', `HEAD..origin/${s.branch}`]), git(root, ['rev-list', '--count', `origin/${s.branch}..HEAD`]), git(root, ['status', '--porcelain', '--untracked-files=no']), git(root, ['log', '--format=%h\t%s', '-n', '30', `HEAD..origin/${s.branch}`])]);
  if (!cur.ok || !lat.ok) return fail(db, s, 'The branch Jarvis is on does not exist on GitHub, so there is nothing to update from.');
  s.current = cur.out; s.latest = lat.out; s.behind = Number(behind.out) || 0; s.ahead = Number(ahead.out) || 0; s.dirty = dirty.out.length > 0;
  s.commits = log.out ? log.out.split('\n').map((l) => { const [hash, ...r] = l.split('\t'); return { hash, subject: r.join('\t').slice(0, 160) }; }) : [];
  s.ok = true; s.canUndo = !!getMeta(db, 'update:prev'); try { s.last = JSON.parse(getMeta(db, 'update:last') || 'null'); } catch { s.last = null; }
  setMeta(db, 'update:state', JSON.stringify(s)); return s;
}
export function cached(db: DB): UpdateState { try { const v = JSON.parse(getMeta(db, 'update:state') || 'null'); if (v) { v.supervised = process.env.JARVIS_SUPERVISED === '1'; v.canUndo = !!getMeta(db, 'update:prev'); return v; } } catch { /* none */ } return base(); }

type Opts = { root?: string; install?: boolean; build?: boolean };
const rebuild = async (root: string, changed: string[], o: Opts): Promise<string | null> => {
  const pkg = changed.some((f) => /(^|\/)package(-lock)?\.json$/.test(f)), web = pkg || changed.some((f) => /(^|\/)web\//.test(f));
  if (pkg && o.install !== false) { const r = await _exec.run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], root, 600_000); if (!r.ok) return `Installing the packages failed: ${r.out.slice(-300)}`; }
  if (web && o.build !== false) { const r = await _exec.run('npm', ['run', 'build'], root, 600_000); if (!r.ok) return `Building the dashboard failed: ${r.out.slice(-300)}`; }
  return null;
};

export async function apply(db: DB, o: Opts = {}): Promise<{ ok: boolean; message: string; from?: string; to?: string }> {
  const root = o.root ?? ROOT, s = await check(db, root); if (!s.ok) return { ok: false, message: s.error ?? 'I could not check for updates.' };
  if (s.behind === 0) return { ok: true, message: 'Jarvis is already up to date.' };
  if (s.dirty) return { ok: false, message: 'Some Jarvis files have changes on this Mac that are not on GitHub, so I have not touched anything. Tell Claude Code and it will sort it out.' };
  if (s.ahead > 0) return { ok: false, message: 'This copy has changes that GitHub does not, so I cannot update it safely. Tell Claude Code and it will sort it out.' };
  const prev = (await git(root, ['rev-parse', 'HEAD'])).out; const m = await git(root, ['merge', '--ff-only', `origin/${s.branch}`], 60_000);
  if (!m.ok) return { ok: false, message: `The update could not be applied cleanly, and nothing was changed (${m.out.slice(-160)}).` };
  const changed = (await git(root, ['diff', '--name-only', prev, 'HEAD'])).out.split('\n').filter(Boolean); const bad = await rebuild(root, changed, o);
  if (bad) { await git(root, ['reset', '--hard', prev], 60_000); await rebuild(root, changed, o); audit(db, 'luke', 'update.rolled_back', s.latest, { why: bad.slice(0, 120) }); return { ok: false, message: `${bad} I put Jarvis back exactly as it was.` }; }
  setMeta(db, 'update:prev', prev); setMeta(db, 'update:last', JSON.stringify({ at: Date.now(), from: s.current, to: s.latest })); audit(db, 'luke', 'update.applied', s.latest, { from: s.current, commits: s.behind });
  await check(db, root); return { ok: true, message: `Updated from ${s.current} to ${s.latest} (${s.behind} change${s.behind === 1 ? '' : 's'}).`, from: s.current, to: s.latest };
}
export async function undo(db: DB, o: Opts = {}): Promise<{ ok: boolean; message: string }> {
  const root = o.root ?? ROOT, prev = getMeta(db, 'update:prev'); if (!prev || !/^[0-9a-f]{7,40}$/.test(prev)) return { ok: false, message: 'There is no earlier update to go back to.' };
  const dirty = await git(root, ['status', '--porcelain', '--untracked-files=no']); if (dirty.out) return { ok: false, message: 'Some Jarvis files have changes on this Mac, so I have not touched anything.' };
  const cur = (await git(root, ['rev-parse', 'HEAD'])).out; const r = await git(root, ['reset', '--hard', prev], 60_000); if (!r.ok) return { ok: false, message: 'I could not go back, and nothing was changed.' };
  const changed = (await git(root, ['diff', '--name-only', prev, cur])).out.split('\n').filter(Boolean); const bad = await rebuild(root, changed, o);
  if (bad) return { ok: false, message: `${bad} Jarvis is on the earlier version, but the dashboard may need rebuilding: tell Claude Code.` };
  setMeta(db, 'update:prev', ''); audit(db, 'luke', 'update.undone', prev); await check(db, root).catch(() => {}); return { ok: true, message: 'Went back to the version before the last update.' };
}

/** After the reply is sent: restart so the new code runs. */
export function restartSoon(delayMs = 1500) {
  setTimeout(() => {
    if (process.env.JARVIS_SUPERVISED === '1') process.exit(0);   // launchd starts it again within seconds
    try { spawn('/bin/sh', ['-c', 'sleep 2; exec node server/index.ts'], { cwd: ROOT, detached: true, stdio: 'ignore', env: { ...process.env, JARVIS_NO_OPEN: '1' } }).unref(); } catch { /* the page tells Luke to restart by hand */ }
    process.exit(0);
  }, delayMs).unref?.();
}
