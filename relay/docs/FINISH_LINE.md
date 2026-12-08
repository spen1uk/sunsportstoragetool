# The finish line: everything left, in order

Hosting comes **last**, as you asked. Everything above the hosting line is built and tested offline; what remains is things only you (or a real machine) can do. Nothing here touches Kenect, RingCentral (262-269-0081) or the business number until you say so.

## Done (built and tested without real services)
Texting (simulated), team chat, tags, boats, merge, bulk actions, summaries (rule-based; AI adapter off), Sandra's API + fake client, push (offline), media + optional virus scan (fake scanner), paging/performance, accessibility, backups/restore, installers for Ubuntu **and macOS** (both untested on real machines).

## Before the hosting step (can be done any time)
1. **Keep the VAPID keys** somewhere safe (password manager). Pick a real contact email for `VAPID_SUBJECT`.
2. **Public address:** for testing use the free **Tailscale Funnel** address (`docs/HOME_SERVER.md` option A2; mind its non-commercial free-plan limit). Before going public, buy a domain (separate from `sunsportmarinehub.com`) for `relay.<domain>`.
3. **Decide the machine**: PC (needs Ubuntu Server) or Mac mini/iMac (macOS 14+, Homebrew). Tell me which and its model/RAM so I can update the notes.
4. Optional: **ClamAV** on that machine for upload scanning (`docs/SECURITY.md`).
5. Optional: **Anthropic API key** + your OK for AI summaries (`docs/AI_DATA_SHARING.md`).

## Hosting (last)
1. Set up the machine: UPS, wired network, power-on-after-outage, disk encryption decision.
2. Run the installer (`install-ubuntu.sh` or `install-macos.sh`); paste me any error.
3. Public address: Cloudflare Tunnel (`docs/HOME_SERVER.md`).
4. Create the owner login; save `CREDENTIAL_KEY_HEX` in the password manager; add VAPID lines to the settings file.
5. Settings → **Go-live readiness** until everything is green.
6. Backups: copy off the machine; rehearse a restore.

## First real texts (needs your explicit OK for each step)
1. Twilio keys into the settings file; add the **temporary** number (starts OFF); live to **your own phone only**.
2. Point the **temporary** number's incoming texts at Relay (this takes them away from Sandra's hub for that number only).
3. Test inbound, reply, STOP/START.
4. Phones: Settings → Notifications → Enable → Send test (iPhone: add to Home Screen first).

## Much later, never automatic
Sandra connection · RingCentral call log (read-only) · moving the real business number · cancelling Kenect. Each needs your separate approval; Kenect stays on until Relay has run reliably for a long time.
