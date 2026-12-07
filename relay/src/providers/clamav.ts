import net from 'node:net';

/** Result of scanning one file. `error` means "could not tell" (scanner down, timed out, odd reply); callers decide whether to fail closed. */
export type ScanResult = { status: 'clean' } | { status: 'infected'; signature: string } | { status: 'error'; reason: string };
export interface MalwareScanner { scan(data: Buffer): Promise<ScanResult> }

/**
 * ClamAV daemon (clamd) client over TCP using its documented INSTREAM command: "zINSTREAM\0", then chunks of
 * [4-byte big-endian length][bytes], then a zero length; clamd answers "stream: OK", "stream: <name> FOUND" or "... ERROR".
 * Only talks to the host you configure (CLAMAV_HOST). Nothing leaves your network unless that host does.
 */
export function clamavScanner(o: { host: string; port?: number; timeoutMs?: number; chunkBytes?: number }): MalwareScanner {
  const port = o.port ?? 3310, timeoutMs = o.timeoutMs ?? 20_000, chunk = o.chunkBytes ?? 64 * 1024;
  return {
    scan: (data) => new Promise<ScanResult>((resolve) => {
      let out = ''; let settled = false;
      const s = net.createConnection({ host: o.host, port });
      const done = (r: ScanResult) => { if (!settled) { settled = true; s.destroy(); resolve(r); } };
      s.setTimeout(timeoutMs, () => done({ status: 'error', reason: 'scanner timed out' }));
      s.on('error', (e) => done({ status: 'error', reason: `scanner unreachable: ${e.message}` }));
      s.on('data', (d) => { out += d.toString('utf8'); });
      s.on('close', () => {
        const line = out.replace(/\0/g, '').trim();
        if (/: OK$/.test(line)) return done({ status: 'clean' });
        const m = /: (.+) FOUND$/.exec(line);
        if (m) return done({ status: 'infected', signature: m[1]!.slice(0, 120) });
        done({ status: 'error', reason: line ? `scanner said: ${line.slice(0, 120)}` : 'scanner closed without an answer' });
      });
      s.on('connect', () => {
        s.write('zINSTREAM\0');
        for (let i = 0; i < data.length; i += chunk) { const part = data.subarray(i, i + chunk); const len = Buffer.alloc(4); len.writeUInt32BE(part.length); s.write(len); s.write(part); }
        s.write(Buffer.alloc(4));
      });
    }),
  };
}

/** Off unless CLAMAV_HOST is set. */
export function clamavFromEnv(env: NodeJS.ProcessEnv = process.env): MalwareScanner | null {
  return env.CLAMAV_HOST ? clamavScanner({ host: env.CLAMAV_HOST, port: env.CLAMAV_PORT ? Number(env.CLAMAV_PORT) : undefined }) : null;
}
