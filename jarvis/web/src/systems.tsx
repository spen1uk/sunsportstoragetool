import { useEffect, useState, type ReactNode } from 'react';
import { api, ago, usd, useLive, type AppState } from './api.ts';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
function useAction() {
  const [err, setErr] = useState('');
  const run = async (f: () => Promise<unknown>) => { try { setErr(''); await f(); } catch (e) { setErr(errMsg(e)); } };
  return { err, run };
}
const Err = ({ m }: { m: string }) => (m ? <p className="err" role="alert">{m}</p> : null);
const STATUS: Record<string, string> = { live: 'Live', connected: 'Connected', planned: 'Not connected yet', stale: 'Stale', demo: 'Demo', disconnected: 'Disconnected' };
const TIER: Record<number, string> = { 1: 'Running now', 2: 'Being built', 3: 'Not started' };
const dollars = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ---------------- the grouped side menu ----------------
type Item = { hash: string; label: string; planned?: string };
export type Group = { id: string; label: string; items: Item[] };
export const GROUPS: Group[] = [
  { id: 'command', label: 'Command', items: [{ hash: '#/command', label: 'Command Center' }, { hash: '#/search', label: 'Search' }, { hash: '#/briefings', label: 'Briefings' }, { hash: '#/overnight', label: 'Overnight Plan' }] },
  { id: 'business', label: 'Businesses', items: [] },   // filled from the systems list
  { id: 'personal', label: 'Personal', items: [{ hash: '#/life', label: 'My Life' }, { hash: '#/calendar', label: 'Calendar' }, { hash: '#/notes', label: 'Notes' }, { hash: '#/tasks', label: 'Tasks & Projects' }, { hash: '#/goals', label: 'Goals' }, { hash: '#/learn', label: 'Learn' }, { hash: '#/memory', label: 'Memory & Documents' }, { hash: '#/knowledge', label: 'Knowledge' }] },
  { id: 'work', label: 'Agents & Work', items: [{ hash: '#/agents', label: 'Agents' }, { hash: '#/foundry', label: 'Agent Foundry' }, { hash: '#/browser', label: 'Jarvis Browser' }, { hash: '#/research', label: 'Prometheus' }, { hash: '#/missions', label: 'Missions' }, { hash: '#/review', label: 'Ready for Review' }, { hash: '#/approvals', label: 'Approvals' }, { hash: '#/workspace', label: 'Modular Workspace' }] },
  { id: 'system', label: 'System', items: [{ hash: '#/connections', label: 'Connections' }, { hash: '#/integrations', label: 'Integrations' }, { hash: '#/skills', label: 'Skills' }, { hash: '#/models', label: 'Models' }, { hash: '#/permissions', label: 'Permissions' }, { hash: '#/improve', label: 'Improvements' }, { hash: '#/activity', label: 'Activity' }, { hash: '#/settings', label: 'Settings' }] },
];
export const NAV_FLAT: Item[] = GROUPS.flatMap((g) => g.items).concat([{ hash: '#/systems', label: 'All systems' }, { hash: '#/universe', label: 'Agent Universe' }]);

const load = (): Record<string, boolean> => { try { return JSON.parse(localStorage.getItem('jv.nav') || '{}'); } catch { return {}; } };
const save = (v: Record<string, boolean>) => { try { localStorage.setItem('jv.nav', JSON.stringify(v)); } catch { /* private window */ } };

export function SideNav({ hash, st, isUniverse }: { hash: string; st: AppState | null | undefined; isUniverse: boolean }) {
  const { data } = useLive<{ items: any[] }>(() => api('/api/systems'), ['system']);
  const systems = (data?.items ?? []).filter((s) => s.id !== 'proj');
  const biz = hash.match(/^#\/biz\/([\w-]+)/)?.[1] ?? null;
  const moonOf = (hash.match(/^#\/dept\/([\w-]+)/)?.[1] && systems.find((s) => s.moons.some((m: any) => hash.endsWith(m.id)))?.id) || null;
  const curSys = biz ?? moonOf ?? (hash.match(/^#\/system\/([\w-]+)/)?.[1] ?? null);
  const inGroup = (g: Group) => g.id === 'business' ? (!!curSys || hash === '#/systems' || hash === '#/universe' || hash === '#/universe-full') : g.items.some((i) => i.hash === hash || (i.hash === '#/research' && hash.startsWith('#/research')));
  const [open, setOpen] = useState<Record<string, boolean>>(() => ({ command: true, business: true, ...load() }));
  const [moons, setMoons] = useState<Record<string, boolean>>({});
  useEffect(() => { const g = GROUPS.find(inGroup); if (g && !open[g.id]) { const n = { ...open, [g.id]: true }; setOpen(n); save(n); } if (curSys && !moons[curSys]) setMoons({ ...moons, [curSys]: true }); }, [hash]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (id: string, v: boolean) => { const n = { ...open, [id]: v }; setOpen(n); save(n); };
  const link = (i: Item, extra?: ReactNode) => <a key={i.hash} href={i.hash} aria-current={i.hash === hash || (i.hash === '#/research' && hash.startsWith('#/research')) || (i.hash === '#/universe' && isUniverse && !curSys && hash !== '#/command') ? 'page' : undefined}>{i.label}{extra}</a>;
  const badge = (hashKey: string) => (hashKey === '#/approvals' && (st?.counts.approvals ?? 0) > 0 ? <small className="count">{st!.counts.approvals}</small> : null);
  return (
    <nav className="sidenav" aria-label="Main">
      {GROUPS.map((g) => (
        <details key={g.id} className="navgroup" open={!!open[g.id]} onToggle={(e) => { const v = (e.currentTarget as HTMLDetailsElement).open; if (v !== !!open[g.id]) toggle(g.id, v); }}>
          <summary>{g.label}</summary>
          {g.id !== 'business' && g.items.map((i) => link(i, badge(i.hash)))}
          {g.id === 'business' && <>
            <a href="#/systems" aria-current={hash === '#/systems' ? 'page' : undefined}>All systems</a>
            <a href="#/universe" aria-current={isUniverse && !curSys && hash !== '#/command' ? 'page' : undefined}>Agent Universe (3D)</a>
            {systems.map((s) => (
              <div key={s.id} className="navsys">
                <div className="navrow">
                  <a href={`#/biz/${s.id}`} aria-current={biz === s.id ? 'page' : undefined} title={`${s.name}: ${STATUS[s.status] ?? s.status}`}><i className={`dot t${s.tier} ${s.status}`} />{s.name}{s.paused ? <small className="count">paused</small> : s.focus ? <small className="count" title={`This week: ${s.focus}`}>focus</small> : null}</a>
                  {s.moons.length > 0 && <button className="caret" aria-expanded={!!moons[s.id]} aria-label={`${moons[s.id] ? 'Hide' : 'Show'} the parts of ${s.name}`} onClick={() => setMoons({ ...moons, [s.id]: !moons[s.id] })}>{moons[s.id] ? '▾' : '▸'}</button>}
                </div>
                {moons[s.id] && <div className="navmoons">{s.moons.map((m: any) => <a key={m.id} href={`#/dept/${m.id}`} aria-current={hash === `#/dept/${m.id}` ? 'page' : undefined}>{m.name}</a>)}</div>}
              </div>))}
          </>}
        </details>
      ))}
    </nav>
  );
}

// ---------------- all systems ----------------
function AddSystem({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState(''), [desc, setDesc] = useState(''), a = useAction();
  return (
    <details className="glass pad section"><summary><b>Add a business or project</b></summary>
      <Err m={a.err} />
      <div className="row wrap"><input className="grow" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" maxLength={60} aria-label="Name" /><input className="grow" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What is it? (optional)" maxLength={300} aria-label="What is it" />
        <button className="primary" disabled={name.trim().length < 2} onClick={() => a.run(async () => { await api('/api/systems', 'POST', { name, description: desc }); setName(''); setDesc(''); onDone(); })}>Add</button></div>
      <p className="muted small">It starts as "not started". Add its parts (moons) on its own page. You can also just tell Jarvis: "add a business called Dock Rentals".</p>
    </details>
  );
}
function Card({ s }: { s: any }) {
  return (
    <a className="syscard glass" href={`#/biz/${s.id}`}>
      <div className="row wrap"><b className="grow">{s.priority ? <span className="rank">#{s.priority}</span> : null} {s.name}</b><span className={`badge ${s.status}`}>{STATUS[s.status] ?? s.status}</span></div>
      <div className="muted small">{s.head ? `Head agent: ${s.head}` : 'No head agent yet'}{s.private ? ' · Private' : ''}{s.paused ? ' · PAUSED' : ''}</div>
      {s.focus ? <div className="small"><b>This week:</b> {s.focus}</div> : <div className="muted small">Not this week's focus</div>}
      <div className="muted small">{s.moons.length} parts: {s.moons.map((m: any) => m.name).join(', ')}</div>
    </a>
  );
}
export function SystemsPage() {
  const { data, reload } = useLive<{ items: any[]; maxFocus: number }>(() => api('/api/systems'), ['system']);
  if (!data) return <section className="page"><h1>Businesses</h1><p className="muted">Loading…</p></section>;
  const items = data.items.filter((s) => s.id !== 'proj'), focusN = items.filter((s) => s.focus).length;
  return (
    <section className="page"><h1>Businesses</h1>
      <p className="muted small">Every business Jarvis watches over, in your priority order. Each has a head AI agent (Sandra runs Sun Sport Marine) and parts (moons). Nothing shows as connected until a real connection exists. This week's focus: <b>{focusN} of {data.maxFocus}</b>.{' '}<a href="#/universe">See them as a solar system</a>.</p>
      {[1, 2, 3].map((t) => { const group = items.filter((s) => s.tier === t); if (!group.length) return null; return (
        <details key={t} className="tiergroup" open><summary><h2>{TIER[t]} <small className="muted">({group.length})</small></h2></summary><div className="syscards">{group.map((s) => <Card key={s.id} s={s} />)}</div></details>); })}
      <AddSystem onDone={reload} />
    </section>
  );
}

// ---------------- one system ----------------
const SUGGESTED: Record<string, string> = { ssm: ['Sales & leads: open leads, quotes, deals closed', 'Inventory: boats on the lot, new and used, trade-ins and pricing', 'Service: work orders, scheduling, wait times', 'Parts: stock, orders, margins', 'Storage: heated, cold and outdoor units, occupancy, renewals, waitlist', 'Seasonal jobs: winterizing, shrink wrap, spring launch', 'Marketing: ads, social posts, email', 'Website: traffic, leads from the site, listings, uptime', 'Reviews & reputation: new reviews and replies', 'Customer messaging: texts and follow-ups (Relay)', 'Finance & cash: revenue, margins, money owed', 'Team: schedule, hiring, training', 'Vendors & brands: manufacturers, warranties, floor-plan lenders', 'Expansion: new locations'].join('\n') };
export function SystemPage({ id }: { id: string }) {
  const { data: s, reload } = useLive<any>(() => api(`/api/systems/${id}`), ['system', 'goals']);
  const a = useAction(); const [focus, setFocus] = useState<string | null>(null), [head, setHead] = useState<string | null>(null), [note, setNote] = useState(''), [kind, setKind] = useState<'note' | 'decision'>('note');
  const [bulk, setBulk] = useState(''), [bulkMsg, setBulkMsg] = useState(''), [editing, setEditing] = useState<{ id: string; name: string; blurb: string } | null>(null);
  const [mn, setMn] = useState(''), [mb, setMb] = useState(''), [money, setMoney] = useState({ kind: 'income', dollars: '', label: '' }), [brief, setBrief] = useState(''), [copied, setCopied] = useState(false);
  if (!s) return <section className="page"><h1>Business</h1><p className="muted">Loading…</p></section>;
  const patch = (b: object) => a.run(async () => { await api(`/api/systems/${id}`, 'PATCH', b); await reload(); });
  const members = (m: any) => (m.members ?? []) as { name: string; does: string; claimed: string; note?: string; group?: string }[];
  const byGroup = (list: ReturnType<typeof members>) => { const g = new Map<string, typeof list>(); for (const x of list) { const k = x.group ?? ''; g.set(k, [...(g.get(k) ?? []), x]); } return [...g.entries()]; };
  return (
    <section className="page">
      <p className="small"><a href="#/systems">← All businesses</a></p>
      <h1>{s.priority ? <span className="rank">#{s.priority}</span> : null} {s.name} <span className={`badge ${s.status}`}>{STATUS[s.status] ?? s.status}</span>{s.private && <span className="badge planned" title="Only you and the AI see this system">Private</span>}{s.paused && <span className="badge stale">PAUSED</span>}</h1>
      <Err m={a.err} />
      <p>{s.description}</p>
      <div className="grid2">
        <div className="glass pad"><h2>This week's focus</h2>
          <div className="row wrap"><input className="grow" value={focus ?? s.focus} onChange={(e) => setFocus(e.target.value)} placeholder="What matters most here this week? (empty = not a focus)" maxLength={200} aria-label="Focus" />
            <button className="primary" disabled={focus === null || focus === s.focus} onClick={() => patch({ focus: focus ?? '' }).then(() => setFocus(null))}>Save</button></div>
          <p className="muted small">Only three businesses can be the focus at once, so the rest stay parked.</p>
          <h2>Head agent</h2>
          <div className="row wrap"><input className="grow" value={head ?? s.head} onChange={(e) => setHead(e.target.value)} maxLength={80} aria-label="Head agent" /><button disabled={head === null || head === s.head} onClick={() => patch({ head: head ?? '' }).then(() => setHead(null))}>Save</button></div>
          <div className="row wrap"><button onClick={() => a.run(async () => { const r = await api<{ text: string }>(`/api/systems/${id}/brief`); setBrief(r.text); setCopied(false); })}>Show starter brief</button>
            {brief && <button className="primary" onClick={() => { void navigator.clipboard?.writeText(brief).then(() => setCopied(true)).catch(() => {}); }}>{copied ? 'Copied' : 'Copy it'}</button>}</div>
          <p className="muted small">The starter brief is what you paste into the head agent's own Claude Code project, the way Sandra was set up. It contains no keys.</p>
          {brief && <pre className="payload small" style={{ whiteSpace: 'pre-wrap', maxHeight: 260, overflow: 'auto' }}>{brief}</pre>}
        </div>
        <div className="glass pad"><h2>Stop &amp; connection</h2>
          <label className="check"><input type="checkbox" checked={s.paused} onChange={(e) => void patch({ paused: e.target.checked })} /> Stop new work for this business</label>
          <p className="muted small">Jarvis and the head agent start nothing new while this is on. Your global Pause button still stops everything.</p>
          <p className="small">Status: <b>{STATUS[s.status] ?? s.status}</b>. {s.status === 'planned' ? 'Shown as connected only after a real connection works.' : ''} <a href="#/connections">Connections</a></p>
          {s.dependsOn.length > 0 && <p className="small">Depends on: {s.dependsOn.map((d: string) => <a key={d} href={`#/biz/${d}`}>{d} </a>)}</p>}
          <h2>Money (you enter it)</h2>
          <p className="small">This month: in <b>{dollars(s.ledger.monthIncomeCents)}</b> · out <b>{dollars(s.ledger.monthExpenseCents)}</b> · net <b>{dollars(s.ledger.monthIncomeCents - s.ledger.monthExpenseCents)}</b></p>
          <div className="row wrap"><select aria-label="Kind" value={money.kind} onChange={(e) => setMoney({ ...money, kind: e.target.value })} style={{ width: 'auto' }}><option value="income">Money in</option><option value="expense">Money out</option></select>
            <input value={money.dollars} onChange={(e) => setMoney({ ...money, dollars: e.target.value })} placeholder="$" inputMode="decimal" style={{ width: 90 }} aria-label="Dollars" /><input className="grow" value={money.label} onChange={(e) => setMoney({ ...money, label: e.target.value })} placeholder="What for" maxLength={100} aria-label="What for" />
            <button disabled={!(Number(money.dollars) > 0) || money.label.trim().length < 2} onClick={() => a.run(async () => { await api(`/api/systems/${id}/money`, 'POST', { kind: money.kind, dollars: Number(money.dollars), label: money.label }); setMoney({ ...money, dollars: '', label: '' }); await reload(); })}>Add</button></div>
          {s.money.length > 0 && <ul className="plain small">{s.money.slice(0, 5).map((m: any) => <li key={m.id}>{m.kind === 'income' ? '+' : '−'}{dollars(m.cents)} {m.label} <span className="muted">{ago(new Date(m.at).toISOString())}</span></li>)}</ul>}
        </div>
      </div>
      <div className="glass pad section"><h2>Parts ({s.moons.length})</h2>
        {s.moons.map((m: any) => (
          <details key={m.id} className="moon"><summary><b>{m.name}</b> <span className={`badge sm ${m.status}`}>{STATUS[m.status] ?? m.status}</span> <a className="small" href={`#/dept/${m.id}`}>see in the universe</a></summary>
            {editing && editing.id === m.id ? ((ed) => (
              <div className="row wrap"><input value={ed.name} onChange={(e) => setEditing({ ...ed, name: e.target.value })} maxLength={60} aria-label="Part name" /><input className="grow" value={ed.blurb} onChange={(e) => setEditing({ ...ed, blurb: e.target.value })} maxLength={500} aria-label="What Jarvis watches here" />
                <button className="primary" disabled={ed.name.trim().length < 2} onClick={() => a.run(async () => { await api(`/api/systems/${id}/moons/${m.id}`, 'PATCH', { name: ed.name, blurb: ed.blurb }); setEditing(null); await reload(); })}>Save</button><button onClick={() => setEditing(null)}>Cancel</button></div>
            ))(editing) : (<>
              <p className="small">{m.blurb || <span className="muted">No description yet.</span>}</p>
              <div className="row wrap"><button onClick={() => setEditing({ id: m.id, name: m.name, blurb: m.blurb })}>Edit</button><button className="danger" onClick={() => { if (confirm(`Remove "${m.name}" from ${s.name}?`)) void a.run(async () => { await api(`/api/systems/${id}/moons/${m.id}`, 'DELETE'); await reload(); }); }}>Remove</button></div>
            </>)}
            {members(m).length > 0 && byGroup(members(m)).map(([g, list]) => <div key={g}>{g && <h3>{g}</h3>}<ul className="plain small">{list.map((x) => <li key={x.name}><b>{x.name}</b>: {x.does}{x.note ? <span className="muted"> {x.note}</span> : null}</li>)}</ul></div>)}
          </details>))}
        <div className="row wrap"><input value={mn} onChange={(e) => setMn(e.target.value)} placeholder="Add a part (moon)" maxLength={60} aria-label="New part" /><input className="grow" value={mb} onChange={(e) => setMb(e.target.value)} placeholder="What it is (optional)" maxLength={300} aria-label="What it is" />
          <button disabled={mn.trim().length < 2} onClick={() => a.run(async () => { await api(`/api/systems/${id}/moons`, 'POST', { name: mn, blurb: mb }); setMn(''); setMb(''); await reload(); })}>Add part</button></div>
        <details className="section"><summary><b>Add several parts at once</b></summary>
          <p className="muted small">One per line, like <i>Inventory: boats on the lot and trade-ins</i>. Parts that already exist are skipped. Everything you add can be edited or removed above, and stays in your own Jarvis.</p>
          <textarea value={bulk} onChange={(e) => setBulk(e.target.value)} rows={7} placeholder={'Inventory: boats on the lot, new and used\nStorage: heated, cold and outdoor units, occupancy, renewals\nWebsite: traffic, leads, listings'} aria-label="Parts, one per line" style={{ width: '100%' }} />
          <div className="row wrap"><button className="primary" disabled={bulk.trim().length < 2} onClick={() => a.run(async () => { const r = await api<{ added: string[]; skipped: string[]; full: boolean }>(`/api/systems/${id}/moons/bulk`, 'POST', { text: bulk }); setBulkMsg(`Added ${r.added.length}${r.added.length ? `: ${r.added.join(', ')}` : ''}.${r.skipped.length ? ` Skipped ${r.skipped.length} (already there or no room): ${r.skipped.join(', ')}.` : ''}${r.full ? ' A business can have at most 14 parts.' : ''}`); setBulk(''); await reload(); })}>Add them</button>
            {SUGGESTED[id] && <button onClick={() => setBulk(SUGGESTED[id])}>Fill with my suggested list</button>}</div>
          {bulkMsg && <p className="ok small" role="status">{bulkMsg}</p>}
        </details>
      </div>
      <div className="grid2 section">
        <div className="glass pad"><h2>Goals</h2>{s.goals.length === 0 ? <p className="muted small">No goals for this business yet. Tell Jarvis: "start a goal for {s.name}…" or add one on the <a href="#/goals">Goals</a> page.</p> : <ul className="plain small">{s.goals.map((g: any) => <li key={g.id}>{g.title} <span className="muted">{g.status}</span></li>)}</ul>}</div>
        <div className="glass pad"><h2>Notes &amp; decisions</h2>
          <div className="row wrap"><select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as 'note' | 'decision')} style={{ width: 'auto' }}><option value="note">Note</option><option value="decision">Decision</option></select><input className="grow" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Write it down…" maxLength={600} aria-label="Note" />
            <button disabled={note.trim().length < 3} onClick={() => a.run(async () => { await api(`/api/systems/${id}/log`, 'POST', { kind, text: note }); setNote(''); await reload(); })}>Save</button></div>
          <ul className="plain small">{s.log.map((l: any) => <li key={l.id}><span className="badge sm">{l.kind}</span> {l.text} <span className="muted">{ago(new Date(l.at).toISOString())}</span></li>)}</ul></div>
      </div>
      {s.userMade && <p><button className="danger" onClick={() => { if (confirm(`Remove ${s.name} and the parts you added to it?`)) void a.run(async () => { await api(`/api/systems/${id}`, 'DELETE'); location.hash = '#/systems'; }); }}>Remove this business</button></p>}
    </section>
  );
}
void usd;

// ---------------- updates without Terminal ----------------
export function UpdatePill() {
  const [behind, setBehind] = useState(0);
  useEffect(() => { const f = () => api<any>('/api/update').then((u) => setBehind(u.ok ? u.behind : 0)).catch(() => {}); f(); const t = setInterval(f, 30 * 60_000); return () => clearInterval(t); }, []);
  return behind > 0 ? <a className="pill warn" href="#/settings" title="A new version of Jarvis is ready">Update available</a> : null;
}
export function UpdateCard() {
  const { data, reload } = useLive<any>(() => api('/api/update'), []); const a = useAction(); const [pw, setPw] = useState(''), [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { void api('/api/update/check', 'POST').then(() => reload()).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return null;
  const confirm1 = async () => { if (pw) { await api('/api/stepup', 'POST', { passphrase: pw }); setPw(''); } else { const { stepUpWithPasskey } = await import('./passkey.ts'); await stepUpWithPasskey(); } };
  const waitBack = async () => { for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 2000)); try { const r = await fetch('/api/me'); if (r.ok) { location.reload(); return; } } catch { /* still restarting */ } } setMsg({ ok: false, t: 'Jarvis has not come back yet. Give it another minute and refresh the page. If it does not return, double-click "Jarvis.command" in the jarvis folder.' }); setBusy(false); };
  const go = (path: string) => a.run(async () => { setBusy(true); setMsg(null); try { await confirm1(); const r = await api<{ ok: boolean; message: string; restarting: boolean }>(path, 'POST'); setMsg({ ok: r.ok, t: r.message + (r.restarting ? ' Restarting Jarvis…' : '') }); if (r.restarting) { void waitBack(); return; } await reload(); } finally { setBusy(false); } });
  return (
    <div className="glass pad"><h2>Updates</h2><Err m={a.err} />
      {!data.ok ? <p className="small warn">{data.error ?? 'I have not checked yet.'}</p> : data.behind === 0 ? <p className="small ok">Jarvis is up to date (version {data.current}).</p> : <>
        <p className="small"><b>{data.behind} update{data.behind === 1 ? '' : 's'} ready.</b> What is new:</p>
        <ul className="plain small">{data.commits.slice(0, 8).map((c: any) => <li key={c.hash}>{c.subject}</li>)}{data.commits.length > 8 && <li className="muted">…and {data.commits.length - 8} more</li>}</ul>
        {(data.dirty || data.ahead > 0) && <p className="small warn">This copy has local changes, so I cannot update it by myself. Tell Claude Code.</p>}</>}
      <div className="row wrap"><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Passphrase (blank to use your passkey)" aria-label="Passphrase" autoComplete="current-password" />
        <button className="primary" disabled={busy || !data.ok || data.behind === 0 || data.dirty || data.ahead > 0} onClick={() => void go('/api/update/apply')}>Update now</button>
        <button disabled={busy} onClick={() => a.run(async () => { setMsg(null); await api('/api/update/check', 'POST'); await reload(); })}>Check again</button>
        {data.canUndo && <button disabled={busy} onClick={() => { if (confirm('Go back to the version before the last update?')) void go('/api/update/undo'); }}>Undo last update</button>}</div>
      <p className="muted small">Updating needs your passkey or passphrase. Jarvis restarts by itself{data.supervised ? '' : ' (start-at-login is not set up on this Mac, so it restarts in the background; to set it up, double-click "Set up Jarvis.command")'}. If anything fails, it puts Jarvis back exactly as it was.</p>
      {msg && <p className={msg.ok ? 'ok small' : 'err small'} role="status">{msg.t}</p>}
    </div>
  );
}
