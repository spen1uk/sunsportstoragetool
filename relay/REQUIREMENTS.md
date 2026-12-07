# Requirements checklist (mapped to handoff sections)
Legend: [ ] todo · [~] partial · [x] done+verified (evidence in BUILD_STATUS.md) · [B] blocked (external)

## §3 Architecture
- [x] Postgres + migrations · [x] authenticated backend · [x] responsive PWA (installable manifest; web push built, device delivery untested) · [x] durable jobs · [x] media storage (local-disk adapter; object storage pending hosting choice) · [x] realtime (SSE)
- [~] provider adapters + simulators (SMS, summarizer, transcriber interfaces done; others pending) · [x] separate dev/test/prod config (production boot guard) · [x] deployment/backup/restore docs (Docker image & Caddy untested)
## §4 Interface (Inbox, Team Chat, Customers, Inventory Matches, Reviews, Payments, Automations, Broadcasts, Media, Analytics, Connections, Settings)
- [ ] each screen has working local behaviour; unconnected features explain setup
## §5 Messaging
- [x] phone normalization · [x] outbox+idempotency, ambiguous sends not retried · [x] webhook signature/replay (simulator signing) · [x] dup/out-of-order events
- [~] open/closed ✓, assignment ✓, search ✓, filters ✓, per-user read ✓; bulk actions w/ preview ✓, paged inbox + paged threads ✓; tags + tag filter ✓ · [x] typing ✓, concurrent-reply warning ✓, presence ✓
- [x] responsibility states vs handling modes · [x] server-side takeover fencing · [x] follow-up rule (Phase 4)
- [B] real test-number SMS/MMS (needs provider account + spend approval)
## §6 Customers
- [~] contacts ✓, identities ✓, boats ✓ (add/edit/confirm/remove), tags ✓ (groups = tags) · [x] consent states + enforcement · [x] STOP/START/HELP (simulator; real provider rules to verify) · [~] timeline (basic) · [x] merge w/ rollback
## §7 Summaries  [x] chunked extraction + deterministic reconciliation, coverage, versions, citations, superseded facts, incremental + rebuild, edits/deletes/imports/merges, permission-scoped, provider-failure-safe, usage rows. [~] extractor is rule-based (no AI) — LLM adapters need API key. [ ] externally-shareable summary variant
## §8 Team chat   [x] DMs, department channels, groups, customer-linked, threads, mentions, unread, search, attachments(API), message→task w/ due date & link-back, isolation (import-graph + runtime tests). [x] chat attachments UI
## §9 Voice       [x] record (MediaRecorder), browser-speech/typed fallback, transcriber adapter (none configured), subset-only cleanup, original+cleaned shown, explicit send, owner-only access, retention purge. [B] mic capture/browser STT untested on real phones
## §10 Matching   [x] inventory w/ source-of-truth+freshness, explicit prefs, explain/rank, missing vs disqualifying, recalculation on all triggers, sold/unknown excluded, stale flagged, feedback, duplicate-outreach log, draft-only packages re-verified at send, future policy (consent/cap/quiet hours) encoded not wired. [B] no live inventory connection
## §11 Templates ✓ (versions, variables, missing-field validation, search, favorites, dept scoping, manager-only edit) · Scheduling ✓ (DST gap/overlap, creator tz, cancel, history, recheck at execution) · [x] automation builder (bounded steps, conditions, branches, delay, stop conditions, preview/dry-run, activate/pause, versions, execution log, idempotency, loop prevention, frequency limits, quiet hours, opt-outs, global pause) · [x] broadcasts · [x] auto-responses/business hours/holidays · [B] external-event triggers need verified adapters
## §12 Analytics [x] (appointments/reviews/payments pending connections) · Media [~] library, validation, signed expiring links, revocation, MMS limits; malware scanner built (ClamAV, off by default, fake-clamd tested); TODO branded share pages · [x] reviews framework (sync, reply workflow w/ approval + audit, manual import, sentiment-blind requests) · [x] payments framework (signed events, reconciliation, refunds) · [B] provider-backed validation needs credentials/adapters
## §13 Connections framework  [x] adapter contract, encrypted+rotatable creds, OAuth refresh/recovery, scoped read/write, incremental resumable sync, mappings (loop-safe), retries/backoff, reconciliation, disconnect/revoke, last-sync/errors, capability labels, webhook verification, SSRF guard, generic webhooks in/out · [B] real provider adapters (see matrix) · [x] Relay API keys (assistant identities)
## §14 Sandra API  [x] service identity, scopes, events (pull+signed push), fencing, idempotency, authority rules, fake client, docs · [B] real Sandra connection (owner, after build) · [~] rate limit per process
## §15 Security   [x] roles ✓ dept scope ✓ rate limits ✓ audit ✓ · [x] retention/export/erase (docs/DATA_RETENTION.md) · [x] secret mgmt (CREDENTIAL_KEY, gen-env)
## §16 Phases 0–7 gates  (see BUILD_STATUS.md)
## §17 Final report, cost model, runbook, migration checklist

## §16 Phase 7  [x] import tooling (map/preview/stage/commit/reconcile/rollback, originals preserved, opt-outs retained, history-coverage disclosure) · [x] cutover checklist with gates · [x] plan docs (SMS-only feasibility, voice preservation, timing, tests, pilot, rollback) · [B] actual Kenect exports (availability unknown) · [B] live number steps, test-number evidence, pilot, cutover (owner approval + provider) · Kenect never cancelled by Relay

## Phase 9 additions  [x] reviewed duplicate merge with conflict handling and rollback · [x] bulk actions with previews · [x] presence indicators · [~] push notifications: server, service worker, settings, muting, quiet hours built and tested offline; [B] real-device validation

## Phase 10 additions  [x] load/capacity test + performance pass (docs/LOAD_TEST.md) · [x] accessibility audit, 0 axe violations (not a certification) · [~] Anthropic AI summary adapter built, off by default, fake-client tests only; [B] live API call needs owner key + approval · [~] web push (see above) · [B] RingCentral read-only call log (needs app credentials; not built)
