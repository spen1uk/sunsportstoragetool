/**
 * Web push notifications. Piggybacks on the in-app notifications table: every notify() row also queues a 'web_push' job (only when VAPID keys
 * are configured). Delivery is best-effort — the in-app notification and the bell always exist. Payloads are end-to-end encrypted by the
 * Web Push protocol; message text is included only if the person turned "show preview" on.
 */
import { sendNotification } from 'web-push';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { config } from '../config.js';
import { type Actor, HttpError } from './authz.js';
import { PRESENCE_SECONDS } from './presence.js';
import { enqueue } from './queue.js';
import { notificationHooks } from './notifications.js';

export const pushEnabled = () => !!(config.vapid.publicKey && config.vapid.privateKey && /^(mailto:|https:\/\/)/.test(config.vapid.subject));

/** Browsers only ever give out endpoints on their vendors' push services. Anything else would make the server call an arbitrary URL (SSRF). */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
export const isAllowedEndpoint = (e: string) => { try { const u = new URL(e); return u.protocol === 'https:' && !u.port && !u.username && PUSH_HOSTS.some((r) => r.test(u.hostname)); } catch { return false; } };

export interface PushSub { endpoint: string; keys: { p256dh: string; auth: string } }
/** Injectable so tests never touch the network. */
export const pushTransport = {
  async send(sub: PushSub, payload: string): Promise<void> {
    await sendNotification(sub, payload, { TTL: 3600, urgency: 'high', vapidDetails: { subject: config.vapid.subject, publicKey: config.vapid.publicKey, privateKey: config.vapid.privateKey } });
  },
};

const SubBody = z.object({ endpoint: z.string().max(1000), keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(10).max(100) }) });

export async function pushStatus(a: Actor) {
  const subs = (await pool.query('SELECT count(*)::int n FROM push_subscriptions WHERE user_id=$1', [a.userId])).rows[0].n as number;
  const pref = (await pool.query('SELECT show_preview FROM push_prefs WHERE user_id=$1', [a.userId])).rows[0];
  return { configured: pushEnabled(), publicKey: pushEnabled() ? config.vapid.publicKey : null, devices: subs, showPreview: pref?.show_preview ?? false };
}

export async function subscribePush(a: Actor, body: unknown, userAgent?: string) {
  if (!pushEnabled()) throw new HttpError(409, 'push notifications are not set up on this server');
  const b = SubBody.parse(body);
  if (!isAllowedEndpoint(b.endpoint)) throw new HttpError(400, 'unrecognised push service');
  // The endpoint is unique: re-subscribing on the same browser by a different person moves it to the current person.
  await pool.query(
    `INSERT INTO push_subscriptions (workspace_id, user_id, endpoint, p256dh, auth, user_agent) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (endpoint) DO UPDATE SET workspace_id=EXCLUDED.workspace_id, user_id=EXCLUDED.user_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth, user_agent=EXCLUDED.user_agent, failure_count=0`,
    [a.workspaceId, a.userId, b.endpoint, b.keys.p256dh, b.keys.auth, (userAgent ?? '').slice(0, 200)]);
  return pushStatus(a);
}
export async function unsubscribePush(a: Actor, endpoint: string) {
  await pool.query('DELETE FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2', [a.userId, endpoint]);
  return pushStatus(a);
}
export async function setPushPrefs(a: Actor, showPreview: boolean) {
  await pool.query(`INSERT INTO push_prefs (user_id, show_preview) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET show_preview=EXCLUDED.show_preview`, [a.userId, showPreview]);
  return pushStatus(a);
}

interface Delivery { title: string; body: string; conversationId: string | null; tag: string }
async function deliver(userId: string, d: Delivery): Promise<{ sent: number; removed: number; failed: number }> {
  const subs = (await pool.query('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id=$1', [userId])).rows;
  const out = { sent: 0, removed: 0, failed: 0 };
  const payload = JSON.stringify({ title: d.title, body: d.body, conversationId: d.conversationId, tag: d.tag });
  for (const s of subs) {
    try {
      await pushTransport.send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
      await pool.query('UPDATE push_subscriptions SET failure_count=0, last_success_at=now() WHERE id=$1', [s.id]); out.sent++;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) { await pool.query('DELETE FROM push_subscriptions WHERE id=$1', [s.id]); out.removed++; }   // device unsubscribed / expired
      else {   // transient: count it, drop the device after repeated failures; not retried (best-effort, the in-app bell still has it)
        out.failed++;
        await pool.query('UPDATE push_subscriptions SET failure_count=failure_count+1 WHERE id=$1', [s.id]);
        await pool.query('DELETE FROM push_subscriptions WHERE id=$1 AND failure_count >= 10', [s.id]);
      }
    }
  }
  return out;
}

/** Job handler: push one stored notification to its person's devices (skipped if they are already looking at that conversation). */
export async function handlePushJob(notificationId: string) {
  if (!pushEnabled()) return { skipped: 'not configured' };
  const n = (await pool.query('SELECT * FROM notifications WHERE id=$1', [notificationId])).rows[0];
  if (!n) return { skipped: 'gone' };
  if (n.conversation_id) {
    const here = await pool.query(`SELECT 1 FROM presence WHERE user_id=$1 AND conversation_id=$2 AND seen_at > now() - ($3 || ' seconds')::interval`, [n.user_id, n.conversation_id, String(PRESENCE_SECONDS)]);
    if (here.rowCount) return { skipped: 'viewing' };
  }
  const pref = (await pool.query('SELECT show_preview FROM push_prefs WHERE user_id=$1', [n.user_id])).rows[0];
  let body = 'Open Relay to read it.';
  if (pref?.show_preview && n.type === 'inbound_message' && n.conversation_id) {
    const m = (await pool.query(`SELECT body FROM messages WHERE conversation_id=$1 AND direction='inbound' ORDER BY created_at DESC, seq DESC LIMIT 1`, [n.conversation_id])).rows[0];
    if (m?.body) body = m.body.replace(/\s+/g, ' ').slice(0, 100);
  }
  return deliver(n.user_id, { title: String(n.title).slice(0, 100), body, conversationId: n.conversation_id, tag: n.conversation_id ?? n.id });
}

export async function sendTestPush(a: Actor) {
  if (!pushEnabled()) throw new HttpError(409, 'push notifications are not set up on this server');
  const r = await deliver(a.userId, { title: 'Relay test notification', body: 'If you can read this, notifications work on this device.', conversationId: null, tag: 'relay-test' });
  if (r.sent + r.removed + r.failed === 0) throw new HttpError(409, 'no device is set up for notifications yet');
  return r;
}

// Every new in-app notification also queues a push (only when configured). Loaded by the server and the worker.
notificationHooks.push(async (db, workspaceId, notificationId) => {
  if (pushEnabled()) await enqueue(db, 'web_push', { notificationId }, { workspaceId, dedupeKey: notificationId, maxAttempts: 1 });
});
