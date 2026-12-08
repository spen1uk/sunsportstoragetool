# Running Relay on your own computer

**Status:** the Relay application side is rehearsed (settings generation, database, build, first-time owner setup, production boot with the safety guard, demo logins absent, simulator off). The **Ubuntu-specific installer (`deploy/install-ubuntu.sh`) and the systemd services have not yet been run on a real Ubuntu machine**, so expect to paste me an error or two the first time. Nothing here touches Kenect, RingCentral, your business number or Sandra.

## Be honest about the trade-off
A home server is free to host but it is **your business's customer texting**. If the computer, your internet or the power is down:
- Customers can still text the number, but **Relay will not receive them** while it is offline. Whether Twilio retries a failed delivery, and for how long, was not stated in the Twilio pages I read, so assume missed texts are **lost to Relay** (they would still exist in Twilio's logs).
- That is exactly why **Kenect stays on for your real business number** until Relay has run reliably for a long time on the test number.
Cheap protection: a UPS (battery backup) for the computer **and** the router/modem, BIOS set to "power on after power loss", wired Ethernet (not Wi-Fi), automatic security updates, and a daily backup copied off the machine. You can move the same install to a rented server later with the same installer.

## Which computer: PC or Mac
- **A PC:** the installer targets **Ubuntu Server 24.04**, so the PC needs Ubuntu on it. If it currently runs Windows and you still need Windows on it, use a different machine; running Relay inside Windows (WSL) is not supported because it does not reliably start itself after a power outage.
- **A Mac (Apple silicon or Intel):** use `deploy/install-macos.sh` (below). Mac mini or iMac that stays on is ideal; a laptop will sleep, run on battery, and is a poor server.
- Same rules for both: wired Ethernet, an always-on plug (UPS), automatic restart after a power cut, daily off-machine backup.

## The computer
64-bit CPU, **4 GB RAM** (2 GB is the bare minimum), an **SSD** (old spinning disks fail), 20 GB free, wired network. Not verified on real hardware; Relay itself is light. Install **Ubuntu Server 24.04 LTS** (or 22.04), enable the SSH server if you want to manage it remotely, give it a fixed address on your network (a DHCP reservation in your router).

## The public address (Twilio needs to reach Relay)
Twilio only talks to a public **https** address. Choose one way:

**A. Cloudflare Tunnel (recommended; no router changes).** From Cloudflare's current docs (read 2026-12-03): needs a free-to-start Cloudflare account and **a domain on Cloudflare**; `cloudflared` on your server makes an *outbound* connection to Cloudflare; **no open ports and no static IP**. If the server is off, visitors see Cloudflare error 1033.
  - **Important about your domain:** to publish a site through the tunnel the domain must use Cloudflare for DNS. **Do not move `sunsportmarinehub.com` casually**: Sandra's hub lives under it, and moving DNS without copying every record can take Sandra (and your email, if hosted there) offline. Safer: register a **separate inexpensive domain just for Relay** and put only that on Cloudflare. (Domain price not verified.)
  - Use a single-level name such as `relay.yourdomain.com` (multi-level names need an extra paid certificate, per the docs).
  - Steps: Cloudflare dashboard → Networking → Tunnels → Create Tunnel → pick Debian/Linux → copy the install command it shows (the exact button text wasn't captured in the docs, follow the dashboard) → run it on the server; typically `sudo cloudflared service install <TOKEN>` after installing the apt package from pkg.cloudflare.com. → Routes → Add route → Published application → hostname `relay` + your domain, service URL `http://localhost:4000`.
**A2. Tailscale Funnel (free, no domain; good for the testing phase).** From Tailscale's docs (read 2026-12-08): gives a free https address `<machine>.<tailnet>.ts.net` with automatic certificates, needs **no domain** and **no router changes**. Limits: Funnel is **beta**, has **non-configurable bandwidth limits** (numbers not published), listens only on ports 443/8443/10000, and the **free Personal plan is "only suitable for non-commercial use"**, so use it to test and read Tailscale's terms before relying on it for the shop's real traffic. The command spellings below are from my memory of the Tailscale CLI, not copied from the docs, so if one fails follow https://tailscale.com/kb/1223/funnel.
  1. Make a free Tailscale account (https://login.tailscale.com). In the admin console → **DNS**: turn on **MagicDNS** and **HTTPS Certificates**.
  2. Install Tailscale on the Relay machine. **Ubuntu:** `curl -fsSL https://tailscale.com/install.sh | sh` then `sudo tailscale up`. **Mac:** use the open-source build (the App Store build cannot do this): `brew install tailscale && sudo brew services start tailscale && sudo tailscale up`. Sign in when it prints a link.
  3. Turn on Funnel, pointing at Relay's local port: `sudo tailscale funnel --bg 4000`. The first time it may ask you to approve Funnel in the admin console; it adds the needed policy line itself.
  4. See your address: `tailscale funnel status` (it shows `https://<machine>.<tailnet>.ts.net`). Open it in a browser; it should show the Relay login once Relay is running.
  5. **Use that address as the public address**: pass it to the installer (`install-ubuntu.sh https://<machine>.<tailnet>.ts.net`, or `install-macos.sh ...`). Already installed? Edit `PUBLIC_BASE_URL` in the settings file (`/etc/relay/relay.env` on Ubuntu, `/usr/local/relay/relay.env` on a Mac) and restart the server. Twilio checks texts against this exact address, so it must match what you give Twilio.
  6. Do the Tailscale steps **before** the installer so you know the address, or install first and fix `PUBLIC_BASE_URL` after; either works.
  When you later buy a real domain, switch to option A and change `PUBLIC_BASE_URL` plus the Twilio addresses; nothing else changes. Anyone on the internet can reach the Relay login through Funnel, so keep the strong owner password and do not create demo logins.
**B. Router port-forwarding + a dynamic-DNS name + Caddy.** Works, but exposes your home network to the internet and breaks when your IP changes. Not recommended.
**C. Rent a ~$12/month server instead** and skip all of this (same installer).

## Install (on the server)
```
git clone https://github.com/spen1uk/sunsportstoragetool.git && cd sunsportstoragetool && git checkout claude/busy-wozniak-ngzpnc && cd relay
sudo bash deploy/install-ubuntu.sh https://relay.YOURDOMAIN.com
```
It installs Node 22 and PostgreSQL, creates a locked-down `relay` user, generates all secrets into `/etc/relay/relay.env` (readable by `relay` only), builds, and starts `relay-server`, `relay-worker` and a nightly backup timer. **Copy `CREDENTIAL_KEY_HEX` from `/etc/relay/relay.env` into a password manager immediately**; backups do not contain it and stored credentials are unrecoverable without it.

Create your real owner login (no demo data is ever added):
```
sudo -u relay env $(grep -v '^#' /etc/relay/relay.env | xargs) node /opt/relay/dist/db/init.js
```
It asks for business name, timezone, your name, email and a 12+ character password (not shown).

## Install on a Mac instead
Needs Homebrew (https://brew.sh) installed first, macOS 14 or newer, and an admin account. From the `relay` folder, as your normal user (not `sudo`):
```
bash deploy/install-macos.sh https://relay.YOURDOMAIN.com
```
It installs Node 22 and PostgreSQL 16 with Homebrew, keeps everything under `/usr/local/relay` (settings, app, media, backups, logs), runs PostgreSQL (local-only), the server, the worker and a 2:15 am backup as services that start at **boot**, then prints the next steps (owner login, password-manager copy of `CREDENTIAL_KEY_HEX`, power settings, tunnel). **Untested on a real Mac**: paste me any error. Logs: `/usr/local/relay/logs/`. Update: `git pull`, re-run the installer. The backup/restore scripts work on macOS. FileVault note: with disk encryption on, the Mac waits at the login screen after a reboot, so services stay off until someone enters the password.

## Connect Twilio (after the public address works)
1. Edit `/etc/relay/relay.env`: fill `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_AUTH_TOKEN` (Console → Account; the auth token is needed to verify inbound texts). `sudo systemctl restart relay-server relay-worker`.
2. Relay → Settings → Texting channels → **Add a Twilio number** (`+12625876891` and Messaging Service `MGcb35…`). It starts OFF.
3. Turn live on for **your own phone only** (test mode) and send yourself a text from the inbox.
4. **Receiving:** in Twilio, set the number's incoming-message URL and status callback to the address Settings shows. **This takes the number's incoming texts away from Sandra's hub** (you said that's acceptable on the test number). Reply to the test text and confirm it appears in Relay. Test STOP/START with a staff phone.

## Check readiness any time
Relay → Settings → **Go-live readiness** lists what is done and what is still to do (public address, production settings, worker, backup, Twilio keys and auth token, number added, live state). **Check Twilio (read-only)** asks Twilio where the number's incoming texts go today, naming the host, and tells you what changing it would take away. It never sends a message or changes anything.

## Day-to-day
- Health: Settings → System health (needs the worker alive); `journalctl -u relay-server -u relay-worker`.
- Updates: `git pull`, re-run the installer (idempotent), it rebuilds and restarts. Take a backup first (`sudo systemctl start relay-backup`).
- Backups land in `/var/backups/relay`. **Copy them to an external drive or cloud storage regularly** (a backup on the same disk is not a backup) and rehearse a restore (`docs/RUNBOOK.md`).
- Security: `sudo ufw default deny incoming && sudo ufw allow OpenSSH && sudo ufw enable` (the tunnel is outbound-only), SSH keys not passwords, `unattended-upgrades` on, full-disk encryption if the machine could be stolen.

## Go-live checklist (all before real customers)
- [ ] UPS on computer + router, auto power-on after outage
- [ ] Owner login works; demo logins absent
- [ ] Twilio credentials set; test text out from Relay ✔; test text **in** to Relay ✔; STOP/START ✔
- [ ] Backup ran, copied off the machine, restore rehearsed
- [ ] You know what happens when the server is down (above) and Kenect is still on the business number
