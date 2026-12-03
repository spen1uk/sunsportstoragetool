import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import twilio from 'twilio';
import { pool } from '../src/db/pool.js';
import { config } from '../src/config.js';
import { actor, drain, resetDb, type Seeded } from './helpers.js';
import { buildApp } from '../src/server/app.js';
import { registerProvider } from '../src/providers/sms.js';
import { mapStatus, twilioHttp, twilioProvider, twilioSignature, verifyTwilioSignature, type TwilioTransport } from '../src/providers/twilio.js';
import { createChannel, listChannels, setChannelLive } from '../src/domain/channels.js';
import { queueOutbound } from '../src/domain/messaging.js';
import { changeConsent } from '../src/domain/contacts.js';

const AUTH = 'test-auth-token-0123456789abcdef'; const MG = 'MG' + 'a1'.repeat(16); const US = '+12625876891'; const ME = '+12624903789'; const BASE = 'https://relay.example.com';
const HOOK = `${BASE}/webhooks/sms/twilio`;
const saved = { ...config.twilio, publicBaseUrl: config.publicBaseUrl }; const realTransport = twilioHttp.transport;
let s: Seeded; let owner: ReturnType<typeof actor>; let app: Awaited<ReturnType<typeof buildApp>>;
let calls: { url: string; method: string; headers: Record<string, string>; form: URLSearchParams }[]; let replies: ({ status: number; text: string } | Error)[];

beforeEach(async () => {
  s = await resetDb(); owner = { ...actor(s, 'owner', 'owner'), name: 'Owner' };
  Object.assign(config.twilio, { accountSid: 'AC' + 'b2'.repeat(16), apiKeySid: 'SK' + 'c3'.repeat(16), apiKeySecret: 'key-secret', authToken: AUTH, apiBase: 'https://api.twilio.test' }); config.publicBaseUrl = BASE;
  calls = []; replies = [];
  const t: TwilioTransport = async (url, init) => { calls.push({ url, method: init.method, headers: init.headers, form: new URLSearchParams(init.body) }); const r = replies.shift() ?? { status: 201, text: JSON.stringify({ sid: `SM${'d4'.repeat(16)}`, status: 'accepted' }) }; if (r instanceof Error) throw r; return r; };
  twilioHttp.transport = t; registerProvider(twilioProvider); app = await buildApp();
});
afterEach(async () => { Object.assign(config.twilio, saved); config.publicBaseUrl = saved.publicBaseUrl; twilioHttp.transport = realTransport; await app.close(); });
afterAll(() => pool.end());

const post = (params: Record<string, string>, opts: { sign?: boolean; token?: string; url?: string; headers?: Record<string, string> } = {}) => {
  const body = new URLSearchParams(params).toString();
  const sig = opts.sign === false ? {} : { 'x-twilio-signature': twilio.getExpectedTwilioSignature(opts.token ?? AUTH, opts.url ?? HOOK, params) };
  return app.inject({ method: 'POST', url: '/webhooks/sms/twilio', headers: { 'content-type': 'application/x-www-form-urlencoded', ...sig, ...(opts.headers ?? {}) }, payload: body });
};
const inboundForm = (sid: string, body: string, from = ME, extra: Record<string, string> = {}) => ({ MessageSid: sid, AccountSid: config.twilio.accountSid, From: from, To: US, Body: body, NumMedia: '0', SmsStatus: 'received', ...extra });
const newChannel = async (withService = true) => createChannel(owner, { provider: 'twilio', address: US, ...(withService ? { messagingServiceSid: MG } : {}) });
const n = async (sql: string, p: unknown[] = []) => Number((await pool.query(sql, p)).rows[0].n);
/** A conversation on the Twilio channel, created the real way: by an inbound webhook. */
async function convo(from = ME) { await post(inboundForm(`SM${Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32)}`, 'hello', from)); return (await pool.query(`SELECT c.id, c.contact_id FROM conversations c JOIN channels ch ON ch.id=c.channel_id WHERE ch.provider='twilio' ORDER BY c.created_at DESC LIMIT 1`)).rows[0]; }
const send = (conversationId: string, body: string, key: string) => queueOutbound({ workspaceId: s.workspaceId, conversationId, body, senderType: 'staff', senderUserId: owner.userId, idempotencyKey: key });
const goLive = async (id: string, allowlist = [ME]) => setChannelLive(owner, id, { enabled: true, allowlist, confirm: 'ENABLE LIVE TEXTING' });

describe('signature verification matches the official Twilio SDK', () => {
  const cases: [string, Record<string, string>][] = [
    [HOOK, { MessageSid: 'SM1', Body: 'hello world', From: '+14145550101' }],
    [HOOK, { Body: 'Ünïcode 👍 & symbols=+%', From: '+1', MessageSid: 'SMx', To: '+2' }],
    [`${BASE}/webhooks/sms/twilio?x=1&y=a%20b`, { B: '2', a: '1', Z: '' }],
    [`${BASE}:8443/webhooks/sms/twilio`, { MessageSid: 'SM1' }],
  ];
  it.each(cases)('same signature as getExpectedTwilioSignature for %s', (url, params) => {
    expect(twilioSignature(AUTH, url, params)).toBe(twilio.getExpectedTwilioSignature(AUTH, url, params));
    expect(() => verifyTwilioSignature(AUTH, twilio.getExpectedTwilioSignature(AUTH, url, params), url, params)).not.toThrow();
    expect(twilio.validateRequest(AUTH, twilioSignature(AUTH, url, params), url, params)).toBe(true);   // and the SDK accepts ours
  });
  it('repeated parameters are signed like the SDK does', () => { const url = HOOK; const arr = { To: ['+1', '+2'], MessageSid: 'SM1' }; expect(twilioSignature(AUTH, url, arr)).toBe(twilio.getExpectedTwilioSignature(AUTH, url, arr as never)); });
  it('accepts the same URL spelled with or without the default port, and nothing else', () => {
    const p = { MessageSid: 'SM1' }; const withPort = `${BASE}:443/webhooks/sms/twilio`;
    expect(() => verifyTwilioSignature(AUTH, twilio.getExpectedTwilioSignature(AUTH, withPort, p), HOOK, p)).not.toThrow();
    expect(() => verifyTwilioSignature(AUTH, twilio.getExpectedTwilioSignature(AUTH, HOOK, p), withPort, p)).not.toThrow();
    expect(() => verifyTwilioSignature(AUTH, twilio.getExpectedTwilioSignature(AUTH, `${BASE}:8443/x`, p), `${BASE}:443/x`, p)).toThrow(/bad signature/);
  });
  it('rejects a tampered body, another URL, another token, a missing header, and an unconfigured token', () => {
    const p = { MessageSid: 'SM1', Body: 'hi' }; const good = twilio.getExpectedTwilioSignature(AUTH, HOOK, p);
    expect(() => verifyTwilioSignature(AUTH, good, HOOK, { ...p, Body: 'hi!' })).toThrow(/bad signature/);
    expect(() => verifyTwilioSignature(AUTH, good, `${BASE}/webhooks/sms/other`, p)).toThrow(/bad signature/);
    expect(() => verifyTwilioSignature('other-token', good, HOOK, p)).toThrow(/bad signature/);
    expect(() => verifyTwilioSignature(AUTH, undefined, HOOK, p)).toThrow(/missing signature/);
    expect(() => verifyTwilioSignature('', good, HOOK, p)).toThrow(/not configured/);
  });
});

describe('status mapping', () => {
  it.each([['accepted', 'provider_accepted'], ['queued', 'provider_accepted'], ['sending', 'provider_accepted'], ['sent', 'provider_accepted'], ['delivered', 'delivered'], ['undelivered', 'failed'], ['failed', 'failed'], ['canceled', 'failed'], ['received', null], ['receiving', null], ['something_new', null]])('%s → %s', (a, b) => { expect(mapStatus(a)).toBe(b); });
  it('"sent" is never reported as delivered (the carrier accepting is not delivery)', () => { expect(mapStatus('sent')).not.toBe('delivered'); });
});

describe('sending: request shape and honest outcomes', () => {
  const req = { from: US, to: ME, body: 'Hello', idempotencyKey: 'k1', channelConfig: { messagingServiceSid: MG, statusCallbackUrl: HOOK } };
  it('sends a form-encoded Create Message to the documented endpoint with the registered Messaging Service and a status callback', async () => {
    const r = await twilioProvider.send({ ...req, media: [{ url: 'https://files.example.com/a.jpg', contentType: 'image/jpeg' }] });
    expect(r).toEqual({ kind: 'accepted', providerMessageId: `SM${'d4'.repeat(16)}` });
    const c = calls[0]; expect(c.url).toBe(`https://api.twilio.test/2010-04-01/Accounts/${config.twilio.accountSid}/Messages.json`); expect(c.method).toBe('POST');
    expect(c.headers['content-type']).toBe('application/x-www-form-urlencoded'); expect(c.headers.authorization).toBe(`Basic ${Buffer.from(`${config.twilio.apiKeySid}:key-secret`).toString('base64')}`);
    expect(Object.fromEntries(c.form.entries())).toMatchObject({ To: ME, Body: 'Hello', MessagingServiceSid: MG, StatusCallback: HOOK, MediaUrl: 'https://files.example.com/a.jpg' }); expect(c.form.has('From')).toBe(false);
  });
  it('uses From when the channel has no Messaging Service, and omits StatusCallback when there is no public address', async () => {
    await twilioProvider.send({ ...req, channelConfig: {} }); expect(calls[0].form.get('From')).toBe(US); expect(calls[0].form.has('MessagingServiceSid')).toBe(false); expect(calls[0].form.has('StatusCallback')).toBe(false);
  });
  it('4xx from Twilio is a definitive rejection with the reason (credentials issues say so)', async () => {
    replies.push({ status: 400, text: JSON.stringify({ code: 21211, message: "Invalid 'To' Phone Number" }) }); expect(await twilioProvider.send(req)).toMatchObject({ kind: 'rejected', error: expect.stringContaining("Invalid 'To' Phone Number") });
    replies.push({ status: 401, text: JSON.stringify({ code: 20003, message: 'Authenticate' }) }); expect(await twilioProvider.send(req)).toMatchObject({ kind: 'rejected', error: expect.stringMatching(/credentials or permissions \(401/) });
  });
  it('anything that may have reached Twilio is AMBIGUOUS, never "not sent" and never accepted: 5xx, 429, network error, timeout, 2xx without an id, junk', async () => {
    for (const r of [{ status: 500, text: '{}' }, { status: 503, text: 'unavailable' }, { status: 429, text: '{}' }, { status: 201, text: '{}' }, { status: 200, text: '<html>' }, new Error('socket hang up'), new DOMException('timed out', 'TimeoutError')] as const) {
      replies.push(r as never); const o = await twilioProvider.send(req); expect(o.kind, JSON.stringify(r)).toBe('ambiguous');
    }
  });
  it('missing credentials never reach the network', async () => {
    config.twilio.apiKeySecret = ''; expect(await twilioProvider.send(req)).toMatchObject({ kind: 'rejected', error: expect.stringContaining('not configured') }); expect(calls).toHaveLength(0);
  });
});

describe('webhooks', () => {
  it('rejects unsigned, wrongly signed and wrong-URL requests without creating anything', async () => {
    await newChannel(); const p = inboundForm('SM' + '1'.repeat(32), 'hi');
    for (const r of [await post(p, { sign: false }), await post(p, { token: 'wrong-token' }), await post(p, { url: `${BASE}/webhooks/sms/other` })]) expect(r.statusCode).toBe(401);
    expect(await n('SELECT count(*) AS n FROM messages')).toBe(0); expect(await n('SELECT count(*) AS n FROM contacts')).toBe(0);
  });
  it('a signed inbound text creates the contact, conversation and message, and is answered with an empty TwiML response', async () => {
    await newChannel(); const r = await post(inboundForm('SM' + '2'.repeat(32), 'Is the pontoon still available?'));
    expect(r.statusCode).toBe(200); expect(r.headers['content-type']).toMatch(/text\/xml/); expect(r.body).toBe('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    const m = (await pool.query(`SELECT m.body, m.direction, m.provider, m.provider_message_id, c.status FROM messages m JOIN conversations c ON c.id=m.conversation_id`)).rows[0];
    expect(m).toMatchObject({ body: 'Is the pontoon still available?', direction: 'inbound', provider: 'twilio', provider_message_id: 'SM' + '2'.repeat(32), status: 'open' });
    expect((await pool.query(`SELECT i.normalized FROM contact_identities i`)).rows[0].normalized).toBe(ME);
  });
  it('a retried webhook is a no-op (same MessageSid)', async () => {
    await newChannel(); const p = inboundForm('SM' + '3'.repeat(32), 'once'); await post(p); await post(p); await post(p);
    expect(await n('SELECT count(*) AS n FROM messages')).toBe(1);
  });
  it('picture messages keep their content types and URLs (not fetched, and the timeline says so)', async () => {
    await newChannel(); await post(inboundForm('SM' + '4'.repeat(32), 'photo', ME, { NumMedia: '1', MediaUrl0: 'https://api.twilio.com/media/ME1', MediaContentType0: 'image/jpeg' }));
    expect(await n(`SELECT count(*) AS n FROM timeline_events WHERE summary LIKE 'Inbound attachment not fetched%'`)).toBe(1);
  });
  it('STOP arrives like any message, opts the customer out, and Relay does not send a second confirmation (Twilio handles it)', async () => {
    const ch = await newChannel(); await goLive(ch.id); await post(inboundForm('SM' + '5'.repeat(32), 'STOP')); await drain();
    expect((await pool.query('SELECT sms_opted_out FROM contacts')).rows[0].sms_opted_out).toBe(true); expect(calls).toHaveLength(0);
    expect(await n(`SELECT count(*) AS n FROM messages WHERE direction='outbound'`)).toBe(0);
  });
  it('unknown destination numbers fail loudly so Twilio can retry, and unreadable payloads are 400s', async () => {
    const bad = await post({ ...inboundForm('SM' + '6'.repeat(32), 'x'), To: '+15555550100' }); expect(bad.statusCode).toBeGreaterThanOrEqual(500);
    await newChannel(); const junk = await post({ MessageSid: 'SM' + '7'.repeat(32), Foo: 'bar' }); expect(junk.statusCode).toBe(400);
  });
  it('status callbacks advance a sent message, ignore unknown statuses, and out-of-order or repeated callbacks never regress it', async () => {
    const ch = await newChannel(); await goLive(ch.id); const c = await convo(); const r = await send(c.id, 'Hello', 'tw-1'); expect(r.ok).toBe(true); await drain();
    const sid = `SM${'d4'.repeat(16)}`; const st = async () => (await pool.query('SELECT status, status_detail FROM messages WHERE direction=$1', ['outbound'])).rows[0];
    expect((await st()).status).toBe('provider_accepted');
    await post({ MessageSid: sid, MessageStatus: 'delivered', AccountSid: config.twilio.accountSid, From: US, To: ME }); expect((await st()).status).toBe('delivered');
    await post({ MessageSid: sid, MessageStatus: 'sent', AccountSid: config.twilio.accountSid, From: US, To: ME }); expect((await st()).status).toBe('delivered');   // arrived late
    await post({ MessageSid: sid, MessageStatus: 'delivered', AccountSid: config.twilio.accountSid, From: US, To: ME });
    expect((await post({ MessageSid: sid, MessageStatus: 'receiving' })).statusCode).toBe(200);
  });
  it('an undelivered report marks the message failed with Twilio’s code as detail', async () => {
    const ch = await newChannel(); await goLive(ch.id); const c = await convo(); await send(c.id, 'Hello', 'tw-2'); await drain();
    await post({ MessageSid: `SM${'d4'.repeat(16)}`, MessageStatus: 'undelivered', ErrorCode: '30007' });
    expect((await pool.query(`SELECT status, status_detail FROM messages WHERE direction='outbound'`)).rows[0]).toMatchObject({ status: 'failed', status_detail: expect.stringContaining('30007') });
  });
});

describe('channels and the live gate', () => {
  it('only the owner can create channels or enable live sending; admins cannot', async () => {
    const admin = { ...owner, role: 'admin' as const };
    await expect(createChannel(admin, { provider: 'twilio', address: US })).rejects.toThrow(/only the owner/);
    const ch = await newChannel(); await expect(setChannelLive(admin, ch.id, { enabled: true, allowlist: [ME], confirm: 'ENABLE LIVE TEXTING' })).rejects.toThrow(/only the owner/);
  });
  it('a new channel starts OFF with an empty allowlist; nothing can be sent until it is enabled', async () => {
    const ch = await newChannel(); const row = (await pool.query('SELECT is_live_enabled, live_allowlist, provider_config, provider_auto_replies FROM channels WHERE id=$1', [ch.id])).rows[0];
    expect(row).toMatchObject({ is_live_enabled: false, live_allowlist: [], provider_auto_replies: true }); expect(row.provider_config).toMatchObject({ messagingServiceSid: MG, statusCallbackUrl: HOOK });
    const c = await convo(); await send(c.id, 'Hello', 'gate-1'); await drain();
    expect(calls).toHaveLength(0); expect((await pool.query(`SELECT status, status_detail FROM messages WHERE direction='outbound'`)).rows[0]).toMatchObject({ status: 'failed', status_detail: expect.stringContaining('live sending not enabled') });
  });
  it('enabling needs the typed phrase and an allowlist; bad numbers and unconfigured providers are refused', async () => {
    const ch = await newChannel();
    await expect(setChannelLive(owner, ch.id, { enabled: true, allowlist: [ME] })).rejects.toThrow(/confirmation required/);
    await expect(setChannelLive(owner, ch.id, { enabled: true, confirm: 'ENABLE LIVE TEXTING' })).rejects.toThrow(/allowlist is required/);
    await expect(setChannelLive(owner, ch.id, { enabled: true, allowlist: ['123'], confirm: 'ENABLE LIVE TEXTING' })).rejects.toThrow(/invalid phone/);
    await pool.query(`UPDATE channels SET provider='ghost' WHERE id=$1`, [ch.id]);   // a provider with no adapter registered on this server
    await expect(setChannelLive(owner, ch.id, { enabled: true, allowlist: [ME], confirm: 'ENABLE LIVE TEXTING' })).rejects.toThrow(/not configured on this server/);
    await pool.query(`UPDATE channels SET provider='twilio' WHERE id=$1`, [ch.id]);
    await expect(setChannelLive(owner, ch.id, { enabled: true, allowlist: [ME], confirm: 'ENABLE LIVE TEXTING' })).resolves.toMatchObject({ live: true });
    expect(await n(`SELECT count(*) AS n FROM audit_events WHERE action='channel.live.enable'`)).toBe(1);
  });
  it('new conversations use the demo channel until a real channel is switched on, then the real one', async () => {
    const { createContact, openConversationFor } = await import('../src/domain/contacts.js');
    const ch = await newChannel(); const c1 = await createContact(owner, { firstName: 'A', phone: '(414) 555-0123' });
    const kind = async (conv: string) => (await pool.query('SELECT ch.provider FROM conversations c JOIN channels ch ON ch.id=c.channel_id WHERE c.id=$1', [conv])).rows[0].provider;
    expect(await kind(await openConversationFor(owner, c1))).toBe('simulator');   // live is OFF: a real channel is never picked
    await goLive(ch.id); const c2 = await createContact(owner, { firstName: 'B', phone: '(414) 555-0124' });
    expect(await kind(await openConversationFor(owner, c2))).toBe('twilio');
  });
  it('the demo channel can never be made live', async () => {
    const sim = (await pool.query(`SELECT id FROM channels WHERE is_simulated`)).rows[0].id; await expect(setChannelLive(owner, sim, { enabled: true, allowlist: [ME], confirm: 'ENABLE LIVE TEXTING' })).rejects.toThrow(/always simulated/);
  });
  it('test mode: a live channel texts allowlisted numbers only; everyone else is suppressed before Twilio is called', async () => {
    const ch = await newChannel(); await goLive(ch.id, [ME]); const mine = await convo(ME); const other = await convo('+14145550199');
    await send(other.id, 'Should not go', 'tm-1'); await drain(); expect(calls).toHaveLength(0);
    expect((await pool.query(`SELECT status, status_detail FROM messages WHERE direction='outbound'`)).rows[0]).toMatchObject({ status: 'suppressed', status_detail: 'not_on_test_allowlist' });
    await send(mine.id, 'Goes out', 'tm-2'); await drain(); expect(calls).toHaveLength(1); expect(calls[0].form.get('To')).toBe(ME); expect(calls[0].form.get('Body')).toBe('Goes out');
  });
  it('the same send goes out exactly once even if the worker runs repeatedly, and an ambiguous outcome is never retried', async () => {
    const ch = await newChannel(); await goLive(ch.id); const c = await convo(); await send(c.id, 'One', 'once-1'); await send(c.id, 'One', 'once-1'); await drain(); await drain(); expect(calls).toHaveLength(1);
    replies.push(new Error('socket hang up')); await send(c.id, 'Two', 'once-2'); await drain(); await drain(); await drain();
    expect(calls).toHaveLength(2); expect((await pool.query(`SELECT status, status_detail FROM messages WHERE body='Two'`)).rows[0]).toMatchObject({ status: 'unknown', status_detail: expect.stringContaining('may or may not') });
  });
  it('Twilio’s definitive refusal is shown as failed with the reason', async () => {
    const ch = await newChannel(); await goLive(ch.id); const c = await convo(); replies.push({ status: 400, text: JSON.stringify({ code: 21610, message: 'Attempt to send to unsubscribed recipient' }) }); await send(c.id, 'Hi', 'ref-1'); await drain();
    expect((await pool.query(`SELECT status, status_detail FROM messages WHERE direction='outbound'`)).rows[0]).toMatchObject({ status: 'failed', status_detail: expect.stringContaining('unsubscribed') });
  });
  it('Relay’s own consent checks still come first: an opted-out customer is never sent to Twilio', async () => {
    const ch = await newChannel(); await goLive(ch.id); const c = await convo(); await changeConsent(owner, c.contact_id, 'sms_stop', 'asked');
    const r = await send(c.id, 'Hi', 'consent-1'); expect(r).toMatchObject({ ok: false, reason: 'sms_opted_out' }); await drain(); expect(calls).toHaveLength(0);
  });
  it('disabling live stops queued messages immediately', async () => {
    const ch = await newChannel(); await goLive(ch.id); const c = await convo(); await send(c.id, 'Queued', 'dis-1');
    await setChannelLive(owner, ch.id, { enabled: false }); await drain(); expect(calls).toHaveLength(0);
    expect((await pool.query(`SELECT status, status_detail FROM messages WHERE direction='outbound'`)).rows[0]).toMatchObject({ status: 'suppressed', status_detail: 'channel_live_disabled' });
  });
  it('listing shows the webhook address to paste into Twilio, and whether it is public', async () => {
    await newChannel(); const l = (await listChannels(owner)).find((x) => x.provider === 'twilio')!; expect(l.webhookUrl).toBe(HOOK); expect(l.webhookPublic).toBe(true); expect(l.providerReady).toBe(true);
    config.publicBaseUrl = 'http://localhost:4000'; expect((await listChannels(owner)).find((x) => x.provider === 'twilio')!.webhookPublic).toBe(false);
  });
  it('a channel created without a public address does not ask Twilio for status callbacks', async () => {
    config.publicBaseUrl = 'http://localhost:4000'; const ch = await createChannel(owner, { provider: 'twilio', address: US });
    expect((await pool.query('SELECT provider_config FROM channels WHERE id=$1', [ch.id])).rows[0].provider_config).toEqual({});
  });
});
