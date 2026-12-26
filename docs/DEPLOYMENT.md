# Krikbuzz Live — Deployment Guide

> **Status note:** This guide prepares Krikbuzz Live for production deployment. No cloud deployment has been executed or verified against a remote hosting environment as part of this release review.

## 1. Runtime Requirements

- **Node.js:** `>= 20` (`server/package.json` `engines.node`; verified locally on Node `v24.11.0`)
- **npm:** Bundled with Node.js (verified locally on npm `11.6.1`)
- **PostgreSQL:** Modern supported PostgreSQL release (the release contract was tested with isolated PostgreSQL; verify your hosted version)
- **Process model:** Single backend Node.js process (see [Section 8](#8-single-instance-limitations))

No additional runtime dependencies or build tools are required for the backend.

## 2. Environment Variables

Use `server/.env.example` and `client/.env.example` as templates. Never commit real `.env` files (already excluded by `.gitignore`).

### Backend (`server/`)

| Variable | Required in prod | Default | Notes |
|---|---|---|---|
| `NODE_ENV` | Yes (`production`) | `development` | Enables strict production validation and redacts unhandled error details |
| `PORT` | No | `5000` | Integer `1`–`65535` |
| `HOST` | No | *(Node default)* | Optional bind IP/hostname (e.g., `0.0.0.0` in containers, `127.0.0.1` behind a local proxy) |
| `DATABASE_URL` | **Yes** | *(none)* | Valid `postgres://` or `postgresql://` connection string (do not commit) |
| `CORS_ORIGIN` | **Yes** | `http://localhost:5173` | Comma-separated exact `http(s)` origins with **no paths or trailing slashes**; `*` is rejected in production. Shared by Express CORS and WebSocket `Origin` checks |
| `JWT_SECRET` | **Yes** | *(none)* | Minimum 32 random characters; placeholder from `.env.example` is rejected in production |
| `JWT_EXPIRES_IN` | No | `7d` | Positive integer seconds or duration string (`7d`, `24h`, `30m`, `60s`, `1500ms`, `1w`, `1y`) |
| `TRUST_PROXY` | No | `false` | `false` (directly exposed) or non-negative integer hop count (`0`, `1`, `2`, ...) |
| `TRUSTED_PROXY_IPS` | When `TRUST_PROXY > 0` | *(empty)* | Comma-separated exact IPv4/IPv6 addresses or CIDR ranges of authorized reverse proxies. Empty trusts **zero** proxies |
| `WS_MAX_CONNECTIONS` | No | `500` | Global concurrent WebSocket connection cap (`1`–`50000`) |
| `WS_MAX_CONNECTIONS_PER_IP` | No | `100` | Per-IP concurrent WebSocket connection cap (`1`–`10000`) |
| `AI_PROVIDER` | No | `gemini` | `gemini` or `mock` (never silently falls back from `gemini` to `mock`) |
| `ALLOW_MOCK_AI_IN_PRODUCTION` | No | `false` | Must be explicitly set to `true` to allow `AI_PROVIDER=mock` when `NODE_ENV=production` |
| `GEMINI_API_KEY` | Recommended for `gemini` | *(none)* | If missing in `gemini` mode, startup logs a warning and `/ask`, `/summary`, and chat moderation fail closed with HTTP `503` |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Non-empty Gemini model identifier matching `[A-Za-z0-9._-]+` |

### Frontend (`client/`)

Vite reads `VITE_*` variables at **build time** (never put server secrets in `VITE_*` variables — they are bundled into client JavaScript).

| Variable | Notes |
|---|---|
| `VITE_API_BASE_URL` | Backend API origin with no trailing slash (e.g., `https://api.example.com`). Leave empty when a reverse proxy serves `/api` from the same origin as the SPA |
| `VITE_WS_URL` | Backend WebSocket origin with no trailing slash (e.g., `wss://api.example.com`). Leave empty when a reverse proxy upgrades `/ws` on the same origin |

## 3. PostgreSQL Setup & Migrations

1. Provision a PostgreSQL database (and enable TLS in `DATABASE_URL` when connecting over a network, e.g., `?sslmode=require` as supported by your host).
2. Configure `DATABASE_URL` in the server environment (or `server/.env` on the host; never committed).
3. Apply versioned migrations:

   ```bash
   npm --prefix server run migrate
   ```

   Migrations execute transactionally in lexicographic order and are recorded in `schema_migrations`, so re-running the command is idempotent:
   - `001_initial_schema.sql` — creates the initial database tables, constraints, and indexes.
   - `002_seed_demo_match.sql` — seeds the `demo` match idempotently.
   - `003_prediction_scoring.sql` — adds prediction scoring metadata columns and consistency constraints.
   - `004_demo_rounds_and_fan_role.sql` — adds round-aware predictions/balls, commentary source and fan role; retains existing history.
   - `005_demo_t20_format.sql` — adds T20 over limits.
   - `006_demo_league_fixtures.sql` — adds simulated league fixtures and results.
   - `007_event_predictions.sql` — adds optional event predictions.
   - `008_email_verification.sql` — historical migration; unused verification columns/table retained to preserve migration history.

4. Use a local dedicated `krikbuzz_test` database via `TEST_DATABASE_URL` for database-backed tests; never run tests against production data. The release tests use unique temporary schemas and clean them up.

## 4. Build & Startup

### Backend

```bash
npm --prefix server ci --omit=dev
npm --prefix server run migrate
npm --prefix server start
```

Startup behavior:
- Environment variables are validated immediately before creating the DB pool or binding the port; invalid configuration exits non-zero without printing secret values.
- Safe non-fatal warnings are logged at startup when `GEMINI_API_KEY` is missing, `AI_PROVIDER=mock` is active, `TRUST_PROXY`/`TRUSTED_PROXY_IPS` are mismatched, `WS_MAX_CONNECTIONS_PER_IP > WS_MAX_CONNECTIONS`, or production `CORS_ORIGIN` includes `http://`.
- If the `demo` match is already `completed`, startup advances to a fresh round with the same ID and global sequence. An explicitly abandoned match remains terminal.
- `SIGINT` and `SIGTERM` trigger idempotent graceful shutdown (simulator -> WebSocket hub with code `1001` -> HTTP server -> PostgreSQL pool). Unhandled rejections/exceptions trigger fatal shutdown with a bounded failsafe timeout and exit code `1`.

### Frontend

```bash
npm --prefix client ci
npm --prefix client run build
```

Deploy the generated static `client/dist/` directory behind your HTTPS static host or reverse proxy with SPA fallback to `index.html`.

## 5. Reverse Proxy Requirements (HTTP & WebSocket)

Terminate TLS at your reverse proxy and forward to the backend (`http://<HOST>:<PORT>`):

- **HTTP routes:** Forward `/api/*` and `/health` (and set `X-Forwarded-For` / `X-Forwarded-Proto`).
- **WebSocket route:** Forward `/ws` with HTTP/1.1 upgrade headers:
  - `Upgrade: websocket`
  - `Connection: upgrade` (or connection-upgrade map)
  - `Host` preserved
  - `Origin` preserved (checked against `CORS_ORIGIN`)
  - Proxy read/send timeouts long enough for persistent connections (the server sends WebSocket `ping` heartbeats every 30 seconds).
- **Request body limits:** Backend enforces a `100kb` JSON body limit (`413 PAYLOAD_TOO_LARGE`).

### Proxy Trust Configuration

Express HTTP rate limiting (`req.ip`) and WebSocket per-IP connection limits share the exact same allowlist matcher:

- **Directly exposed (no proxy):** `TRUST_PROXY=false` and `TRUSTED_PROXY_IPS=` (empty). All `X-Forwarded-For` headers are ignored.
- **Behind 1 authorized proxy (e.g., local Nginx):** `TRUST_PROXY=1` and `TRUSTED_PROXY_IPS=127.0.0.1,::1` (replace with your actual proxy IP or CIDR subnet).
- **Behind multiple hops (e.g., CDN -> LB -> app):** Set `TRUST_PROXY` to the exact hop count and list only authorized proxy peer IPs/CIDRs in `TRUSTED_PROXY_IPS`.
- Private/loopback addresses are **not** implicitly trusted; `TRUST_PROXY > 0` with an empty `TRUSTED_PROXY_IPS` safely trusts zero peers and logs a startup warning.

## 6. Health & Readiness Endpoints

| Endpoint | Purpose | Healthy response | Unhealthy response |
|---|---|---|---|
| `GET /api/health` | **Liveness** (exact contract; does not query PostgreSQL) | `200 {"status":"ok"}` | *(Process unreachable)* |
| `GET /health` | **Readiness** (runs `SELECT 1` on PostgreSQL pool) | `200 {"status":"ok","service":"krikbuzz-live-api","timestamp":"...","database":{"status":"connected"}}` | `503 {"status":"degraded",...,"database":{"status":"error","code":"<DB_ERROR_CODE>"}}` or `{"status":"not_configured"}` |

Point container/orchestrator liveness probes at `/api/health` and load-balancer readiness checks at `/health`.

## 7. Secret Handling

- `.gitignore` excludes `.env`, `.env.*` (while allowing `.env.example`), `node_modules/`, `dist/`, `build/`, and `coverage/`.
- Inject secrets (`DATABASE_URL`, `JWT_SECRET`, `GEMINI_API_KEY`) via your platform's secret manager or runtime environment variables — never commit them or place them in `client/.env*`.
- Generate `JWT_SECRET` with a cryptographically secure RNG (e.g., `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`).
- Error messages and startup diagnostics never print secret values, API keys, or connection strings.

## 8. Single-Instance Limitations

The current backend keeps the following state in process memory and is designed for a **single backend instance**:

- Auth, chat, AI ask, and summary **rate limiters** (bounded in-memory sliding windows).
- WebSocket **connection counters, per-IP caps, and match rooms**.
- Innings summary **cache** and in-flight request deduplication.
- The demo **ball simulator** timer loop.

Before scaling horizontally beyond one instance, replace these with shared infrastructure (e.g., Redis pub/sub and rate limiting, plus external/leader-elected simulation).

## 9. Free Hosting Configuration (Render Free + Neon Free)

The proposed free-tier setup uses a Render Free Static Site (`client/`), a Render Free Web Service (`server/`), and Neon Free PostgreSQL.

### Render Free Web Service

- **Root Directory:** `server` · **Build:** `npm ci --omit=dev` · **Start:** `npm run migrate && npm start`
- **Health check path:** `/health` (checks PostgreSQL readiness); `/api/health` is the exact contest liveness endpoint.
- **Recommended initial settings:**
  - `WS_MAX_CONNECTIONS=150`
  - `WS_MAX_CONNECTIONS_PER_IP=150`
  - `TRUST_PROXY=false`
  - `TRUSTED_PROXY_IPS=` *(leave empty initially)*
- **Shared-IP limitation:** With `TRUST_PROXY=false` behind Render's reverse proxy, multiple visitors may share the proxy's peer IP. Raising `WS_MAX_CONNECTIONS_PER_IP` to match `WS_MAX_CONNECTIONS` avoids false `429` rejections for concurrent WebSocket viewers while remaining globally capped. However, HTTP per-IP rate limits (`signup`, `login`, `/ask`, `/summary`) remain shared across visitors behind the proxy (chat limiting uses authenticated `user_id` and is unaffected).
- Do **not** blindly set `trust proxy: true` or trust arbitrary `X-Forwarded-For` / `CF-Connecting-IP` headers without first verifying the exact proxy trust boundary and header overwriting behavior in your deployed environment.

### Neon Free PostgreSQL

- **Connection string:** Set `DATABASE_URL` with `sslmode=verify-full` (no conflicting manual `ssl` object is passed to `pg.Pool`).
- **Scale-to-zero wake-up:** Neon Free suspends inactive computes and the first connection after inactivity may take several seconds to wake. The backend pool uses `connectionTimeoutMillis: 15000` (15 seconds) while keeping `max: 10` and `idleTimeoutMillis: 30000` so idle clients release cleanly.

### Render Static Site

- Root directory: `client`; build command: `npm ci && npm run build`; publish directory: `dist`.
- Build-time `VITE_API_BASE_URL=https://<backend-host>`, `VITE_WS_URL=wss://<backend-host>`; set the frontend HTTPS origin in server `CORS_ORIGIN` exactly.
- Set SPA rewrite from `/*` to `/index.html` if client routing needs it. Never put API keys or database URLs into frontend variables.

### Release gates — do not submit before completing these

- [ ] Review and merge the tested changes; backup existing database if upgrading. Confirm migrations 001–008 are applied successfully (fresh Neon DB is simplest). Do not run test suite against this DB.
- [ ] Set database URL, random JWT secret, Gemini key/model, production mode, CORS origin and websocket caps on Render. Keep mock disabled in production.
- [ ] Verify `/api/health` exact JSON and `/health` ready, current demo state and global sequence advancing with a ball every ~3s over a sustained window.
- [ ] Incognito mobile/desktop sign up/log in, verify fan cannot simulate, privately test admin. Test reload and network reconnect across more than one delivery, including a round boundary.
- [ ] On the public backend, connect 50 clients simultaneously; measure maximum latency to every client for multiple balls, then disconnect/rejoin with last seq. Check for 1013/429, gaps, duplicates and out-of-order delivery.
- [ ] Predict before an over; verify duplicate and late prediction 409, exact/adjacent score, live leaderboard, and eligibility after rollover.
- [ ] Post safe chat from two fans, abuse returns 422, sixth message within 10s limited, conversation visible to both. Confirm real Gemini commentary source and factual Q&A/refusals: top scorer and wicket leader must agree with the current simulated scorecard; unsupported real-world statistics must be refused. Check provider quota/errors.
- [ ] Review mobile/keyboard accessibility and loading/empty/error states; open a scorecard once, wait for the production service worker to activate, disconnect/reload, confirm saved score and timestamp, reconnect, and check recovery. Try the voice button in a compatible browser and review the transcript before Ask.
- [ ] Confirm public repo, README, architecture, AI usage disclosure, and scan entire commit history for secrets. Rotate any credential found; do not publish test/production admin credentials.
- [ ] Check uptime, free tier limits and cold-start behavior through the contest service window. Continuous simulation can consume ~28,800 rows/day and keeps the DB active. No guarantee of free hosting capacity/always-live uptime; if the chosen plans sleep or exhaust quota, choose an allowed always-on configuration or document limitation. Do not submit until actual public URL works independently of your device.

### Signup policy (Phase 13.4)

New signup requires at least eight Unicode characters, no more than 72 UTF-8 bytes, and local screening for common, repeated, sequential or account-related passwords. The public request/response shape is unchanged; existing users can still log in with their original password. The green meter indicates the project policy is met, not a security guarantee; longer unique passwords are recommended. The client and server copies are tested for parity. This is limited local screening, not comprehensive breached-password detection.

Email OTP delivery, routes and configuration were removed because the contest does not require email ownership verification. Signup requires no additional provider or environment variable. Retain migration 008 as historical; it does not need to be rolled back, and no new database migration is needed. Any previously set Brevo variables are now unused and may be removed from the server environment.

### Phase 14 production verification

No new migrations or provider configuration. The Render Static Site build emits `dist/sw.js`; keep the publish directory as `dist`. After both services deploy the same Git commit:

1. Open the backend health endpoint and frontend in a fresh private window. Wait for the live score, use the player scorecard, compare total runs and Ask the Match's top-scorer answer at the same snapshot. Check both innings, extra deliveries and round rollover.
2. Run `node server/scripts/live-smoke.mjs https://<server> https://<client>` from the project root with server dependencies installed. This reads only public state and connects 50 clients; it measures arrival spread and prints timestamp-relative latency (clock skew possible). Stop if the free service is overloaded and investigate before retesting.
3. Play live in a supported browser; after a service worker is active, expand the scorecard so its snapshot is saved, then disable network and reload. Verify the app shell opens and the score is marked not live with a saved timestamp. Restore network and confirm the scoreboard advances without gaps. The feature is an offline scorecard, not offline predictions/chat/AI.
4. In a speech-recognition-capable browser, grant microphone permission after hitting Speak question. Check the editable transcript and Ask AI. Verify manual typing still works if permission/recognition is unavailable.
5. Verify three highlights on the completed selected innings and run real Gemini moderation/commentary tests. Complete all release gates above before locking the contest links. No claim of real voice/offline/production latency verification is made by the automated tests alone.
