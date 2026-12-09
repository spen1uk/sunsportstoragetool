#!/bin/bash
# One double-click setup (see "Set up Jarvis.command"): installs what is missing, builds the dashboard, makes Jarvis start by itself whenever you log in,
# and opens it. After this you never need Terminal: open http://localhost:8788 (or double-click "Open Jarvis.webloc"), and update from Settings → Updates.
set -e
cd "$(dirname "$0")/.."
PORT="${JARVIS_PORT:-8788}"; URL="http://localhost:$PORT"
say() { printf '\n\033[1m%s\033[0m\n' "$1"; }
die() { printf '\n\033[31m%s\033[0m\n' "$1" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { command -v open >/dev/null 2>&1 && open "https://nodejs.org"; die "Node.js is not installed. Install the LTS version from nodejs.org, then double-click this file again."; }
IFS=. read -r MA MI _ <<<"$(node -p 'process.versions.node')"
if [ "$MA" -lt 22 ] || { [ "$MA" -eq 22 ] && [ "$MI" -lt 18 ]; }; then die "Node $(node -v) is too old. Jarvis needs 22.18 or newer (nodejs.org, LTS)."; fi
say "1/4  Packages"; if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then npm ci --ignore-scripts --no-audit --no-fund; else echo "Already installed."; fi
say "2/4  Your passphrase"; if ! node server/setup.ts --check 2>/dev/null; then echo "It is shown ONCE. Copy it into your password manager now."; node server/setup.ts 2>&1 | grep -v ExperimentalWarning | grep -v 'trace-warnings'; read -r -p "Press Enter once you have saved it… " _; else echo "Already set."; fi
say "3/4  Dashboard"; if [ ! -f web/dist/index.html ] || [ -n "$(find web/src web/index.html web/vite.config.ts -newer web/dist/index.html 2>/dev/null | head -1)" ]; then npm run build; else echo "Already built."; fi
say "4/4  Start at login"; bash scripts/autostart.sh install
say "Waiting for Jarvis to start (the first start can take a minute)…"
for i in $(seq 1 90); do if curl -s --max-time 2 "http://127.0.0.1:$PORT/api/me" 2>/dev/null | grep -q '"authenticated"'; then command -v open >/dev/null 2>&1 && open "$URL"; say "Done. Jarvis is open at $URL and will start by itself whenever you log in. You can close this window."; exit 0; fi; sleep 2; done
die "Jarvis did not answer after 3 minutes. Look at data/jarvis.log in the jarvis folder and send it to Claude Code."
