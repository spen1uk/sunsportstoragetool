import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { pool } from '../src/db/pool.js';
import { config } from '../src/config.js';
import { actor, drain, inbound, resetDb, type Seeded } from './helpers.js';
import { beat } from '../src/domain/presence.js';
import { categoryOf, inQuietHours, isAllowedEndpoint, pushTransport, setPushPrefs, subscribePush, sendTestPush, type PushSub } from '../src/domain/push.js';
import { pushStatus } from '../src/domain/push.js';
import { buildApp } from '../src/server/app.js';
import { HttpError } from '../src/domain/authz.js';

let s: Seeded; let owner: ReturnType<typeof actor>; let sam: ReturnType<typeof actor>;
const sent: Array<{ sub: PushSub; payload: any }> = []; let failWith: { statusCode: number } | null = null;
const realSend = pushTransport.send;
const keys = (n: string) => ({ p256dh: `p256dh-key-${n}-0123456789`, auth: `auth-secret-${n}-0123456789` });
const ep = (n: string) => `https://fcm.googleapis.com/fcm/send/${n}`;
const orig = { ...config.vapid };

beforeEach(async () => {
  s = await resetDb(); owner = actor(s, 'owner', 'owner'); sam = actor(s, 'sam', 'staff', ['sales']); sent.length = 0; failWith = null;
  const k = generateVAPIDKeys(); config.vapid.publicKey = k.publicKey; config.vapid.privateKey = k.privateKey; config.vapid.subject = 'mailto:test@example.test';
  pushTransport.send = async (sub, payload) => { if (failWith) throw Object.assign(new Error('push failed'), failWith); sent.push({ sub, payload: JSON.parse(payload) }); };
});
afterEach(() => { Object.assign(config.vapid, orig); pushTransport.send = realSend; });
afterAll(() => pool.end());

describe('endpoint allow-list (SSRF guard)', () => {
  it.each([[ep('abc'), true], ['https://updates.push.services.mozilla.com/wpush/v2/x', true], ['https://web.push.apple.com/x', true], ['https://wns2.notify.windows.com/x', true],
    ['http://fcm.googleapis.com/x', false], ['https://localhost/x', false], ['https://169.254.169.254/latest', false], ['https://evil.example.com/x', false],
    ['https://fcm.googleapis.com.evil.com/x', false], ['https://fcm.googleapis.com:8443/x', false], ['https://user:pw@fcm.googleapis.com/x', false], ['not a url', false]])('%s → %s', (u, ok) => expect(isAllowedEndpoint(u as string)).toBe(ok));
  it('subscribe refuses a disallowed endpoint', async () => { await expect(subscribePush(owner, { endpoint: 'https://internal.local/x', keys: keys('a') })).rejects.toThrow(/unrecognised/); });
});

describe('web push delivery', () => {
  it('is fully off without keys: no jobs, subscribe refused', async () => {
    Object.assign(config.vapid, { publicKey: '', privateKey: '', subject: '' });
    await inbound('(414) 555-0101', 'hello');
    expect((await pool.query(`SELECT count(*)::int n FROM jobs WHERE kind='web_push'`)).rows[0].n).toBe(0);
    await expect(subscribePush(owner, { endpoint: ep('a'), keys: keys('a') })).rejects.toBeInstanceOf(HttpError);
  });
  it('notifies only the recipient, generic text by default, deep-link to the conversation', async () => {
    await subscribePush(owner, { endpoint: ep('owner-phone'), keys: keys('o') }); await subscribePush(sam, { endpoint: ep('sam-phone'), keys: keys('s') });
    await inbound('(414) 555-0101', 'My card number is 4111 secret');
    await drain();
    expect(sent).toHaveLength(1); expect(sent[0].sub.endpoint).toBe(ep('owner-phone'));   // unassigned + no department → owners/admins only
    expect(sent[0].payload.title).toMatch(/^New text from/); expect(sent[0].payload.body).toBe('Open Relay to read it.');
    expect(JSON.stringify(sent[0].payload)).not.toContain('4111');
    const conv = (await pool.query('SELECT id FROM conversations')).rows[0].id; expect(sent[0].payload.conversationId).toBe(conv);
  });
  it('includes a short preview only when the person turned it on', async () => {
    await subscribePush(owner, { endpoint: ep('o'), keys: keys('o') }); await setPushPrefs(owner, { showPreview: true });
    await inbound('(414) 555-0101', 'Is the Sea Ray still available? ' + 'x'.repeat(300)); await drain();
    expect(sent[0].payload.body.startsWith('Is the Sea Ray still available?')).toBe(true); expect(sent[0].payload.body.length).toBeLessThanOrEqual(100);
  });
  it('skips the push when the person is already looking at that conversation', async () => {
    await subscribePush(owner, { endpoint: ep('o'), keys: keys('o') });
    await inbound('(414) 555-0101', 'first'); await drain(); sent.length = 0;
    const conv = (await pool.query('SELECT id FROM conversations')).rows[0].id; await beat({ ...owner, name: 'Owner' } as any, conv);
    await inbound('(414) 555-0101', 'second'); await drain(); expect(sent).toHaveLength(0);
    expect((await pool.query(`SELECT count(*)::int n FROM notifications`)).rows[0].n).toBeGreaterThan(1);   // the in-app notification still exists
  });
  it('removes a device the browser says is gone (410) but only counts transient failures, dropping after 10', async () => {
    await subscribePush(owner, { endpoint: ep('gone'), keys: keys('g') });
    failWith = { statusCode: 410 }; await inbound('(414) 555-0101', 'a'); await drain();
    expect((await pool.query('SELECT count(*)::int n FROM push_subscriptions')).rows[0].n).toBe(0);
    await subscribePush(owner, { endpoint: ep('flaky'), keys: keys('f') }); failWith = { statusCode: 503 };
    await inbound('(414) 555-0102', 'b'); await drain();
    expect((await pool.query('SELECT failure_count FROM push_subscriptions')).rows[0].failure_count).toBe(1);
    await pool.query('UPDATE push_subscriptions SET failure_count=9'); await inbound('(414) 555-0103', 'c'); await drain();
    expect((await pool.query('SELECT count(*)::int n FROM push_subscriptions')).rows[0].n).toBe(0);
  });
  it('a push failure never breaks receiving the text', async () => {
    await subscribePush(owner, { endpoint: ep('o'), keys: keys('o') }); failWith = { statusCode: 500 };
    await inbound('(414) 555-0101', 'still arrives'); await drain();
    expect((await pool.query(`SELECT count(*)::int n FROM messages WHERE body='still arrives'`)).rows[0].n).toBe(1);
  });
  it('re-subscribing the same device as another person moves it', async () => {
    await subscribePush(owner, { endpoint: ep('shared'), keys: keys('1') }); await subscribePush(sam, { endpoint: ep('shared'), keys: keys('2') });
    const r = await pool.query('SELECT user_id FROM push_subscriptions'); expect(r.rows).toEqual([{ user_id: s.users.sam }]);
  });
  it('test push needs a device', async () => {
    await expect(sendTestPush(owner)).rejects.toThrow(/no device/);
    await subscribePush(owner, { endpoint: ep('o'), keys: keys('o') }); expect((await sendTestPush(owner)).sent).toBe(1); expect(sent[0].payload.title).toMatch(/test/i);
  });
});

describe('push HTTP API', () => {
  it('status, subscribe, prefs, unsubscribe require login and work end to end', async () => {
    const app = await buildApp();
    expect((await app.inject({ method: 'GET', url: '/api/push/status' })).statusCode).toBe(401);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-relay-csrf': '1' }, payload: { email: 'owner@demo.relay.test', password: 'test-password-123' } });
    const h = { cookie: String(login.headers['set-cookie']).split(';')[0], 'x-relay-csrf': '1' };
    const st = (await app.inject({ method: 'GET', url: '/api/push/status', headers: h })).json(); expect(st.configured).toBe(true); expect(st.publicKey).toBe(config.vapid.publicKey); expect(st.devices).toBe(0);
    expect((await app.inject({ method: 'POST', url: '/api/push/subscribe', headers: h, payload: { endpoint: 'http://bad', keys: keys('x') } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/push/subscribe', headers: h, payload: { endpoint: ep('web'), keys: keys('x') } })).json().devices).toBe(1);
    expect((await app.inject({ method: 'PUT', url: '/api/push/prefs', headers: h, payload: { showPreview: true } })).json().showPreview).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/api/push/unsubscribe', headers: h, payload: { endpoint: ep('web') } })).json().devices).toBe(0);
    await app.close();
  });
});

describe('muting and quiet hours', () => {
  it.each([['22:00', '07:00', '23:30', true], ['22:00', '07:00', '06:59', true], ['22:00', '07:00', '07:00', false], ['22:00', '07:00', '12:00', false],
    ['09:00', '17:00', '09:00', true], ['09:00', '17:00', '17:00', false], ['09:00', '09:00', '09:00', false]])('quiet %s-%s at %s → %s', (st, en, now, want) => expect(inQuietHours(now as string, st as string, en as string)).toBe(want));
  it('no window means never quiet', () => { expect(inQuietHours('03:00', null, null)).toBe(false); expect(inQuietHours('03:00', '22:00', null)).toBe(false); });
  it('every known notification type has a category; unknown types are "system"', () => {
    expect(categoryOf('inbound_message')).toBe('texts'); expect(categoryOf('mention')).toBe('mentions'); expect(categoryOf('task_assigned')).toBe('assigned'); expect(categoryOf('payment')).toBe('system'); expect(categoryOf('whatever')).toBe('system');
  });
  it('a muted category sends no push but the in-app notification still exists', async () => {
    await subscribePush(owner, { endpoint: ep('o'), keys: keys('o') }); await setPushPrefs(owner, { muted: ['texts'] });
    await inbound('(414) 555-0101', 'hi'); await drain(); expect(sent).toHaveLength(0);
    expect((await pool.query(`SELECT count(*)::int n FROM notifications WHERE user_id=$1`, [s.users.owner])).rows[0].n).toBe(1);
    await setPushPrefs(owner, { muted: [] }); await inbound('(414) 555-0102', 'again'); await drain(); expect(sent).toHaveLength(1);
  });
  it('quiet hours around "now" (workspace time) suppress pushes; a window elsewhere does not', async () => {
    await subscribePush(owner, { endpoint: ep('o'), keys: keys('o') });
    const w = (await pool.query(`SELECT to_char(now() AT TIME ZONE timezone - interval '1 hour','HH24:MI') AS a, to_char(now() AT TIME ZONE timezone + interval '1 hour','HH24:MI') AS b,
      to_char(now() AT TIME ZONE timezone + interval '3 hours','HH24:MI') AS c, to_char(now() AT TIME ZONE timezone + interval '5 hours','HH24:MI') AS d FROM workspaces`)).rows[0];
    await setPushPrefs(owner, { quietStart: w.a, quietEnd: w.b }); await inbound('(414) 555-0101', 'quiet'); await drain(); expect(sent).toHaveLength(0);
    await setPushPrefs(owner, { quietStart: w.c, quietEnd: w.d }); await inbound('(414) 555-0102', 'loud'); await drain(); expect(sent).toHaveLength(1);
    await setPushPrefs(owner, { quietStart: null, quietEnd: null }); expect((await pushStatus(owner)).quietStart).toBeNull();
  });
  it('rejects bad input: half a window, bad times, unknown categories', async () => {
    await expect(setPushPrefs(owner, { quietStart: '22:00' })).rejects.toThrow(); await expect(setPushPrefs(owner, { quietStart: '25:00', quietEnd: '07:00' })).rejects.toThrow();
    await expect(setPushPrefs(owner, { muted: ['bogus'] })).rejects.toThrow();
  });
  it('partial updates leave other settings alone', async () => {
    await setPushPrefs(owner, { showPreview: true, muted: ['mentions'] }); await setPushPrefs(owner, { quietStart: '22:00', quietEnd: '07:00' });
    const st = await pushStatus(owner); expect([st.showPreview, st.muted, st.quietStart, st.quietEnd]).toEqual([true, ['mentions'], '22:00', '07:00']);
  });
});

describe('real web-push transport (network faked at https.request)', () => {
  const fakeHttps = async (status: number) => {
    const https = (await import('node:https')).default; const { EventEmitter } = await import('node:events'); const seen: any[] = [];
    const orig = https.request;
    (https as any).request = (opts: any, cb: any) => {
      const req: any = new EventEmitter(); const chunks: Buffer[] = [];
      req.write = (b: Buffer) => { chunks.push(Buffer.from(b)); }; req.destroy = () => {}; req.setTimeout = () => {};
      req.end = (b?: Buffer) => { if (b) chunks.push(Buffer.from(b)); seen.push({ opts, body: Buffer.concat(chunks) });
        const res: any = new EventEmitter(); res.statusCode = status; res.headers = {}; setImmediate(() => { cb(res); res.emit('data', Buffer.from('')); res.emit('end'); }); };
      return req;
    };
    return { seen, restore: () => { (https as any).request = orig; } };
  };
  // A real browser subscription has a P-256 public key and a 16-byte auth secret, both base64url.
  const realKeys = async () => { const { createECDH, randomBytes } = await import('node:crypto'); const e = createECDH('prime256v1'); e.generateKeys(); return { p256dh: e.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') }; };
  it('sends an encrypted, VAPID-signed request to the subscription endpoint', async () => {
    const f = await fakeHttps(201); try {
      await realSend({ endpoint: ep('real-device'), keys: await realKeys() }, JSON.stringify({ title: 'Secret customer name', body: 'x' }));
      expect(f.seen).toHaveLength(1); const { opts, body } = f.seen[0];
      expect(opts.hostname).toBe('fcm.googleapis.com'); expect(String(opts.headers.Authorization ?? opts.headers.authorization)).toMatch(/^vapid t=.+, k=.+/);
      expect(opts.headers['Content-Encoding']).toBe('aes128gcm'); expect(String(opts.headers.TTL)).toBe('3600'); expect(opts.headers.Urgency).toBe('high');
      expect(body.length).toBeGreaterThan(50); expect(body.toString('utf8')).not.toContain('Secret customer name');   // encrypted on the wire
    } finally { f.restore(); }
  });
  it('a 410 from the push service surfaces as statusCode 410 (so the device gets removed)', async () => {
    const f = await fakeHttps(410); try {
      await expect(realSend({ endpoint: ep('gone-device'), keys: await realKeys() }, '{}')).rejects.toMatchObject({ statusCode: 410 });
    } finally { f.restore(); }
  });
});
