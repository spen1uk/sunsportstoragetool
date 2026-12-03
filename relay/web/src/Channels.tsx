import { useCallback, useEffect, useState } from 'react';
import { get, post, fmtTime } from './api';

/** Texting channels: the demo channel plus real ones. Real channels start OFF and can only text an allowlist until the owner changes that. */
export function Channels({ isOwner }: { isOwner: boolean }) {
  const [list, setList] = useState<any[]>([]); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [form, setForm] = useState({ address: '', messagingServiceSid: '' }); const [allow, setAllow] = useState<Record<string, string>>({}); const [confirm, setConfirm] = useState<Record<string, string>>({});
  const load = useCallback(() => get('/api/channels').then(setList).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const run = async (fn: () => Promise<unknown>, ok = '') => { setErr(''); setMsg(''); try { await fn(); setMsg(ok); await load(); } catch (e: any) { setErr(e.message); } };
  return (
    <section className="card section" aria-labelledby="ch-h"><h3 id="ch-h">Texting channels</h3>
      <p className="muted small">The demo channel is always simulated. A real channel starts with live sending <strong>off</strong>. Turning it on is owner-only and requires a list of test recipients: until you change that, it can text only those numbers.</p>
      {err && <div className="banner warn" role="alert">{err}</div>}{msg && <div className="banner" role="status">{msg}</div>}
      {list.map((c) => (
        <div key={c.id} className="card section" style={{ marginTop: 8 }}>
          <div className="trow"><strong>{c.address}</strong><span>{c.is_simulated ? 'Demo (simulated)' : c.provider} · {c.is_simulated ? 'never sends for real' : c.is_live_enabled ? `LIVE${c.live_allowlist?.length ? ' (test mode)' : ''}` : 'live sending off'}{c.live_enabled_at ? ` since ${fmtTime(c.live_enabled_at)}` : ''}</span></div>
          {!c.is_simulated && <>
            {!c.providerReady && <p className="small warn">{c.provider} is not configured on this server (credentials missing), so this channel cannot send.</p>}
            <p className="small muted">Test recipients: {c.live_allowlist?.length ? c.live_allowlist.join(', ') : 'none (nobody can be texted)'}.</p>
            <p className="small">Paste this into the provider as the incoming-message and status-callback address: <code>{c.webhookUrl}</code>{!c.webhookPublic && <> <span className="warn">This server has no public https address yet, so the provider cannot reach it.</span></>} Do this only when you are ready to move that number’s incoming texts to Relay; it takes them away from whatever receives them now.</p>
            {isOwner && !c.is_live_enabled && <div className="formgrid">
              <label className="wide">Numbers allowed to receive texts (comma separated, your own phone for the first test)<input value={allow[c.id] ?? (c.live_allowlist ?? []).join(', ')} onChange={(e) => setAllow({ ...allow, [c.id]: e.target.value })} /></label>
              <label>Type ENABLE LIVE TEXTING<input value={confirm[c.id] ?? ''} onChange={(e) => setConfirm({ ...confirm, [c.id]: e.target.value })} /></label>
              <button className="primary" disabled={confirm[c.id] !== 'ENABLE LIVE TEXTING'} onClick={() => run(() => post(`/api/channels/${c.id}/live`, { enabled: true, confirm: confirm[c.id], allowlist: (allow[c.id] ?? (c.live_allowlist ?? []).join(',')).split(/[,\s]+/).filter(Boolean) }), 'Live sending is ON for the listed test recipients only.')}>Turn live sending on</button></div>}
            {isOwner && c.is_live_enabled && <button className="danger" onClick={() => run(() => post(`/api/channels/${c.id}/live`, { enabled: false }), 'Live sending is OFF. Anything still waiting was stopped.')}>Turn live sending off now</button>}
          </>}
        </div>
      ))}
      {isOwner && <div className="card section" style={{ marginTop: 8 }}><h4>Add a Twilio number</h4>
        <p className="small muted">Adding does not send anything. Credentials live in the server’s settings, never here.</p>
        <div className="formgrid"><label>Twilio number (E.164)<input value={form.address} placeholder="+12625876891" onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
          <label>Messaging Service SID (starts with MG; use the one tied to your approved campaign)<input value={form.messagingServiceSid} onChange={(e) => setForm({ ...form, messagingServiceSid: e.target.value })} /></label>
          <button disabled={!form.address} onClick={() => run(() => post('/api/channels', { provider: 'twilio', address: form.address, ...(form.messagingServiceSid ? { messagingServiceSid: form.messagingServiceSid } : {}) }).then(() => setForm({ address: '', messagingServiceSid: '' })), 'Channel added with live sending off.')}>Add channel</button></div></div>}
    </section>
  );
}

const ICON: Record<string, string> = { ok: '✔', todo: '✖', warn: '!', unknown: '?' };
/** Is this installation ready for real texting? Local checks load instantly; the Twilio checks run only when you press the button (read-only). */
export function GoLive() {
  const [checks, setChecks] = useState<any[] | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const load = useCallback(async (twilio: boolean) => { setBusy(true); setErr(''); try { setChecks((await get(`/api/admin/go-live${twilio ? '?twilio=1' : ''}`)).checks); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } }, []);
  useEffect(() => { load(false); }, [load]);
  const open = (checks ?? []).filter((c) => c.state === 'todo').length;
  return (
    <section className="card section" aria-labelledby="gl-h"><h3 id="gl-h">Go-live readiness</h3>
      <p className="muted small">Checks whether this installation is ready for real texting. It never sends a message or changes a setting, here or at Twilio.</p>
      {err && <div className="banner warn" role="alert">{err}</div>}
      {checks && <p className={open ? 'small warn' : 'small'} role="status">{open ? `${open} thing(s) still to do.` : 'Nothing blocking.'}</p>}
      {(checks ?? []).map((c) => <div key={c.key} className="trow"><span><strong aria-hidden>{ICON[c.state]}</strong> <span className="sr-only">{c.state}: </span>{c.title}<div className="small muted">{c.detail}{c.fix ? <> <em>Next: {c.fix}</em></> : null}</div></span></div>)}
      <button disabled={busy} onClick={() => load(true)}>Check Twilio (read-only)</button>
    </section>
  );
}
