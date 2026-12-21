# Qilu Guandan service guide

## Components

Hugo publishes the browser build from `static/play/qilu-guandan/`. The player at `/games/qilu-guandan/` accepts a declared game mode or a six-digit room code. Browser practice uses local storage and IndexedDB. The game server uses a separate account store.

[Worker routing](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) sends `/api/qilu/*` through `services/qilu/worker.mjs`. Only the routes in `services/qilu/routes.mjs` reach the game server. The Worker checks the browser origin, forwards an explicit set of headers, and prevents shared caching of private responses. An absent or unreachable backend returns a 503 response. The browser can still open practice.

`services/qilu/main.mjs` runs one Node.js 24 game process. It owns room timers, live subscriptions and SQLite writes. The shared engine in `services/qilu/engine/` handles legal moves, bot turns, scoring, history and replay projections. Run one instance per database. Independent processes would hold inconsistent room state.

## Configuration

| Component | Variable | Value |
| --- | --- | --- |
| Worker | `QILU_ORIGIN` | Separate HTTPS origin for the backend, with no path or trailing slash |
| Worker and server | `QILU_PROXY_KEY` | Same private random value in each secret store, at least 32 characters |
| Server | `QILU_SITE_ORIGIN` | Exact website origin, defaults to `https://chengyu.eu` |
| Server | `QILU_DB` | Writable SQLite file on a private persistent volume, defaults to `services/qilu/data/site.sqlite` |
| Server | `PORT` | Backend loopback port, defaults to `17869` |

Set the Worker values through its [secret configuration](https://developers.cloudflare.com/workers/configuration/secrets/). Never embed them in Hugo files, client JavaScript, build output or version control. Mount the database directory outside the public tree, restrict access to the service account and back up the database using a SQLite-aware backup or a clean shutdown. The web client contains no upstream credentials.

Start the backend with `node services/qilu/main.mjs` under a service manager. Forward the backend HTTPS origin to the loopback socket, pass the authorization and game headers through, and disable proxy buffering and caching for event streams. The website and upstream origins must differ. Check the site endpoint `/api/qilu/health` for HTTP 200 and `{"game":"qilu-guandan","online":true}`. Confirm a real sign-in and a room join from separate devices before announcing multiplayer availability.

## Local preview

Use Hugo extended, Node.js 24 and Wrangler. The following Bash example runs the same Worker and game process locally. The credential file is private and temporary. Set `SITE_PORT` and `BACKEND_PORT` before running the block to use a dedicated test instance.

```bash
(
  set -eu
  umask 077
  site_port="${SITE_PORT:-8787}"
  export PORT="${BACKEND_PORT:-17869}"
  export QILU_SITE_ORIGIN="http://127.0.0.1:$site_port"
  export QILU_DB="$PWD/services/qilu/data/preview-$site_port.sqlite"
  export QILU_PROXY_KEY="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
  hugo --minify --baseURL "$QILU_SITE_ORIGIN/"
  vars="$(mktemp)"
  game_pid=
  cleanup() {
    if [ -n "$game_pid" ]; then
      kill "$game_pid" 2>/dev/null || true
    fi
    rm -f "$vars"
  }
  trap cleanup EXIT
  printf 'QILU_ORIGIN=http://127.0.0.1:%s\nQILU_PROXY_KEY=%s\n' "$PORT" "$QILU_PROXY_KEY" > "$vars"
  node services/qilu/main.mjs &
  game_pid=$!
  wrangler dev --local --ip 127.0.0.1 --port "$site_port" --env-file "$vars"
)
```

Use one preview at a time per checkout. Each port gets a separate database. Keep test accounts out of the public service.

## Session and recovery behavior

- The database enforces unique normalized usernames. Passwords use salted scrypt verification. The service allows four concurrent password operations and up to 24 waiting requests.
- A host-only HttpOnly cookie with a 30-day lifetime is scoped to `/api/qilu/`. HTTPS enables Secure. A separate session tag binds requests to the active login. Normal tabs share a browser session. Signing out revokes that session while an independently authenticated device retains its own.
- Every player receives an individual hand projection. A completed deal is available to its participants. Playback positions and private notes belong to individual accounts.
- Mutations validate the viewer and room state. A request ID deduplicates identical retries for two minutes in the current process. Persisted game and turn checks reject stale plays following a restart. Clients reconcile uncertain actions against the latest state.
- Event streams have independent connection IDs. Clients send a departure notification when backgrounded and periodically check the server clock. A four-second sweep retires streams that have missed checks for more than 15 seconds. Reconnecting restores the player's seat and original server deadline.
- Deploy matching browser and engine builds. When changing a running backend, stop the original instance before restarting on the same volume and check that clients recover an active deal. Retain a consistent database backup before schema changes.

## Tests

```bash
node --test services/qilu/test/restart.test.mjs
```

The restart test creates a disposable SQLite fixture and uses ephemeral loopback ports. For the following opt-in tests, run the preview above on the indicated site port with a fresh database per test environment. The tests create synthetic players and intentionally reject incorrect account and room actions.

| Site port | Command |
| --- | --- |
| 8797 | `node services/qilu/test/session.mjs` |
| 8798 | `node services/qilu/test/load.mjs --users 48 --readers 8 --delay 1000` |
| 8798 | `node services/qilu/test/load.mjs --users 24 --readers 16 --delay 0` |

The load driver uses HTTP with a separate authenticated event stream per player. It checks unique hands, turn order, delivery to all three peers, settlement and profile history. The larger case registers in two cohorts with a pause to respect per-IP limits. Set `--out` to a new JSON file outside the checkout to retain a run. Metrics are closed-loop local observations. Use dedicated staging devices to evaluate external latency.

## Local release checks

Chrome and WebKit completed a four-player deal with touch and desktop viewports, manual room entry, an invitation, clock offsets up to two minutes, delayed acknowledgements, offline recovery, settlement and replay. Additional checks covered conflicting registrations, same-seat races, private notes, stale tabs, independent sessions and bot-filled practice rooms. The restart fixture restored four hands, seats and the turn deadline.

| Scenario | Players / page readers | Tables | Successful mixed requests | Final-peer delivery p95 |
| --- | ---: | ---: | ---: | ---: |
| One second between turns | 48 / 8 | 12 | 8,346 | 41.28 ms |
| Continuous play | 24 / 16 | 6 | 1,184 | 63.96 ms |

Both runs used Node 24.14.0, Hugo extended 0.165.0 and Wrangler 4.176.0 on the same Windows host. The mixed phase counts moves and page or resource requests. The p95 interval runs from action dispatch until the third peer decodes the matching event. These measurements cover local traffic only.
