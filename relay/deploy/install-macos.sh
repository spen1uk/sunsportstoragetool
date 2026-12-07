#!/usr/bin/env bash
# Relay installer for a Mac (Apple silicon or Intel) that stays on at the shop. Run as your NORMAL admin user (not root, not sudo) from the relay/ folder:
#   bash deploy/install-macos.sh https://relay.example.com
# It uses Homebrew (https://brew.sh; install that first), puts everything under /usr/local/relay, runs PostgreSQL, the Relay server, the worker and a
# nightly backup as launchd services that start at BOOT (no login needed), and asks for your password only for the few steps that need sudo.
# It does NOT create your owner login, and does not touch Twilio, Kenect, RingCentral or any network setting.
# STATUS: UNTESTED on a real Mac (written without access to one). The application steps are the same as the Ubuntu installer, which is itself
# only rehearsed. Expect to paste me an error or two the first time. Idempotent: safe to re-run.
set -euo pipefail
URL="${1:?usage: bash deploy/install-macos.sh https://your-public-address}"
[ "$(uname -s)" = Darwin ] || { echo "This installer is for macOS. On Ubuntu use deploy/install-ubuntu.sh." >&2; exit 1; }
[ "$(id -u)" != 0 ] || { echo "Run as your normal user, not root (Homebrew refuses root). It will ask for sudo where needed." >&2; exit 1; }
command -v brew >/dev/null || { echo "Homebrew is required first: https://brew.sh" >&2; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"; [ -f "$SRC/package.json" ] || { echo "run from the relay folder" >&2; exit 1; }
RUSER="$(id -un)"; BREW="$(brew --prefix)"; H=/usr/local/relay
case "$(sw_vers -productVersion)" in 1[4-9].*|[2-9][0-9].*) ;; *) echo "macOS $(sw_vers -productVersion): the tested target is macOS 14 or newer. Continuing is at your own risk." >&2; read -r -p "Continue? [y/N] " a; [ "$a" = y ] || exit 1;; esac

echo "== 1/8 packages (Homebrew)"
brew list node@22 >/dev/null 2>&1 || brew install node@22
brew list postgresql@16 >/dev/null 2>&1 || brew install postgresql@16
NODEBIN="$(brew --prefix node@22)/bin"; PGBIN="$(brew --prefix postgresql@16)/bin"
export PATH="$NODEBIN:$PGBIN:$PATH"

echo "== 2/8 folders ($H)"
sudo mkdir -p "$H"/{app,media,backups,logs,bin} && sudo chown -R "$RUSER" "$H" && chmod 700 "$H"

echo "== 3/8 settings file (secrets generated once)"
[ -e "$H/relay.env" ] || RELAY_MEDIA_DIR="$H/media" RELAY_BACKUP_DIR="$H/backups" bash "$SRC/scripts/gen-env.sh" "$URL" "$H/relay.env" relay

echo "== 4/8 database server (private to this Mac: 127.0.0.1 only)"
[ -d "$H/pgdata" ] || initdb -D "$H/pgdata" -U "$RUSER" -E UTF8 --auth-local=peer --auth-host=scram-sha-256 >/dev/null
sed "s#@USER@#$RUSER#g; s#@PGBIN@#$PGBIN#g; s#@H@#$H#g" "$SRC/deploy/macos/com.relay.postgres.plist.in" > /tmp/com.relay.postgres.plist
sudo install -m 644 -o root -g wheel /tmp/com.relay.postgres.plist /Library/LaunchDaemons/com.relay.postgres.plist && rm /tmp/com.relay.postgres.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/com.relay.postgres.plist 2>/dev/null || sudo launchctl kickstart -k system/com.relay.postgres
for i in $(seq 1 30); do pg_isready -h 127.0.0.1 -q && break; sleep 1; done; pg_isready -h 127.0.0.1 || { echo "PostgreSQL did not start; see $H/logs/postgres.log" >&2; exit 1; }
DBPASS="$(sed -n 's#^DATABASE_URL=postgres://relay:\([^@]*\)@.*#\1#p' "$H/relay.env")"
psql -U "$RUSER" -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='relay'" | grep -q 1 || psql -U "$RUSER" -d postgres -v ON_ERROR_STOP=1 -c "CREATE ROLE relay LOGIN PASSWORD '${DBPASS}'"
psql -U "$RUSER" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='relay'" | grep -q 1 || psql -U "$RUSER" -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE relay OWNER relay"

echo "== 5/8 build"
rsync -a --delete --exclude node_modules --exclude dist --exclude web/dist --exclude data --exclude .git "$SRC/" "$H/app/"
( cd "$H/app" && npm ci --no-audit --no-fund && npm run build && npm prune --omit=dev --no-audit --no-fund )

echo "== 6/8 start scripts"
cat > "$H/bin/relay-run" <<RUN
#!/usr/bin/env bash
# Loads the settings file, then runs one Relay part: server | worker | backup
set -euo pipefail
export PATH="$NODEBIN:$PGBIN:/usr/bin:/bin:/usr/sbin:/sbin"
set -a; . "$H/relay.env"; set +a
cd "$H/app"
case "\${1:-}" in
  server) exec node dist/server/main.js ;;
  worker) exec node dist/worker/main.js ;;
  backup) scripts/backup.sh "$H/backups" && find "$H/backups" -maxdepth 1 -name 'relay-backup-*' -mtime +14 -exec rm -rf {} + ;;
  *) echo "usage: relay-run server|worker|backup" >&2; exit 2 ;;
esac
RUN
chmod 755 "$H/bin/relay-run"

echo "== 7/8 services (start at boot)"
for svc in server worker backup; do
  sed "s#@USER@#$RUSER#g; s#@H@#$H#g" "$SRC/deploy/macos/com.relay.$svc.plist.in" > "/tmp/com.relay.$svc.plist"
  sudo install -m 644 -o root -g wheel "/tmp/com.relay.$svc.plist" "/Library/LaunchDaemons/com.relay.$svc.plist" && rm "/tmp/com.relay.$svc.plist"
  sudo launchctl bootout "system/com.relay.$svc" 2>/dev/null || true
  sudo launchctl bootstrap system "/Library/LaunchDaemons/com.relay.$svc.plist"
done

echo "== 8/8 check"
for i in $(seq 1 30); do curl -fsS http://127.0.0.1:4000/ready >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://127.0.0.1:4000/ready && echo && echo "Relay is running locally on port 4000."
cat <<NEXT
NEXT 1: create your owner login:
        ( set -a; . $H/relay.env; set +a; cd $H/app && PATH="$NODEBIN:\$PATH" node dist/db/init.js )
NEXT 2: copy CREDENTIAL_KEY_HEX from $H/relay.env into a password manager now; backups do not contain it.
NEXT 3: keep the Mac awake and self-starting (these change this Mac's power settings, so I print them rather than run them):
        sudo pmset -a sleep 0 displaysleep 10 autorestart 1 womp 1       # never sleep; power back on after an outage (desktop Macs)
        FileVault (full-disk encryption) is recommended if the Mac could be stolen; after a reboot a FileVault Mac waits for a login password
        before services start, so decide which matters more, or use an always-on Mac mini in a locked place.
NEXT 4: set up the public address (docs/HOME_SERVER.md, section A: Cloudflare Tunnel; cloudflared installs with: brew install cloudflared).
NEXT
