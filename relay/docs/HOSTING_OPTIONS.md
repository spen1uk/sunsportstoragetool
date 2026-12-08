# Where to run Relay: the options compared

**Status:** a decision aid, not a purchase. No prices were fetched or verified (see `COST_MODEL.md`); dollar figures below are rough and **must be checked against the provider's current pricing page** before you decide. Nothing was bought or set up. Nothing here touches Kenect, RingCentral (262-269-0081) or the business number.

## What Relay needs from any host
- A **public https address** (Twilio, and phones' push notifications, will not talk to plain http or a home IP).
- Always on: **server + worker + PostgreSQL** (all light; one small machine handles a single dealership, though not verified on real hardware).
- A place for **daily backups that are not the same disk**.
- About 4 GB RAM, an SSD, 20 GB free. Ubuntu Server 24.04 LTS is the tested target (`deploy/install-ubuntu.sh`, which has **not yet been run on a real machine**).

## The options

| | **A. Rented server (VPS)** | **B. A PC at the shop** | **C. A Mac at the shop** | **D. App platform (Render, Fly, etc.)** |
|---|---|---|---|---|
| Monthly cost (unverified) | roughly $6-24 for a 2-4 GB machine | $0 hosting + electricity + a domain + UPS | $0 hosting + same extras | usually more than A once you add a database and a background worker |
| Public https address | Caddy + a domain, built into the installer | Cloudflare Tunnel (needs a domain on Cloudflare) | same as B, but no installer yet | provided by the platform |
| Stays up if shop power/internet fails | **Yes** | **No** (texts arrive while it's down are likely lost to Relay) | **No** | **Yes** |
| Push notifications on phones | Works (https) | Works via the tunnel | Works via the tunnel | Works |
| Set-up effort | Lowest: one script, one address | Medium: Ubuntu install, tunnel, UPS, backups off-machine | `deploy/install-macos.sh` written, **untested on a real Mac** | Highest: not set up for it; needs Docker/compose work and a managed database |
| Who can see the data | Provider hosts the disk (encrypt backups) | Only you | Only you | Platform |
| Main risk | Monthly bill; you must still do updates and backups | Power/internet outage, theft, a dying disk | Same as B, plus laptops sleep | Cost creep; cold starts on cheap tiers; worker may need a paid tier |
| Fit for Relay today | **Best** | Fine for the **test number** only | Usable once you run the installer and report any error | Not recommended yet |

## Recommendation
1. **Use A (a small rented server) for anything customers depend on.** It is the only option with no "the shop lost power" gap, it needs no router or tunnel work, and it is what the installer was written for.
2. **B is fine for the temporary-number testing phase** if you'd rather not pay yet, because Kenect stays on the real business number the whole time. Plan the UPS and the off-machine backup before trusting it.
3. **C is supported but untested** (the installer was written without a Mac to try it on). **Skip D** for now.

Either way the same install moves between A and B later; nothing locks you in.

## Decisions I need from you
1. Which machine: a PC (must be able to run Ubuntu Server) or a Mac (Mac mini or iMac that stays on; macOS 14+) — and whether to move to a rented server before real customers.
2. **A public address.** Free for testing: Tailscale Funnel (see `HOME_SERVER.md` A2). For going public: **a domain for Relay.** Use a **separate** domain (or a subdomain of one you control), **not** `sunsportmarinehub.com`, because moving that domain's DNS can take Sandra's hub and email offline. Relay would be something like `relay.<your-domain>`.
3. **Who pays/owns the account** for the server and domain. I will not buy or sign up for anything.
4. **A real contact email** for `VAPID_SUBJECT` (web push).

## What I do after you decide
- A: give you the exact provider sign-up steps (you do the purchase), then the one-line install command, then I check `Settings → Go-live readiness` with you.
- B: follow `docs/HOME_SERVER.md` step by step with you.
- Then: the first real inbound-text test on the temporary number (needs your explicit OK before anything is pointed away from Sandra's hub).

## Related docs
`HOME_SERVER.md` (full B walkthrough) · `DEPLOYMENT.md` (Docker/systemd/Caddy) · `COST_MODEL.md` (formulas) · `RUNBOOK.md` (backups, restore) · `PUSH.md`
