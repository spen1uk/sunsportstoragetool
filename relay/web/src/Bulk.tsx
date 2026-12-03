import { useEffect, useState } from 'react';
import { get, post } from './api';

const ACTIONS: [string, string][] = [['assign', 'Assign to…'], ['close', 'Close'], ['reopen', 'Reopen'], ['department', 'Set department…'], ['add_tag', 'Add tag…'], ['remove_tag', 'Remove tag…'], ['mark_read', 'Mark as read'], ['handling', 'Handling mode…']];

/** Bulk actions: pick conversations, choose an action, REVIEW exactly what would happen, then apply. Never sends a message. */
export function BulkBar({ ids, onDone, onCancel }: { ids: string[]; onDone: () => void; onCancel: () => void }) {
  const [type, setType] = useState('close'); const [users, setUsers] = useState<any[]>([]); const [deps, setDeps] = useState<any[]>([]);
  const [userId, setUserId] = useState(''); const [departmentId, setDepartmentId] = useState(''); const [tag, setTag] = useState(''); const [mode, setMode] = useState('paused');
  const [pv, setPv] = useState<any>(null); const [res, setRes] = useState<any>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { get('/api/users').then(setUsers).catch(() => {}); get('/api/departments').then(setDeps).catch(() => {}); }, []);
  useEffect(() => { setPv(null); setRes(null); }, [type, userId, departmentId, tag, mode, ids.length]);
  const action = () => {
    switch (type) { case 'assign': return { type, userId: userId || null }; case 'department': return { type, departmentId: departmentId || null }; case 'add_tag': case 'remove_tag': return { type, tag }; case 'handling': return { type, mode }; default: return { type }; }
  };
  const run = async (fn: () => Promise<void>) => { setErr(''); setBusy(true); try { await fn(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  const needsTag = (type === 'add_tag' || type === 'remove_tag') && !tag.trim();
  return (
    <div className="card section" role="region" aria-label="Bulk actions">
      <div className="trow"><strong>{ids.length} selected</strong><button onClick={onCancel}>Done selecting</button></div>
      <div className="formgrid">
        <label>Action<select value={type} onChange={(e) => setType(e.target.value)}>{ACTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        {type === 'assign' && <label>Person<select value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>}
        {type === 'department' && <label>Department<select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}><option value="">None</option>{deps.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
        {(type === 'add_tag' || type === 'remove_tag') && <label>Tag<input value={tag} maxLength={40} onChange={(e) => setTag(e.target.value)} /></label>}
        {type === 'handling' && <label>Mode<select value={mode} onChange={(e) => setMode(e.target.value)}><option value="human">Human handling</option><option value="paused">Automation paused</option><option value="draft_only">Draft assistance only</option></select></label>}
      </div>
      <p className="small muted">Bulk actions never send messages and never hand conversations to Sandra. You will see exactly what changes before anything happens.</p>
      {err && <div className="banner warn" role="alert">{err}</div>}
      <button className="primary" disabled={busy || !ids.length || needsTag} onClick={() => run(async () => setPv(await post('/api/bulk/preview', { conversationIds: ids, action: action() })))}>Review changes</button>
      {pv && !res && <div className="card section" style={{ marginTop: 8 }}>
        <p role="status"><strong>{pv.counts.willChange}</strong> will change · {pv.counts.unchanged} already fine · {pv.counts.skipped} skipped</p>
        <ul className="small">{pv.items.slice(0, 50).map((i: any) => <li key={i.id}><strong>{i.name}</strong>: {i.outcome === 'change' ? `${i.from ? i.from + ' → ' : ''}${i.to ?? ''}` : i.outcome === 'nochange' ? `no change (${i.reason})` : `skipped (${i.reason})`}</li>)}{pv.items.length > 50 && <li>…and {pv.items.length - 50} more</li>}</ul>
        <button className="primary" disabled={busy || pv.counts.willChange === 0} onClick={() => run(async () => { const r = await post('/api/bulk/apply', { conversationIds: ids, action: action(), token: pv.token, confirm: true }); setRes(r); onDone(); })}>Apply to {pv.counts.willChange}</button>
        <button onClick={() => setPv(null)}>Cancel</button></div>}
      {res && <div className="banner" role="status">Done: {res.counts.changed} changed, {res.counts.unchanged} unchanged, {res.counts.skipped} skipped{res.counts.failed ? `, ${res.counts.failed} FAILED` : ''}.{res.results.filter((r: any) => r.error).map((r: any) => <div key={r.id} className="small warn">{r.name}: {r.error}</div>)}</div>}
    </div>
  );
}
