import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clamavFromEnv, clamavScanner } from '../src/providers/clamav.js';
import { saveMedia, setScanner } from '../src/domain/media.js';
import { pool } from '../src/db/pool.js';
import { resetDb } from './helpers.js';

// A tiny fake clamd: parses the real INSTREAM framing and answers by content, so the client is tested against the documented protocol (not a live ClamAV).
function fakeClamd(reply: (data: Buffer) => string | null) {
  const seen: { command: string; bytes: number }[] = [];
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0); let started = false; let data = Buffer.alloc(0);
    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (!started) { const i = buf.indexOf(0); if (i < 0) return; seen.push({ command: buf.subarray(0, i).toString(), bytes: 0 }); buf = buf.subarray(i + 1); started = true; }
      for (;;) {
        if (buf.length < 4) return; const n = buf.readUInt32BE(0);
        if (n === 0) { seen[seen.length - 1]!.bytes = data.length; const r = reply(data); if (r === null) { sock.destroy(); return; } sock.end(r + '\0'); return; }
        if (buf.length < 4 + n) return; data = Buffer.concat([data, buf.subarray(4, 4 + n)]); buf = buf.subarray(4 + n);
      }
    });
  });
  return new Promise<{ port: number; seen: typeof seen; close: () => void }>((r) => server.listen(0, '127.0.0.1', () => r({ port: (server.address() as net.AddressInfo).port, seen, close: () => server.close() })));
}
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
const EVIL = Buffer.concat([JPEG, Buffer.from('EICAR-TEST')]);
const verdict = (d: Buffer) => (d.includes('EICAR') ? 'stream: Eicar-Test-Signature FOUND' : 'stream: OK');

describe('ClamAV client (against a protocol-faithful fake clamd)', () => {
  it('sends zINSTREAM, framed chunks that reassemble exactly, and reads clean / infected verdicts', async () => {
    const f = await fakeClamd(verdict);
    const sc = clamavScanner({ host: '127.0.0.1', port: f.port, chunkBytes: 7 });
    expect(await sc.scan(JPEG)).toEqual({ status: 'clean' });
    expect(f.seen[0]).toEqual({ command: 'zINSTREAM', bytes: JPEG.length });
    expect(await sc.scan(EVIL)).toEqual({ status: 'infected', signature: 'Eicar-Test-Signature' });
    f.close();
  });
  it('reports an error (never "clean") when the scanner is down, silent, or says ERROR', async () => {
    const f = await fakeClamd(() => 'stream: INSTREAM size limit exceeded. ERROR');
    expect((await clamavScanner({ host: '127.0.0.1', port: f.port }).scan(JPEG)).status).toBe('error');
    f.close();
    const dead = await fakeClamd(() => null);
    expect((await clamavScanner({ host: '127.0.0.1', port: dead.port }).scan(JPEG)).status).toBe('error');
    dead.close();
    expect((await clamavScanner({ host: '127.0.0.1', port: 1, timeoutMs: 500 }).scan(JPEG)).status).toBe('error');
  });
  it('is off unless CLAMAV_HOST is set', () => {
    expect(clamavFromEnv({})).toBeNull();
    expect(clamavFromEnv({ CLAMAV_HOST: 'localhost' })).not.toBeNull();
  });
});

describe('uploads with a scanner configured', () => {
  let ws: string;
  beforeEach(async () => { ws = (await resetDb()).workspaceId; });
  afterEach(() => setScanner(null));
  const status = async (id: string) => (await pool.query('SELECT scan_status FROM media_assets WHERE id=$1', [id])).rows[0]?.scan_status;

  it('marks clean files clean, refuses infected ones (nothing stored), and fails closed for staff when the scanner is down', async () => {
    const f = await fakeClamd(verdict); setScanner(clamavScanner({ host: '127.0.0.1', port: f.port }));
    const ok = await saveMedia({ workspaceId: ws }, { filename: 'a.jpg', data: JPEG });
    expect(await status(ok.id)).toBe('clean');
    await expect(saveMedia({ workspaceId: ws }, { filename: 'b.jpg', data: EVIL })).rejects.toMatchObject({ status: 422 });
    expect((await pool.query('SELECT count(*)::int n FROM media_assets WHERE workspace_id=$1', [ws])).rows[0].n).toBe(1);
    f.close();
    setScanner(clamavScanner({ host: '127.0.0.1', port: 1, timeoutMs: 500 }));
    await expect(saveMedia({ workspaceId: ws }, { filename: 'c.jpg', data: JPEG })).rejects.toMatchObject({ status: 503 });
  });
  it('keeps a customer\'s inbound attachment (unscanned) when the scanner is down, but still rejects infected ones', async () => {
    setScanner(clamavScanner({ host: '127.0.0.1', port: 1, timeoutMs: 500 }));
    const kept = await saveMedia({ workspaceId: ws }, { filename: 'in.jpg', data: JPEG, origin: 'inbound_mms' });
    expect(await status(kept.id)).toBe('unscanned');
    const f = await fakeClamd(verdict); setScanner(clamavScanner({ host: '127.0.0.1', port: f.port }));
    await expect(saveMedia({ workspaceId: ws }, { filename: 'in2.jpg', data: EVIL, origin: 'inbound_mms' })).rejects.toMatchObject({ status: 422 });
    f.close();
  });
});
