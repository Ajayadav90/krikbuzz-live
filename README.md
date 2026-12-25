# Krikbuzz Live

Mobile-first real-time cricket application built with React, Node.js/Express, PostgreSQL, native WebSockets, and Gemini AI integration.

## Tech Stack

- **Frontend:** React 19 + Vite 6 + Tailwind CSS 4 (`client/`)
- **Backend:** Node.js (`>=20`) + Express 5 (`server/`)
- **Database:** PostgreSQL via `pg` (versioned SQL migrations under `server/src/db/migrations/`)
- **Realtime:** Native WebSockets via `ws` (`/ws?matchId=<id>&since=<seq>`)
- **Auth:** JWT (`HS256`) + `bcryptjs`
- **AI:** Provider-abstracted Gemini API integration (`AI_PROVIDER=gemini` or explicit `mock`)

## Local Setup

1. Copy environment templates (never commit `.env`):
   ```bash
   cp server/.env.example server/.env
   cp client/.env.example client/.env
   ```
2. Install dependencies:
   ```bash
   npm --prefix server ci
   npm --prefix client ci
   ```
3. Apply database migrations:
   ```bash
   npm --prefix server run migrate
   ```
4. Run automated checks and build frontend:
   ```bash
   npm --prefix server test
   node --test client/tests/*.test.js
   npm --prefix client run build
   ```
5. Start locally (in separate terminals):
   ```bash
   npm --prefix server run dev
   npm --prefix client run dev
   ```

## Operational Endpoints

- `GET /api/health` — Liveness probe (`200 {"status":"ok"}`).
- `GET /health` — Readiness probe with PostgreSQL connectivity (`200` healthy, `503` degraded).

## Deployment

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for production environment variables, reverse-proxy/WebSocket setup, proxy trust configuration, secret handling, and single-instance limitations.

## Required contract

| Method | Path | Auth/response |
|---|---|---|
| GET | /api/health | 200 exact `{"status":"ok"}` |
| POST | /api/auth/signup, /api/auth/login | email/password (signup also name); token and user |
| GET | /api/matches | matches array in object |
| GET | /api/matches/:id/balls?since=0 | ordered `{balls:[...]}`, strict nonnegative integer cursor |
| GET | /api/matches/:id/state | current round, score, recent balls, lastSeq; browser bootstrap |
| WS | /ws?matchId=demo&since=0 | ball frames with type, seq, ball and score; replay then live |
| POST | /api/matches/:id/predictions | fan Bearer token; innings (1/2), over (zero-based), bucket |
| GET | /api/matches/:id/leaderboard | ranked points |
| POST | /api/matches/:id/chat | Bearer token, text; abuse 422, rate limit 429 |
| POST | /api/matches/:id/ask | question; answer |
| POST | /api/matches/:id/simulate | admin Bearer token; idempotent start |

## Test logins

Public evaluators can register any fresh email/name/password in the UI. Signup assigns the fan role. For local testing only use `fan@example.test` / `TestPassword!123` (create this account via signup first). No production admin credentials are published; an operator must explicitly assign the admin role to a privately registered account via trusted database administration, then log in again. Never expose privileged credentials or allow self-promotion.

Set `AI_PROVIDER=mock` for an offline local run; for the live contest deployment set `AI_PROVIDER=gemini` and configure a valid Gemini key and available model on the server. Verify real moderation, commentary and Ask before submitting. Mock is not proof of working LLM integration.

## Feature status / acceptance

| Requirement | Current evidence |
|---|---|
| M1 auth/roles | Signup/login, JWT, fan role, admin-only simulate; regression and contract tests |
| M2 feed/model | Persistent sequence, cricket scoring, demo loop across rounds; isolated database test |
| M3 realtime/replay | Native WS, lossless cursor/replay, bounded queues; local 50-client and reconnect test |
| M4 predictions | Server lock/unique constraint, settlement, cumulative live leaderboard; unit and DB coverage |
| M5 fan chat | Persistence, WS, 5/10s user rate limiter, moderation 422 and fail-closed provider; automated tests, real provider pending |
| M6 AI | Async commentary with explicit provider source/fallback, grounded Ask, unsupported-stat refusal; real Gemini smoke test pending |
| M7 quality | Mobile layout, keyboard/screen-reader basics, loading/error/empty states; automated frontend checks and build; live/manual device checks pending |
| G1 | Redis scaling not implemented |
| G2 | Existing innings-summary endpoint/UI; verify real three-highlight model response and innings-end availability live |
| Bonus | Install manifest and app icons; offline scorecard, push and voice not implemented/verified |

### Reproducible release checks

Run the full server and client suites above. To exercise actual PostgreSQL, create a **fresh empty dedicated database named krikbuzz_test** (not the development or production database), set `TEST_DATABASE_URL` in your shell privately, and run from the repo root:

```sh
node --test server/tests/integration/releaseContract.test.js
```

The isolated test applies migrations, asserts repeat migration safety, tests demo rollover and history retention, prediction lock/settlement, REST cursor, 50 simultaneous same-IP WebSocket connections and reconnect replay. It refuses a nonempty match schema. The integration test is skipped in the default suite without TEST_DATABASE_URL. Release review locally: 286 server checks passed (1 opt-in DB case skipped), all 3 contract tests with a fresh PostgreSQL database passed, 27 client tests passed (including Phase 12.4.4 and round-aware merge regressions), production client build passed. Maximum local 50-client delivery latency observed: 8 ms (one ball; not a public-host benchmark).

## AI usage log

- AI-assisted phase-based review, implementation and verification of the project; original code remains in Git history.
- Release review used ChatGPT to inspect the GitHub snapshot, fill contract gaps, change the demo to retain history across rounds, improve prediction/AI discoverability, constrain generated answers, write the migration and integration tests, and document deployment.
- The developer should review each diff and be able to explain locking, replay, simulator lifecycle, AI trust boundaries, and single-instance trade-offs in the walkthrough. No external model API key was available for this local review.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagram, schema, replay, AI grounding and scaling trade-offs, and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the live release checklist.
