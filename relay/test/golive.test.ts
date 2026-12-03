import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { config } from '../src/config.js';
import { actor, resetDb, type Seeded } from './helpers.js';
import { goLiveChecks, type Check } from '../src/domain/golive.js';
import { createChannel } from '../src/domain/channels.js';
import { registerProvider } from '../src/providers/sms.js';
import { twilioHttp, twilioProvider, type TwilioTransport } from '../src/providers/twilio.js';
import { beat } from '../src/domain/ops.js';
import { buildApp } from '../src/server/app.js';

const BASE = 'https://relay.example.com'; const HOOK = `${BASE}/webhooks/sms/twilio`; const US = '+12625876891'; const MG = 'MG' + 'a1'.repeat(16);
const saved = { ...config.twilio, publicBaseUrl: config.publicBaseUrl, env: config.env }; const realTransport = twilioHttp.transport;
let s: Seeded; let owner: ReturnType<typeof actor>; let calls: { url: string; method: string; body: string }[]; let smsUrl: string | null; let acctStatus: number;
beforeEach(async () => {
  s = await resetDb(); owner = { ...actor(s, 'owner', 'owner'), name: 'Owner' }; calls = []; smsUrl = 'https://sandra.example.org/api/twilio'; acctStatus = 200;
  Object.assign(config.twilio, { accountSid: 'AC' + 'b2'.repeat(16), apiKeySid: 'SK' + 'c3'.repeat(16), apiKeySecret: 's', authToken: 'tok', apiBase: 'https://api.twilio.test' }); config.publicBaseUrl = BASE; registerProvider(twilioProvider);
  const t: TwilioTransport = async (url, init) => { calls.push({ url, method: init.method, body: init.body }); if (url.includes('IncomingPhoneNumbers')) return { status: 200, text: JSON.stringify({ incoming_phone_numbers: [{ phone_number: US, sms_url: smsUrl }] }) }; return acctStatus === 200 ? { status: 200, text: JSON.stringify({ friendly_name: 'My Account', status: 'active' }) } : { status: acctStatus, text: JSON.stringify({ message: 'Authenticate' }) }; };
  twilioHttp.transport = t;
});
afterEach(() => { Object.assign(config.twilio, saved); config.publicBaseUrl = saved.publicBaseUrl; config.env = saved.env; twilioHttp.transport = realTransport; });
afterAll(() => pool.end());
const by = (cs: Check[], k: string) => cs.find((c) => c.key === k)!;

describe('go-live readiness', () => {
  it('a fresh demo/dev install is honestly NOT ready, and says what to do', async () => {
    config.publicBaseUrl = 'http://localhost:4000'; const cs = await goLiveChecks(s.workspaceId);
    expect(by(cs, 'public_address')).toMatchObject({ state: 'todo', fix: expect.stringContaining('PUBLIC_BASE_URL') }); expect(by(cs, 'production_config').state).toBe('todo'); expect(by(cs, 'worker').state).toBe('todo');
    expect(by(cs, 'demo_data').state).toBe('warn'); expect(by(cs, 'twilio_channel')).toMatchObject({ state: 'todo' }); expect(by(cs, 'backup').state).toBe('warn');
  });
  it('local checks make no calls to Twilio; the Twilio checks run only on request and are read-only (GET only, no body)', async () => {
    await createChannel(owner, { provider: 'twilio', address: US, messagingServiceSid: MG }); await goLiveChecks(s.workspaceId); expect(calls).toHaveLength(0);
    expect(by(await goLiveChecks(s.workspaceId), 'twilio_points_here').state).toBe('unknown');
    await goLiveChecks(s.workspaceId, { twilio: true }); expect(calls.length).toBeGreaterThan(0); for (const c of calls) { expect(c.method).toBe('GET'); expect(c.body).toBe(''); }
  });
  it('tells you where the number’s incoming texts go TODAY (host only) and what changing it would take away', async () => {
    await createChannel(owner, { provider: 'twilio', address: US }); const c = by(await goLiveChecks(s.workspaceId, { twilio: true }), 'twilio_points_here');
    expect(c.state).toBe('todo'); expect(c.detail).toContain('sandra.example.org'); expect(c.detail).not.toContain('/api/twilio'); expect(c.fix).toContain(HOOK); expect(c.fix).toContain('takes them away from sandra.example.org');
  });
  it('turns green when the number points at Relay’s webhook', async () => {
    await createChannel(owner, { provider: 'twilio', address: US }); smsUrl = HOOK; const cs = await goLiveChecks(s.workspaceId, { twilio: true });
    expect(by(cs, 'twilio_points_here').state).toBe('ok'); expect(by(cs, 'twilio_account').state).toBe('ok');
  });
  it('a rejected key or a missing number is reported, not hidden', async () => {
    await createChannel(owner, { provider: 'twilio', address: US }); acctStatus = 401; expect(by(await goLiveChecks(s.workspaceId, { twilio: true }), 'twilio_account')).toMatchObject({ state: 'todo', detail: expect.stringContaining('401') });
    config.twilio.apiKeySecret = ''; expect(by(await goLiveChecks(s.workspaceId, { twilio: true }), 'twilio_points_here').state).toBe('unknown');
  });
  it('missing auth token is a blocking item (every inbound text would be rejected)', async () => {
    config.twilio.authToken = ''; const c = by(await goLiveChecks(s.workspaceId), 'twilio_token'); expect(c.state).toBe('todo'); expect(c.detail).toContain('rejected');
  });
  it('a worker heartbeat turns the worker check green; live state is reported plainly', async () => {
    await beat(1); const ch = await createChannel(owner, { provider: 'twilio', address: US }); let cs = await goLiveChecks(s.workspaceId);
    expect(by(cs, 'worker').state).toBe('ok'); expect(by(cs, 'live_state').detail).toContain('OFF');
    await pool.query(`UPDATE channels SET is_live_enabled=true, live_allowlist=ARRAY['+12624903789'] WHERE id=$1`, [ch.id]); cs = await goLiveChecks(s.workspaceId); expect(by(cs, 'live_state').detail).toContain('test mode');
    await pool.query(`UPDATE channels SET live_allowlist=NULL WHERE id=$1`, [ch.id]); expect(by(await goLiveChecks(s.workspaceId), 'live_state').detail).toContain('ANY recipient');
  });
  it('the API is admin-only and the Twilio calls happen only with ?twilio=1', async () => {
    const app = await buildApp(); const login = async (email: string) => String((await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-relay-csrf': '1' }, payload: { email, password: 'test-password-123' } })).headers['set-cookie']).split(';')[0];
    const o = await login('owner@demo.relay.test'); const sam = await login('sam@demo.relay.test'); await createChannel(owner, { provider: 'twilio', address: US });
    expect((await app.inject({ method: 'GET', url: '/api/admin/go-live', headers: { cookie: sam } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/admin/go-live', headers: { cookie: o } })).statusCode).toBe(200); expect(calls).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: '/api/admin/go-live?twilio=1', headers: { cookie: o } })).statusCode).toBe(200); expect(calls.length).toBeGreaterThan(0);
    await app.close();
  });
});
