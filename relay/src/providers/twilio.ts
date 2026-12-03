import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { WebhookParseError, type NormalizedWebhook, type SendOutcome, type SmsProvider } from './sms.js';

/**
 * Twilio SMS/MMS adapter. Built from Twilio's current official docs (message-resource, webhooks-security, webhook-request, track-outbound-message-status).
 * Facts the docs state and this code relies on:
 *  - Create Message: POST {base}/2010-04-01/Accounts/{AccountSid}/Messages.json, form-encoded; To + (From | MessagingServiceSid) + (Body | MediaUrl).
 *  - Statuses: queued/accepted/sending/sent (in flight), delivered, undelivered/failed (negative), read (RCS/WhatsApp only).
 *  - StatusCallback is NOT sent for a message's initial status; callbacks can arrive out of order.
 *  - Webhooks are signed with HMAC-SHA1 over the exact URL + alphabetically sorted POST params, keyed by the account auth token (default).
 * Facts the docs do NOT state, so the code stays conservative:
 *  - No idempotency header is documented for Create Message → a request that may have left (timeout, 5xx, 429, odd response) is `ambiguous` and is NEVER auto-retried.
 *  - error_code / error_message "should not be used programmatically" → only HTTP outcome decides accepted/rejected; codes are kept as human-readable detail.
 */
export interface TwilioChannelConfig { messagingServiceSid?: string; statusCallbackUrl?: string }
export type TwilioTransport = (url: string, init: { method: string; headers: Record<string, string>; body: string; timeoutMs: number }) => Promise<{ status: number; text: string }>;

/** Default transport: global fetch to the fixed Twilio API host (no user-supplied URLs, so no SSRF surface). Honors NODE_USE_ENV_PROXY where a proxy is required. */
export const fetchTransport: TwilioTransport = async (url, init) => {
  const res = await fetch(url, { method: init.method, headers: init.headers, body: init.body, signal: AbortSignal.timeout(init.timeoutMs), redirect: 'error' });
  return { status: res.status, text: await res.text() };
};
export const twilioHttp: { transport: TwilioTransport } = { transport: fetchTransport };

/** Twilio's algorithm: HMAC-SHA1(authToken, url + Σ sorted(key + value)), base64. Repeated keys contribute their values sorted. Validated against the official SDK in test/twilio.test.ts. */
export function twilioSignature(authToken: string, url: string, params: Record<string, string | string[]>): string {
  const data = Object.keys(params).sort().reduce((acc, k) => { const v = params[k]; return acc + (Array.isArray(v) ? [...v].sort().map((x) => k + x).join('') : k + v); }, url);
  return createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64');
}
/** Twilio may sign with or without the default port in the URL; accept either spelling of the SAME URL, nothing else. */
function urlVariants(url: string): string[] {
  const m = /^(https?:\/\/)([^/?#:]+)(?::(\d+))?(.*)$/.exec(url); if (!m) return [url];
  const dflt = m[1] === 'https://' ? '443' : '80';
  if (m[3] && m[3] !== dflt) return [url];   // a non-default port is part of the identity: no alternatives
  return [...new Set([url, `${m[1]}${m[2]}${m[4]}`, `${m[1]}${m[2]}:${dflt}${m[4]}`])];
}
export function verifyTwilioSignature(authToken: string, header: string | undefined, url: string, params: Record<string, string | string[]>): void {
  if (!authToken) throw new Error('webhook verification is not configured (TWILIO_AUTH_TOKEN missing)');
  if (!header) throw new Error('missing signature');
  const got = Buffer.from(header);
  const ok = urlVariants(url).some((u) => { const want = Buffer.from(twilioSignature(authToken, u, params)); return want.length === got.length && timingSafeEqual(want, got); });
  if (!ok) throw new Error('bad signature');
}

const parseForm = (raw: string): Record<string, string | string[]> => {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of new URLSearchParams(raw)) { const cur = out[k]; out[k] = cur === undefined ? v : Array.isArray(cur) ? [...cur, v] : [cur, v]; }
  return out;
};
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Twilio message status → Relay delivery status. In-flight statuses never claim delivery. */
export function mapStatus(s: string): 'provider_accepted' | 'delivered' | 'failed' | null {
  switch (s) {
    case 'accepted': case 'queued': case 'scheduled': case 'sending': case 'sent': return 'provider_accepted';
    case 'delivered': case 'read': return 'delivered';
    case 'undelivered': case 'failed': case 'canceled': return 'failed';
    default: return null;   // receiving / received / partially_delivered (deprecated) / unknown future values: ignored, never guessed
  }
}

export const twilioProvider: SmsProvider = {
  key: 'twilio', isSimulated: false,
  webhookAck: { contentType: 'text/xml; charset=utf-8', body: '<?xml version="1.0" encoding="UTF-8"?><Response></Response>' },
  async send(req) {
    const t = config.twilio; const cfg = (req.channelConfig ?? {}) as TwilioChannelConfig;
    if (!t.accountSid || !t.apiKeySid || !t.apiKeySecret) return { kind: 'rejected', error: 'Twilio credentials are not configured on this server' };
    const form = new URLSearchParams({ To: req.to });
    if (cfg.messagingServiceSid) form.set('MessagingServiceSid', cfg.messagingServiceSid); else form.set('From', req.from);
    if (req.body) form.set('Body', req.body);
    for (const m of req.media ?? []) form.append('MediaUrl', m.url);
    if (cfg.statusCallbackUrl) form.set('StatusCallback', cfg.statusCallbackUrl);
    let res: { status: number; text: string };
    try {
      res = await twilioHttp.transport(`${t.apiBase}/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}/Messages.json`, {
        method: 'POST', timeoutMs: 20_000, body: form.toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', authorization: `Basic ${Buffer.from(`${t.apiKeySid}:${t.apiKeySecret}`).toString('base64')}` },
      });
    } catch (e) { return { kind: 'ambiguous', error: `no response from Twilio (${(e as Error).message}); the message may or may not have been sent` }; }   // the request may have left
    let json: { sid?: string; message?: string; code?: number } = {};
    try { json = JSON.parse(res.text); } catch { /* non-JSON body */ }
    if (res.status >= 200 && res.status < 300) return json.sid ? { kind: 'accepted', providerMessageId: json.sid } : { kind: 'ambiguous', error: `Twilio answered ${res.status} without a message id` };
    if (res.status === 429 || res.status >= 500) return { kind: 'ambiguous', error: `Twilio answered ${res.status}${json.message ? `: ${json.message}` : ''} (not documented as safe to retry)` };
    const why = res.status === 401 || res.status === 403 ? 'Twilio refused the credentials or permissions' : 'Twilio rejected the request';
    return { kind: 'rejected', error: `${why} (${res.status}${json.code ? `, code ${json.code}` : ''}): ${json.message ?? 'no detail'}`.slice(0, 400) };
  },
  verifyAndParse(headers, rawBody, ctx) {
    if (!ctx?.url) throw new Error('webhook URL unknown (PUBLIC_BASE_URL not set)');
    const sig = headers['x-twilio-signature']; const params = parseForm(rawBody);
    verifyTwilioSignature(config.twilio.authToken, Array.isArray(sig) ? sig[0] : sig, ctx.url, params);
    const sid = one(params.MessageSid);
    if (!sid) throw new WebhookParseError('missing MessageSid');
    const status = one(params.MessageStatus);
    if (status) {   // outbound status callback
      const mapped = mapStatus(status); if (!mapped) return [];
      const code = one(params.ErrorCode);
      return [{ type: 'status', eventId: `${sid}:${status}`, providerMessageId: sid, status: mapped, occurredAt: new Date(), error: mapped === 'failed' ? `Twilio status ${status}${code ? `, error ${code}` : ''}` : undefined } as NormalizedWebhook];
    }
    const from = one(params.From), to = one(params.To);
    if (!from || !to || params.Body === undefined) throw new WebhookParseError('not a recognised Twilio message webhook');
    const n = Number(one(params.NumMedia) ?? 0); const media: { contentType: string; url?: string }[] = [];
    for (let i = 0; i < Math.min(n, 10); i++) { const url = one(params[`MediaUrl${i}`]); if (url) media.push({ contentType: one(params[`MediaContentType${i}`]) ?? 'application/octet-stream', url }); }
    // Twilio sends no message timestamp on inbound webhooks: arrival time is the best truthful value.
    return [{ type: 'inbound', eventId: sid, providerMessageId: sid, from, to, body: one(params.Body) ?? '', occurredAt: new Date(), media: media.length ? media : undefined }];
  },
};

export const twilioConfigured = () => !!(config.twilio.accountSid && config.twilio.apiKeySid && config.twilio.apiKeySecret);
export type { SendOutcome };

/** Read-only GET against Twilio's API with the configured key (used by the go-live checks only). Never sends or changes anything. */
export async function twilioGet(path: string): Promise<{ status: number; json: any }> {
  const t = config.twilio;
  if (!t.accountSid || !t.apiKeySid || !t.apiKeySecret) throw new Error('Twilio credentials are not configured on this server');
  const res = await twilioHttp.transport(`${t.apiBase}${path}`, { method: 'GET', timeoutMs: 15_000, body: '', headers: { accept: 'application/json', authorization: `Basic ${Buffer.from(`${t.apiKeySid}:${t.apiKeySecret}`).toString('base64')}` } });
  let json: any = null; try { json = JSON.parse(res.text); } catch { /* not JSON */ }
  return { status: res.status, json };
}
