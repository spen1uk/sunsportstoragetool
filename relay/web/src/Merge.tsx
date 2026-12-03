import { useCallback, useEffect, useState } from 'react';
import { get, post, fmtTime } from './api';

const nm = (c: any) => [c?.first_name, c?.last_name].filter(Boolean).join(' ') || c?.phones || 'Unknown';

/** Duplicate contacts: suggestions, a full review, a typed confirmation, and Undo. Owner/admin only. Nothing is ever merged automatically. */
export function Duplicates({ onChange }: { onChange: () => void }) {
  const [cands, setCands] = useState<any[] | null>(null); const [merges, setMerges] = useState<any[]>([]); const [rev, setRev] = useState<{ a: any; b: any } | null>(null); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = useCallback(() => { get('/api/contacts/duplicates').then(setCands).catch((e) => setErr(e.message)); get('/api/contacts/merges').then(setMerges).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);
  const undo = async (m: any) => { setErr(''); try { const r = await post(`/api/contacts/merges/${m.id}/undo`, { confirm: 'UNDO MERGE' }); setMsg(`Merge undone.${r.report?.kept?.length ? ' Note: ' + r.report.kept.join('; ') : ''}`); load(); onChange(); } catch (e: any) { setErr(e.message); } };
  return (
    <div className="pad">
      <p className="muted small">Possible duplicates are only suggestions. You review every merge, choose what to keep, and can undo it. A merge never makes anyone easier to text: opt-outs and blocks from either record are kept.</p>
      {err && <div className="banner warn" role="alert">{err}</div>}{msg && <div className="banner" role="status">{msg}</div>}
      {rev ? <Review a={rev.a} b={rev.b} onClose={() => setRev(null)} onDone={() => { setRev(null); setMsg('Contacts merged. You can undo this below.'); load(); onChange(); }} /> : <>
        <h4>Possible duplicates</h4>
        {cands === null ? <p className="muted">Loading…</p> : cands.length === 0 ? <p className="muted">None found.</p> : cands.map((c, i) => (
          <div key={i} className="card section" style={{ marginBottom: 8 }}>
            <div className="trow"><span><strong>{nm(c.a)}</strong> <span className="small muted">{c.a.phones}{c.a.email ? ` · ${c.a.email}` : ''}</span><br /><strong>{nm(c.b)}</strong> <span className="small muted">{c.b.phones}{c.b.email ? ` · ${c.b.email}` : ''}</span></span><span className="chips">{c.reasons.map((r: string) => <span key={r} className="chip">{r}</span>)}</span></div>
            {c.sharedNumberOnly && <p className="small warn">They share only a phone number. That is often two people (a couple, a family). Be careful.</p>}
            <div className="row"><button className="primary" onClick={() => setRev({ a: c.a, b: c.b })}>Review merge</button><button onClick={async () => { await post('/api/contacts/merge/dismiss', { a: c.a.id, b: c.b.id }); load(); }}>Not the same person</button></div>
          </div>))}
        <h4>Recent merges</h4>
        {merges.length === 0 ? <p className="muted">None.</p> : merges.map((m) => <div key={m.id} className="trow"><span>{fmtTime(m.performed_at)} · {[m.d_first, m.d_last].filter(Boolean).join(' ')} → {[m.s_first, m.s_last].filter(Boolean).join(' ')} · <strong>{m.status}</strong></span>{m.status === 'merged' && <button onClick={() => undo(m)}>Undo this merge</button>}</div>)}
      </>}
    </div>
  );
}

function Review({ a, b, onClose, onDone }: { a: any; b: any; onClose: () => void; onDone: () => void }) {
  const [survivor, setSurvivor] = useState(a.id); const dup = survivor === a.id ? b.id : a.id; const [p, setP] = useState<any>(null); const [choices, setChoices] = useState<Record<string, string>>({}); const [confirm, setConfirm] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { setP(null); setChoices({}); setErr(''); post('/api/contacts/merge/preview', { survivorId: survivor, duplicateId: dup }).then(setP).catch((e) => setErr(e.message)); }, [survivor, dup]);
  const unresolved = (p?.conflicts ?? []).filter((c: any) => !choices[c.field]);
  const label: Record<string, string> = { first_name: 'First name', last_name: 'Last name', company: 'Company', email: 'Email' };
  return (
    <div className="card section" role="region" aria-label="Review merge">
      <h4>Review merge</h4>
      <fieldset><legend>Which record do you keep? (The other is folded into it.)</legend>
        {[a, b].map((c) => <label key={c.id} className="inline"><input type="radio" name="surv" checked={survivor === c.id} onChange={() => setSurvivor(c.id)} /> {nm(c)} <span className="small muted">{c.phones}</span></label>)}</fieldset>
      {err && <div className="banner warn" role="alert">{err}</div>}
      {p && <>
        {p.warnings.map((w: string) => <div key={w} className="banner warn" role="note">{w}</div>)}
        {p.conflicts.length > 0 && <><h5>These details disagree: choose one</h5>{p.conflicts.map((c: any) => <div key={c.field} className="trow"><strong>{label[c.field]}</strong><span>
          <label className="inline"><input type="radio" name={c.field} checked={choices[c.field] === 'survivor'} onChange={() => setChoices({ ...choices, [c.field]: 'survivor' })} /> {c.survivor}</label>{' '}
          <label className="inline"><input type="radio" name={c.field} checked={choices[c.field] === 'duplicate'} onChange={() => setChoices({ ...choices, [c.field]: 'duplicate' })} /> {c.duplicate}</label></span></div>)}</>}
        {p.autoFill.length > 0 && <p className="small">Will fill in blanks: {p.autoFill.map((f: any) => `${label[f.field]} “${f.value}”`).join(', ')}.</p>}
        <p className="small">Moves: {p.counts.identitiesMoved} phone number(s), {p.counts.messagesMoved} message(s), {p.counts.conversationsFolded} thread(s) joined into one, {p.counts.conversationsMoved} thread(s) re-pointed, {p.counts.notes} note(s), {p.counts.tasks} task(s), {p.counts.customer_boats} boat(s).</p>
        <p className="small">Texting permission afterwards: {['sms_opted_out', 'do_not_text', 'outbound_blocked'].some((k) => p.restrictions[k].merged) ? <strong>RESTRICTED (kept from either record)</strong> : 'no restrictions on either record'}.</p>
        <div className="formgrid"><label>Type MERGE to confirm<input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
          <button className="primary" disabled={confirm !== 'MERGE' || unresolved.length > 0} onClick={async () => { setErr(''); try { await post('/api/contacts/merge', { survivorId: survivor, duplicateId: dup, choices, token: p.token, confirm }); onDone(); } catch (e: any) { setErr(e.message); } }}>Merge</button></div>
        {unresolved.length > 0 && <p className="small muted">Choose a value for every disagreement first.</p>}
      </>}
      <button onClick={onClose}>Back</button>
    </div>
  );
}
