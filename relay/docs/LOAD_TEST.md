# Load / capacity test

Script: `scripts/load-test.ts` (synthetic data, throwaway database, simulator SMS only; refuses DB names without "load"/"test").
Run: `createdb relay_load; DATABASE_URL=…/relay_load RELAY_RATE_LIMIT_MAX=1000000 LOAD_CONTACTS=20000 LOAD_MESSAGES=400000 LOAD_BIG_THREAD=5000 npx tsx scripts/load-test.ts`

## Result (one run, this cloud container, server + Postgres + load generator all on the same machine; 166 MB database)
Dataset: 20,000 customers, 20,000 conversations, 405,000 messages (one 5,000-message thread). Zero failed requests.

| Operation | 1 user p50 / p95 | 10 at once p50 / p95 |
|---|---|---|
| Inbox (open / needs reply) | 54 / 60 ms, 33 / 49 ms | 116 / 164 ms, 89 / 145 ms |
| Inbox "unread only" | **402 / 467 ms** | **1,084 / 1,205 ms** |
| Inbox text search | 195 / 243 ms | **939 / 1,712 ms** |
| Customer list / search | 115 / 133 ms, **298 / 390 ms** | 315 / 442 ms, **864 / 1,108 ms** |
| Open a normal thread | 4.5 / 6.9 ms | 15 / 24 ms |
| Open the 5,000-message thread (1.7 MB) | 43 / 69 ms | 373 / 395 ms |
| Duplicate-customer scan | 877 ms | — |
| Inbound texts ingested | 108/s serial, 466/s with 8 parallel | |
| Outbound sends queued / worker drain | 1,054/s queued; worker ~83 jobs/s (simulator, no network) | |

## What it means
- Fine for this business: a few staff and a few hundred texts a day is far below every figure above.
- Slow spots at 20k customers / 400k messages: unread-only filter, inbox/contact search (all scan or count per row; no pagination, lists return up to ~60 KB). Worth indexing/paginating before the history is imported; not urgent for day-one use.
- A thread loads its whole history; 5,000 messages is 1.7 MB. Pagination ("load earlier") would fix this.
- Not measured: real network latency, real Twilio throughput/limits, the browser UI, SSE with many open tabs, a separate worker process, a smaller machine (e.g. an old MacBook). Numbers are not a production promise.
