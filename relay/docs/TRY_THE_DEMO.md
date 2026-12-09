# Try the Relay demo on your own computer

A private copy of Relay with **made-up demo data** (fake customers, fake texts). It runs only on your computer, sends **no real texts**, and touches nothing: not Kenect, not RingCentral, not 262-269-0081, not Sandra. Any laptop or desktop works; it does not need to be the shop server. **Not yet tried on a real laptop**, so paste me any error you hit.

## Mac (easiest)
1. Install **Homebrew** (https://brew.sh) if you don't have it.
2. In Terminal:
```
brew install node@22 postgresql@16 git
brew services start postgresql@16
export PATH="$(brew --prefix node@22)/bin:$(brew --prefix postgresql@16)/bin:$PATH"
git clone https://github.com/spen1uk/sunsportstoragetool.git && cd sunsportstoragetool && git checkout claude/busy-wozniak-ngzpnc && cd relay
createuser relay; psql postgres -c "ALTER ROLE relay WITH LOGIN PASSWORD 'relay_dev_only'"; createdb -O relay relay_dev
npm install
npm run migrate && npm run seed
npm run build:web
npm run start:server
```
3. Open **http://localhost:4000** in your browser.
4. Log in: `owner@demo.relay.test` / `relay-demo-password` (other demo users: `sam@`, `sue@`, `fin@`, same password and `@demo.relay.test`).

To stop it, press Ctrl+C in Terminal. To start again later, repeat only the `export PATH...` line, `cd` to the `relay` folder, and `npm run start:server`. (Background sending needs a second Terminal window running `npm run start:worker`; for just looking around you don't need it.)

## Windows
Relay is built for Mac/Linux. The least painful way on Windows is **WSL2 with Ubuntu** (Microsoft Store → "Ubuntu"), then follow the commands in `README.md` ("Run locally") inside Ubuntu, and open http://localhost:4000 in your normal Windows browser. I haven't tested this path, so expect a hiccup.

## Resetting the demo
`npm run seed` rebuilds the fake workspace. It is only for demo data; **never run it on a real server** (the real install uses `npm run init:workspace`).

## Seeing your edits
If you want me to change something, tell me in the chat; I make the change, and you pull it with `git pull` then `npm run build:web` and refresh the page.
