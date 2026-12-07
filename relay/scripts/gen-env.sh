#!/usr/bin/env bash
# Generate the production settings file with fresh random secrets. Refuses to overwrite an existing file.
# Usage: scripts/gen-env.sh <public https URL, e.g. https://relay.example.com> [output file, default /etc/relay/relay.env] [database name, default relay]
# The file is readable only by its owner. systemd-friendly: no quotes, no inline comments.
set -euo pipefail
URL="${1:?usage: gen-env.sh https://your-public-address [outfile] [dbname]}"; OUT="${2:-/etc/relay/relay.env}"; DB="${3:-relay}"
MEDIA="${RELAY_MEDIA_DIR:-/var/lib/relay/media}"; BACKUPS="${RELAY_BACKUP_DIR:-/var/backups/relay}"   # the macOS installer overrides these
case "$URL" in https://*) ;; *) echo "The public address must start with https:// (Twilio only calls https addresses)." >&2; exit 2;; esac
[ ! -e "$OUT" ] || { echo "$OUT already exists; not overwriting. Delete it deliberately if you want new secrets (stored credentials encrypted with the old key would become unreadable)." >&2; exit 3; }
mkdir -p "$(dirname "$OUT")"; umask 077
rand() { openssl rand -hex "$1"; }
DBPASS="$(rand 24)"
cat > "$OUT" <<ENV
RELAY_ENV=production
PORT=4000
DATABASE_URL=postgres://relay:${DBPASS}@localhost:5432/${DB}
PUBLIC_BASE_URL=${URL%/}
TRUST_PROXY=1
CREDENTIAL_KEY_HEX=$(rand 32)
MEDIA_SIGNING_KEY=$(rand 24)
SIM_WEBHOOK_SECRET=$(rand 24)
METRICS_TOKEN=$(rand 24)
MEDIA_DIR=${MEDIA}
BACKUP_DIR=${BACKUPS}
JOB_LEASE_SECONDS=60
TWILIO_ACCOUNT_SID=
TWILIO_API_KEY_SID=
TWILIO_API_KEY_SECRET=
TWILIO_AUTH_TOKEN=
ENV
chmod 600 "$OUT"
echo "Wrote $OUT (mode 600)."
echo "IMPORTANT: copy CREDENTIAL_KEY_HEX to a password manager NOW. Database backups do not contain it, and stored credentials cannot be recovered without it."
echo "Database password for the 'relay' role is in DATABASE_URL; create the role with it (the installer does this)."
