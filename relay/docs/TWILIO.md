# Twilio SMS in Relay

**Status:** adapter built from Twilio's current official docs and unit-tested with a fake transport. Two real texts have been delivered from the test number to the owner's phone: one sent manually through Twilio's API, and one **sent by Relay's own software** (channel created in Relay, live mode on for the owner's phone only, queued by the app, sent by the worker through this adapter, reported *delivered* by Twilio). **Relay has not yet received a real inbound text or delivery receipt** (needs a public https address). The business number 262-269-0081 is not involved; nothing here touches Kenect or RingCentral.

## What it does
- **Send:** `POST /2010-04-01/Accounts/{AccountSid}/Messages.json`, form-encoded, HTTP Basic auth with an API key. Uses the channel's **Messaging Service** (so traffic rides the approved A2P 10DLC campaign) or `From`. Pictures go as `MediaUrl`. Asks for delivery receipts at `{PUBLIC_BASE_URL}/webhooks/sms/twilio` only when that is a public https address.
- **Receive:** `POST /webhooks/sms/twilio` (form-encoded). Verified with `X-Twilio-Signature` (HMAC-SHA1 of the exact public URL + sorted parameters, keyed by the account **auth token**). Our implementation is tested for equality against Twilio's official SDK. Answered with an empty TwiML `<Response/>`.
- **Statuses:** accepted/queued/sending/sent → *provider accepted* (never "delivered"), delivered → *delivered*, undelivered/failed/canceled → *failed*. Callbacks may arrive out of order or twice: Relay never moves a message backwards and de-duplicates by `MessageSid:status`.
- **Opt-outs:** a STOP reaches Relay like any text and opts the customer out; Relay's own consent checks run **before** anything is sent to Twilio. Twilio also blocks sends to opted-out numbers (error 21610). The channel is marked `provider_auto_replies`, so Relay does not send a second confirmation. *Verify in the live test that Twilio sends the STOP confirmation you expect.*

## What it deliberately does NOT assume (docs say nothing)
- **Idempotency:** no idempotency header is documented for Create Message. A request that may have reached Twilio (timeout, network error, 5xx, 429, unusual reply) is recorded as **unknown** and is **never retried automatically**; a person checks Twilio's logs.
- **Error codes** are shown as text only; Twilio says not to branch on them programmatically.
- **Inbound timestamps:** Twilio sends none; arrival time is used.
- **Webhook retries/timeouts:** not documented in the pages read; Relay answers fast and de-duplicates.

## Safety gates
1. Credentials are environment variables on the server, never in the database or UI.
2. A new channel starts with **live sending OFF** and an **empty test allowlist**. Nothing can be sent.
3. Only the **owner** can enable live sending: typed phrase `ENABLE LIVE TEXTING` **and** a non-empty allowlist. While an allowlist exists, texts to any other number are suppressed before Twilio is called (compliance acknowledgments included).
4. Turning live off stops anything queued on that channel immediately.
5. Lifting the allowlist entirely is **not available** through the API yet: it is a cutover step, after the migration checklist.
6. The demo channel can never be made live.

## Setup (owner)
1. Twilio: create a **Standard API key** ("Relay"). Note Account SID (`AC…`), key SID (`SK…`), key secret, and your Auth Token (Console → Account).
2. Server env: `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_AUTH_TOKEN` (see `.env.example`). Restart server and worker.
3. Relay → Settings → Texting channels → **Add a Twilio number** (E.164 + the Messaging Service SID tied to your approved campaign). It starts OFF.
4. Turn live on **for your own phone only** (allowlist). Send a message from the inbox to that number.
5. **Receiving** requires Relay on a public https address (`PUBLIC_BASE_URL`). Only then, in Twilio, point the number's incoming-message URL and status callback to the channel's webhook address shown in Settings. Doing so **takes the number's incoming texts away from whatever receives them now** (currently a Sandra hub on the test number). Do it deliberately.

## Verified vs not
| | |
|---|---|
| Registration (10DLC brand + low-volume campaign, Messaging Service) | ✅ seen approved in the Twilio console (screenshots) |
| API key accepted; account active | ✅ read-only calls |
| Real text delivered from the test number (manual API call) | ✅ delivered |
| Adapter request/response handling, webhook verification, status handling, live gates | ✅ unit tests (43), including mutation checks |
| Relay sending a real text through its own adapter | ✅ one text, 2026-12-03, accepted then reported delivered by Twilio (SM0ed9…); live mode then switched off |
| Relay receiving a real inbound text / delivery receipt | ❌ needs a public https address |
| Twilio's STOP confirmation behaviour on this account | ❌ not yet observed |
| 262-269-0081 eligibility for Twilio hosting | ❌ unknown |
