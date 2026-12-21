# Qilu Guandan service guide

## Production topology

Hugo serves the player at `/games/qilu-guandan/` and the Three.js build at `/play/qilu-guandan/`. The player accepts `?mode=online` or `?room=123456`. Guest practice and its records stay in the browser.

[Static asset routing](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) sends `/api/qilu/*` to `services/qilu/worker.mjs` first. The gateway checks the exact origin, method and route, limits request sizes and passes only game headers and the session cookie. API responses use private caching directives. Production requests must use `https://chengyu.eu`. The runtime supplies the client address for rate limiting.

`QILU_GAME.getByName('chengyu.eu')` selects a single instance of `QiluGame`. All networks reach the same room directory, account store and score ledger. This lets the existing rules engine update a room, history and results in one synchronous [SQLite transaction](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/). The first deployment creates the namespace with the `qilu-v1` migration in `wrangler.jsonc`. Cloudflare manages its storage. No external database, upstream host or production proxy credentials are required.

- `services/qilu/game.mjs` handles account sessions, streams, private state projections and actions. `engine/` contains the shared rules, timers, results and replay logic.
- `cloud.mjs` manages the object lifecycle. With event streams open, a 100 ms timer advances due turns. [Durable alarms](https://developers.cloudflare.com/durable-objects/api/alarms/) cover inactive deadlines, room maintenance and daily settlement at midnight in China. The store catches up missed settlements on startup.
- `durable-store.mjs` adapts the shared SQLite queries to object storage, including binary verifiers, named parameters, transaction boundaries and row counts. A cold start reserves the code and seats of dormant free-practice deals older than a day. Their cards and recordings load when a participant returns.

## Session and recovery behavior

The database enforces unique normalized usernames. Password verification uses salted scrypt through [Node.js compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/crypto/). The object permits one operation at a time with up to 24 waiting requests. The optional local Node server permits four at once. A 30-day, host-only session cookie uses HttpOnly, SameSite Strict and the `/api/qilu/` path. HTTPS adds Secure. The database stores a digest of each session token. A separate session tag binds API calls to the active login.

Each player receives only their own hand during play. Participants can review a completed deal with all four hands. Review notes and playback positions belong to individual accounts. Ordinary tabs in one browser profile share a login. Signing out revokes that session while other devices keep their independent logins.

The service checks the viewer, room revision, game ID and turn sequence as applicable. Identical retries with the same request ID are deduplicated for two minutes in the current runtime. Persisted turn checks reject stale plays after a restart. Clients reconcile uncertain actions against fresh server state.

Each event stream has its own connection ID. Clients send departure notifications when backgrounded and periodically check the server clock. A four-second sweep retires streams missing checks for over 15 seconds. Reconnecting restores the existing seat and deadline. Timed play continues during disconnection. Explicitly leaving an active game counts as a forfeit.

## Local preview and tests

Use Hugo extended, Wrangler 4 and Node.js 24. Run this example in a Bash shell from the repository root. Select `8787` for manual play, `8797` for the session suite or `8798` for the load driver. Choose a fresh local storage path for a clean test. Close the server before switching ports in the same checkout.

```bash
port=8787
hugo --minify --baseURL "http://127.0.0.1:$port/"
wrangler dev --local --ip 127.0.0.1 --port "$port" --persist-to ".wrangler/qilu-$port"
```

The local object is named `local-game`. Keep `QILU_ORIGIN` unset to exercise this path. Test accounts and game data stay in the preview directory. Never copy a local database into `public/` or point the test drivers at public infrastructure.

| Environment | Command |
| --- | --- |
| Disposable Node SQLite fixtures | `node --test services/qilu/test/restart.test.mjs` |
| Local Worker on 8797 | `node services/qilu/test/session.mjs` |
| Local Worker on 8798 | `node services/qilu/test/load.mjs --users 8 --readers 3 --delay 200` |
| Production bundle validation | `hugo --gc --minify` then `wrangler deploy --dry-run` |

The session suite exercises conflicting registrations, session isolation, competing joins, private hands, stale actions, a full deal, history and notes. The load driver uses a separate authenticated event stream per player. It checks hands, turn order, updates to all three peers, settlement and profile history. Set `--out` to a new JSON file outside the checkout to retain a run.

For existing desktop previews only, `services/qilu/main.mjs` can open a private SQLite file via `QILU_DB`. Set `QILU_SITE_ORIGIN` to the exact local website origin and `PORT` to the backend loopback port. Supply an ephemeral random `QILU_PROXY_KEY` to both processes and `QILU_ORIGIN=http://127.0.0.1:<backend-port>` to local Wrangler. Only the loopback gateway accepts this path. Run one Node process per file and keep credentials out of version control.

## Release checks and operations

Workers Builds publishes the static site and object from `main`. Keep the Worker, class, namespace, binding and object name stable. Preserve [migration history](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/). Plan a storage recovery point before a schema change. For a code regression, deploy a known compatible implementation while retaining the active binding, migration and database. A Git backup contains source code only.

1. Check the Cloudflare build and the existing homepage, post and game routes. Verify that `GET /api/qilu/health` returns HTTP 200 and `{"game":"qilu-guandan","online":true}`.
2. Check registration, sign-out and sign-in, then join one room from separate connections. Verify private cards, a move, disconnection and recovery. Use dedicated test identities and close the room afterwards.
3. Watch request failures, authentication latency, storage growth and [usage limits](https://developers.cloudflare.com/durable-objects/platform/limits/). One object is a shared capacity and availability boundary. The engine's 500 active table guard is a logical limit. Measure sustained traffic and review [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) before increasing the audience.

The local release run used Wrangler 4.176.0, Node 24.14.0 and Hugo extended 0.165.0 on Windows. Two tables with eight players and three simultaneous page readers completed 654 mixed requests, including 151 turns, with zero errors. The p95 time from dispatch to the last of three peers was 22.98 ms with 200 ms between turns. These figures measure loopback traffic. They exclude internet latency and production resource limits.

Additional checks used Chromium and WebKit with separate sessions, desktop and touch input, delayed responses and offline recovery. A local workerd restart restored the four sessions, hands, turn sequence and deadline. A second restart preserved logout, and alarms advanced a game without a connected browser.
