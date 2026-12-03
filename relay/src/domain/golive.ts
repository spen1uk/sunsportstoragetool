import { pool } from '../db/pool.js';
import { config } from '../config.js';
import { latestBackup, productionProblems, WORKER_STALE_SECONDS } from './ops.js';
import { getProvider } from '../providers/sms.js';
import { twilioGet } from '../providers/twilio.js';

export type CheckState = 'ok' | 'todo' | 'warn' | 'unknown';
export interface Check { key: string; title: string; state: CheckState; detail: string; fix?: string }

const publicHttps = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' && x.hostname.includes('.') && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x.hostname); } catch { return false; } };

/**
 * Is this installation ready for real texting? Local checks always run. The Twilio checks make READ-ONLY calls to Twilio and run only when asked.
 * Nothing here sends a message or changes any setting, here or at Twilio.
 */
export async function goLiveChecks(workspaceId: string, opts: { twilio?: boolean } = {}): Promise<Check[]> {
  const out: Check[] = []; const add = (c: Check) => out.push(c);
  const base = config.publicBaseUrl.replace(/\/$/, '');
  add(publicHttps(base)
    ? { key: 'public_address', title: 'Public https address', state: 'ok', detail: base }
    : { key: 'public_address', title: 'Public https address', state: 'todo', detail: `PUBLIC_BASE_URL is “${base}”. Twilio can only call a public https address.`, fix: 'Set PUBLIC_BASE_URL to your public https address (docs/HOME_SERVER.md) and restart.' });
  const prod = productionProblems({ ...config, env: 'production' });   // evaluate as if production, so a test install sees what would block go-live
  add(config.env === 'production' && !prod.length ? { key: 'production_config', title: 'Production configuration', state: 'ok', detail: 'RELAY_ENV=production and no development defaults in use.' }
    : { key: 'production_config', title: 'Production configuration', state: 'todo', detail: config.env !== 'production' ? `RELAY_ENV is “${config.env}”.${prod.length ? ' Also: ' + prod.join(' ') : ''}` : prod.join(' '), fix: 'Generate real settings with scripts/gen-env.sh and set RELAY_ENV=production.' });

  const w = (await pool.query(`SELECT count(*) FILTER (WHERE beat_at > now() - ($1||' seconds')::interval)::int AS alive FROM worker_heartbeats`, [String(WORKER_STALE_SECONDS)])).rows[0];
  add(w.alive ? { key: 'worker', title: 'Background worker running', state: 'ok', detail: `${w.alive} worker(s) alive.` } : { key: 'worker', title: 'Background worker running', state: 'todo', detail: 'No worker heartbeat. Texts will queue but not send.', fix: 'Start relay-worker (systemctl status relay-worker).' });

  const b = latestBackup();
  add(!config.backupDir ? { key: 'backup', title: 'Recent backup', state: 'warn', detail: 'BACKUP_DIR is not set, so backup age cannot be shown.', fix: 'Set BACKUP_DIR and enable the backup timer.' }
    : !b ? { key: 'backup', title: 'Recent backup', state: 'todo', detail: 'No backup found yet.', fix: 'Run: sudo systemctl start relay-backup' }
    : { key: 'backup', title: 'Recent backup', state: b.ageHours < 36 ? 'ok' : 'warn', detail: `Latest backup is ${b.ageHours} h old. Copying it OFF this machine is still your job.` });

  const demo = (await pool.query(`SELECT count(*)::int n FROM users WHERE email LIKE '%@demo.relay.test'`)).rows[0].n;
  const sim = (await pool.query(`SELECT count(*)::int n FROM channels WHERE workspace_id=$1 AND is_simulated`, [workspaceId])).rows[0].n;
  add(demo || sim ? { key: 'demo_data', title: 'No demo accounts or demo channel', state: config.env === 'production' ? 'todo' : 'warn', detail: `${demo} demo login(s) and ${sim} simulated channel(s) exist. Fine for trying things out, not for a real installation.`, fix: 'Real installs use `init:workspace`, never the demo seed.' }
    : { key: 'demo_data', title: 'No demo accounts or demo channel', state: 'ok', detail: 'Clean.' });

  const t = config.twilio; const haveKey = !!(t.accountSid && t.apiKeySid && t.apiKeySecret);
  add(haveKey ? { key: 'twilio_key', title: 'Twilio API key configured (sending)', state: 'ok', detail: `Account ${t.accountSid.slice(0, 6)}…` } : { key: 'twilio_key', title: 'Twilio API key configured (sending)', state: 'todo', detail: 'TWILIO_ACCOUNT_SID / TWILIO_API_KEY_SID / TWILIO_API_KEY_SECRET are not all set.', fix: 'Add them to the settings file and restart server and worker.' });
  add(t.authToken ? { key: 'twilio_token', title: 'Twilio auth token configured (receiving)', state: 'ok', detail: 'Inbound webhooks can be verified.' } : { key: 'twilio_token', title: 'Twilio auth token configured (receiving)', state: 'todo', detail: 'TWILIO_AUTH_TOKEN is not set. Every inbound text and delivery receipt would be rejected as unsigned.', fix: 'Add your account auth token (Twilio Console → Account) to the settings file and restart.' });

  const ch = (await pool.query(`SELECT * FROM channels WHERE workspace_id=$1 AND provider='twilio' ORDER BY address LIMIT 1`, [workspaceId])).rows[0];
  if (!ch) { add({ key: 'twilio_channel', title: 'Twilio number added in Relay', state: 'todo', detail: 'No Twilio channel exists.', fix: 'Settings → Texting channels → Add a Twilio number.' }); }
  else {
    add({ key: 'twilio_channel', title: 'Twilio number added in Relay', state: 'ok', detail: ch.address });
    add({ key: 'live_state', title: 'Live sending', state: 'ok', detail: ch.is_live_enabled ? (ch.live_allowlist?.length ? `ON in test mode (only ${ch.live_allowlist.length} allowed recipient(s)).` : 'ON for ANY recipient.') : 'OFF (nothing can be sent yet).' });
    add(getProvider('twilio') ? { key: 'provider_loaded', title: 'Twilio adapter loaded', state: 'ok', detail: 'Registered on this server.' } : { key: 'provider_loaded', title: 'Twilio adapter loaded', state: 'todo', detail: 'The Twilio keys are missing, so the adapter is not active.', fix: 'Set the Twilio settings and restart.' });
    const hook = `${base}/webhooks/sms/twilio`;
    if (!opts.twilio) add({ key: 'twilio_points_here', title: 'Twilio sends incoming texts to Relay', state: 'unknown', detail: 'Not checked yet. Use “Check Twilio” (read-only).' });
    else if (!haveKey) add({ key: 'twilio_points_here', title: 'Twilio sends incoming texts to Relay', state: 'unknown', detail: 'Cannot check without the Twilio API key.' });
    else {
      try {
        const acct = await twilioGet(`/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}.json`);
        add(acct.status === 200 ? { key: 'twilio_account', title: 'Twilio account reachable', state: acct.json?.status === 'active' ? 'ok' : 'warn', detail: `${acct.json?.friendly_name ?? 'account'}: ${acct.json?.status ?? 'unknown status'}` } : { key: 'twilio_account', title: 'Twilio account reachable', state: 'todo', detail: `Twilio answered ${acct.status} (${acct.json?.message ?? 'no detail'}).`, fix: 'Check the key and secret.' });
        const nums = await twilioGet(`/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(ch.address)}`);
        const n = nums.json?.incoming_phone_numbers?.[0];
        if (nums.status !== 200) add({ key: 'twilio_points_here', title: 'Twilio sends incoming texts to Relay', state: 'unknown', detail: `Twilio answered ${nums.status}.` });
        else if (!n) add({ key: 'twilio_points_here', title: 'Twilio sends incoming texts to Relay', state: 'todo', detail: `${ch.address} was not found in this Twilio account.`, fix: 'Check the number and the account.' });
        else {
          const cur = n.sms_url ? String(n.sms_url) : '';
          let host = '(none)'; try { host = new URL(cur).host; } catch { /* leave */ }
          add(cur === hook ? { key: 'twilio_points_here', title: 'Twilio sends incoming texts to Relay', state: 'ok', detail: `The number’s incoming-message URL is Relay’s webhook (${hook}).` }
            : { key: 'twilio_points_here', title: 'Twilio sends incoming texts to Relay', state: 'todo', detail: `Incoming texts on ${ch.address} currently go to ${host}, not to Relay.`, fix: `When you are ready to move this number’s incoming texts to Relay, set its incoming-message URL to ${hook} (POST). This takes them away from ${host}.` });
        }
      } catch (e) { add({ key: 'twilio_points_here', title: 'Twilio sends incoming texts to Relay', state: 'unknown', detail: `Could not reach Twilio: ${(e as Error).message}` }); }
    }
  }
  return out;
}
