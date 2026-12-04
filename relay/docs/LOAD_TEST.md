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

## After the performance pass (migrations 013-014, set-based search, paged threads) - same dataset, same machine
| Operation | Before: 1 user p50 | After: 1 user p50 / p95 | After: 10 at once p50 / p95 |
|---|---|---|---|
| Inbox "unread only" | 402 ms | 137 / 154 ms | 354 / 469 ms |
| Inbox text search | 195 ms | 12.5 / 14 ms | 41 / 53 ms |
| Customer list | 115 ms | 2.9 / 4.4 ms | 12 / 15 ms |
| Customer search | 298 ms | 3.8 / 6.7 ms | 12 / 17 ms |
| Open the 5,000-message thread | 43 ms, 1.7 MB | 8 / 10 ms, 69 KB (latest 200; "Load earlier messages" for the rest) | 27 / 29 ms |
| Duplicate-customer scan (owner/admin only) | 877 ms | 840 ms (unchanged) | - |
Inbox lists, normal threads, ingest and send rates did not change materially. Zero failed requests. Root causes: no index on `contact_identities.contact_id` (found with EXPLAIN), `ILIKE '%x%'` scans with a subquery per row, an unread COUNT per row before filtering, and unpaged threads.

## What it means
- Comfortable for this business: staff-scale traffic is far below every figure above.
- Remaining slow spots: unread-only (~0.14 s alone, ~0.35 s with 10 at once) and the duplicate scan (~0.85 s, rarely used). Both acceptable; unread-only could be fixed with a stored unread counter if it ever matters.
- Inbox lists are capped at 100-200 rows with no "next page" yet.
- Not measured: real network latency, real Twilio throughput/limits, the browser UI, SSE with many open tabs, a separate worker process, a smaller machine (e.g. an old MacBook). Numbers are not a production promise.
