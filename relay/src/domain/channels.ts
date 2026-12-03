import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { config } from '../config.js';
import { HttpError, type Actor } from './authz.js';
import { audit } from './events.js';
import { normalizePhone } from './phone.js';
import { getProvider } from '../providers/sms.js';

/**
 * Texting channels. Creating a real channel is harmless (it starts with live sending OFF). Turning live sending ON is an OWNER-only act with a typed confirmation,
 * and it requires a recipient allowlist ("test mode"): until the owner deliberately clears the list, a live channel can text only the numbers on it.
 */
const owner = (a: Actor) => { if (a.role !== 'owner') throw new HttpError(403, 'only the owner can manage live texting channels'); };
const publicHttps = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' && !/^(localhost|127\.|10\.|192\.168\.)/.test(x.hostname) && x.hostname.includes('.'); } catch { return false; } };

export async function listChannels(a: Actor) {
  const rows = (await pool.query(`SELECT id, kind, provider, address, is_simulated, is_live_enabled, provider_auto_replies, provider_config, live_allowlist, live_enabled_at FROM channels WHERE workspace_id=$1 ORDER BY is_simulated DESC, address`, [a.workspaceId])).rows;
  return rows.map((r) => ({ ...r, providerReady: !!getProvider(r.provider), webhookUrl: r.provider === 'simulator' ? null : `${config.publicBaseUrl.replace(/\/$/, '')}/webhooks/sms/${r.provider}`, webhookPublic: publicHttps(config.publicBaseUrl) }));
}

const createSchema = z.object({ provider: z.enum(['twilio']), address: z.string().min(7).max(20), messagingServiceSid: z.string().regex(/^MG[0-9a-fA-F]{32}$/, 'must look like MGxxxxxxxx… (32 hex characters)').optional() });
export async function createChannel(a: Actor, input: unknown) {
  owner(a); const b = createSchema.parse(input);
  const addr = normalizePhone(b.address); if (!addr) throw new HttpError(400, 'invalid phone number');
  const cfg: Record<string, unknown> = {};
  if (b.messagingServiceSid) cfg.messagingServiceSid = b.messagingServiceSid;
  // Delivery receipts need a PUBLIC https callback address. Without one we simply don't ask for them (sends still work; statuses stay at "accepted").
  const base = config.publicBaseUrl.replace(/\/$/, ''); if (publicHttps(base)) cfg.statusCallbackUrl = `${base}/webhooks/sms/${b.provider}`;
  try {
    const r = await pool.query(`INSERT INTO channels (workspace_id, kind, provider, address, is_simulated, is_live_enabled, provider_auto_replies, provider_config, live_allowlist) VALUES ($1,'sms',$2,$3,false,false,true,$4,'{}') RETURNING id`, [a.workspaceId, b.provider, addr, JSON.stringify(cfg)]);
    await audit(pool, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'channel.create', targetType: 'channel', targetId: r.rows[0].id, meta: { provider: b.provider, address: addr, live: false } });
    return { id: r.rows[0].id as string, note: 'Created with live sending OFF and an empty test allowlist. Nothing can be sent until the owner enables it.' };
  } catch (e) { if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'a channel for that number already exists'); throw e; }
}

const liveSchema = z.object({ enabled: z.boolean(), allowlist: z.array(z.string()).max(25).optional(), confirm: z.string().optional() });
export async function setChannelLive(a: Actor, channelId: string, input: unknown) {
  owner(a); const b = liveSchema.parse(input);
  return tx(async (c) => {
    const ch = (await c.query('SELECT * FROM channels WHERE id=$1 AND workspace_id=$2 FOR UPDATE', [channelId, a.workspaceId])).rows[0];
    if (!ch) throw new HttpError(404, 'channel not found');
    if (ch.is_simulated) throw new HttpError(409, 'the demo channel is always simulated');
    if (!b.enabled) {
      await c.query('UPDATE channels SET is_live_enabled=false, live_enabled_at=NULL WHERE id=$1', [channelId]);
      // Anything still waiting to go out on this channel is stopped right now.
      await c.query(`UPDATE messages SET status='suppressed', status_detail='channel_live_disabled' WHERE status='queued' AND conversation_id IN (SELECT id FROM conversations WHERE channel_id=$1)`, [channelId]);
      await audit(c, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'channel.live.disable', targetType: 'channel', targetId: channelId });
      return { ok: true, live: false };
    }
    if (b.confirm !== 'ENABLE LIVE TEXTING') throw new HttpError(400, 'confirmation required: send {"confirm":"ENABLE LIVE TEXTING"}');
    if (!getProvider(ch.provider)) throw new HttpError(409, `the ${ch.provider} provider is not configured on this server (credentials missing)`);
    const list = [...new Set((b.allowlist ?? ch.live_allowlist ?? []).map((n: string) => normalizePhone(n)))];
    if (list.some((n) => !n)) throw new HttpError(400, 'allowlist contains an invalid phone number');
    // Test mode is mandatory for the first enablement. Lifting the restriction entirely is a separate, explicit act: allowlist = [] AND the phrase below.
    if (!list.length) throw new HttpError(400, 'a test-recipient allowlist is required: list the numbers that may receive texts (for example your own phone)');
    await c.query('UPDATE channels SET is_live_enabled=true, live_allowlist=$2, live_enabled_at=now(), live_enabled_by=$3 WHERE id=$1', [channelId, list, a.userId]);
    await audit(c, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'channel.live.enable', targetType: 'channel', targetId: channelId, meta: { allowlist: list.length, address: ch.address } });
    return { ok: true, live: true, allowlist: list };
  });
}
/** Lifting test mode (any recipient allowed) is deliberately NOT available through this API yet: it is a cutover step, done after the checklist, with its own review. */
