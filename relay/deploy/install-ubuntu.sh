#!/usr/bin/env bash
# Relay installer for a clean Ubuntu Server 22.04/24.04 machine (no Docker). Run as root from the relay/ folder of the checkout:
#   sudo bash deploy/install-ubuntu.sh https://relay.example.com
# Idempotent: safe to re-run after a failure. It installs software, creates the database and a service user, builds Relay, writes the
# settings file (once), and starts the server and worker under systemd. It does NOT create your owner login (see docs/HOME_SERVER.md) and does not
# touch Twilio, Kenect or any network settings.
# STATUS: the application steps are rehearsed on a build machine; the apt/systemd steps have NOT yet been run on a real Ubuntu install.
set -euo pipefail
URL="${1:?usage: sudo bash deploy/install-ubuntu.sh https://your-public-address}"
[ "$(id -u)" = 0 ] || { echo "run as root (sudo)" >&2; exit 1; }
. /etc/os-release; case "${VERSION_ID:-}" in 22.04|24.04) ;; *) echo "Tested target is Ubuntu 22.04/24.04 (this is ${PRETTY_NAME:-unknown}). Continuing is at your own risk." >&2; read -r -p "Continue? [y/N] " a; [ "$a" = y ] || exit 1;; esac
SRC="$(cd "$(dirname "$0")/.." && pwd)"; [ -f "$SRC/package.json" ] || { echo "run from the relay folder" >&2; exit 1; }

echo "== 1/7 packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y && apt-get install -y ca-certificates curl gnupg openssl rsync postgresql postgresql-client
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  echo "Installing Node.js 22 from NodeSource (https://github.com/nodesource/distributions). Read the script first if you prefer."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs
fi

echo "== 2/7 service user and folders"
id relay >/dev/null 2>&1 || useradd --system --home /opt/relay --shell /usr/sbin/nologin relay
mkdir -p /opt/relay /var/lib/relay/media /var/backups/relay /etc/relay
chown -R relay:relay /var/lib/relay /var/backups/relay

echo "== 3/7 settings file (secrets generated once)"
[ -e /etc/relay/relay.env ] || bash "$SRC/scripts/gen-env.sh" "$URL" /etc/relay/relay.env relay
chown root:relay /etc/relay/relay.env; chmod 640 /etc/relay/relay.env

echo "== 4/7 database"
DBPASS="$(sed -n 's#^DATABASE_URL=postgres://relay:\([^@]*\)@.*#\1#p' /etc/relay/relay.env)"
su postgres -c "psql -v ON_ERROR_STOP=1 -tAc \"SELECT 1 FROM pg_roles WHERE rolname='relay'\"" | grep -q 1 || su postgres -c "psql -v ON_ERROR_STOP=1 -c \"CREATE ROLE relay LOGIN PASSWORD '${DBPASS}'\""
su postgres -c "psql -tAc \"SELECT 1 FROM pg_database WHERE datname='relay'\"" | grep -q 1 || su postgres -c "psql -v ON_ERROR_STOP=1 -c \"CREATE DATABASE relay OWNER relay\""

echo "== 5/7 build"
rsync -a --delete --exclude node_modules --exclude dist --exclude web/dist --exclude data --exclude .git "$SRC/" /opt/relay/
cd /opt/relay && npm ci --no-audit --no-fund && npm run build && npm prune --omit=dev --no-audit --no-fund
chown -R relay:relay /opt/relay

echo "== 6/7 services"
install -m 644 deploy/relay-server.service deploy/relay-worker.service deploy/relay-backup.service deploy/relay-backup.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now relay-server relay-worker relay-backup.timer

echo "== 7/7 check"
for i in $(seq 1 30); do curl -fsS http://127.0.0.1:4000/ready >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://127.0.0.1:4000/ready && echo && echo "Relay is running locally on port 4000."
echo "NEXT: create your owner login:  sudo -u relay env \$(grep -v '^#' /etc/relay/relay.env | xargs) node /opt/relay/dist/db/init.js"
echo "THEN: copy CREDENTIAL_KEY_HEX from /etc/relay/relay.env to a password manager, and set up the public address (docs/HOME_SERVER.md)."
