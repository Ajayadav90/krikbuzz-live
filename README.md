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
| GET | /api/matches/:id/scorecard | optional deterministic fictional player scorecard for current demo round |
| WS | /ws?matchId=demo&since=0 | ball frames with type, seq, ball and score; replay then live |
| POST | /api/matches/:id/predictions | fan Bearer token; innings (1/2), over (zero-based), bucket |
| GET | /api/matches/:id/leaderboard | ranked points |
| POST | /api/matches/:id/chat | Bearer token, text; abuse 422, rate limit 429 |
| POST | /api/matches/:id/ask | question; answer |
| POST | /api/matches/:id/simulate | admin Bearer token; idempotent start |

## Test logins

Public evaluators can register with a fresh email, name and password meeting the signup policy in the UI. Signup assigns the fan role. For local testing only use `fan@example.test` / `Maple-river-dusk-orbit` (create this account via signup first). No production admin credentials are published; an operator must explicitly assign the admin role to a privately registered account via trusted database administration, then log in again. Never expose privileged credentials or allow self-promotion.

Set `AI_PROVIDER=mock` for an offline local run; for the live contest deployment set `AI_PROVIDER=gemini` and configure a valid Gemini key and available model on the server. Verify real moderation, commentary and Ask before submitting. Mock is not proof of working LLM integration.

## Feature status / acceptance

| Requirement | Current evidence |
|---|---|
| M1 auth/roles | Signup/login, JWT, fan role, admin-only simulate; regression and contract tests |
| M2 feed/model | Persistent sequence, cricket scoring, demo loop across rounds; isolated database test |
| M3 realtime/replay | Native WS, lossless cursor/replay, bounded queues; local 50-client and reconnect test |
| M4 predictions | Server lock/unique constraint, settlement, cumulative live leaderboard; unit and DB coverage |
| M5 fan chat | Persistence, WS, 5/10s user rate limiter, moderation 422 and fail-closed provider; automated tests, real provider pending |
| M6 AI | Async commentary with explicit provider source/fallback, grounded Ask, simulated player leaders, unsupported-stat refusal; real Gemini smoke test pending |
| M7 quality | Mobile layout, persistent light/dark preference, keyboard/screen-reader basics, loading/error/empty states; automated frontend checks and build; live/manual device checks pending |
| G1 | Redis scaling not implemented |
| G2 | Innings summary endpoint/UI refreshes upon completion while opened; verify real three-highlight response live |
| Bonus | Install manifest, versioned service worker, offline saved scorecard, optional speech input; automated logic tests, real browser checks pending; push not implemented |

### Reproducible release checks

Run the full server and client suites above. To exercise actual PostgreSQL, create a **local dedicated database named krikbuzz_test** (not the development or production database), set `TEST_DATABASE_URL` in your shell privately, and run from the repo root:

```sh
node --test server/tests/integration/releaseContract.test.js
```

The isolated test applies migrations, asserts repeat migration safety, tests demo rollover and history retention, prediction lock/settlement, REST cursor, 50 simultaneous same-IP WebSocket connections and reconnect replay. The database-backed tests create and remove a unique temporary schema; they never touch public or existing schemas. They refuse non-local connections and database names other than krikbuzz_test, and are skipped by default without TEST_DATABASE_URL. The second test verifies migration 005 against a legacy round and tests the actual T20 over limit. Release review locally: 286 server checks passed (1 opt-in DB case skipped), all 3 contract tests with a fresh PostgreSQL database passed, 27 client tests passed (including Phase 12.4.4 and round-aware merge regressions), production client build passed. Maximum local 50-client delivery latency observed: 8 ms (one ball; not a public-host benchmark).

## AI usage log

- AI-assisted phase-based review, implementation and verification of the project; original code remains in Git history.
- Release review used ChatGPT to inspect the GitHub snapshot, fill contract gaps, change the demo to retain history across rounds, improve prediction/AI discoverability, constrain generated answers, write migrations and integration tests, implement deterministic simulated player scorecards, the offline app shell, voice-input capability detection, and document deployment.
- The developer should review each diff and be able to explain locking, replay, simulator lifecycle, AI trust boundaries, and single-instance trade-offs in the walkthrough. No external model API key was available for this local review.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagram, schema, replay, AI grounding and scaling trade-offs, and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the live release checklist.

### Demo match format (Phase 13.1.2)

New demo rounds are simulated T20 matches between the fictional Hyderabad Hawks and Mumbai Blazers. An innings ends after 20 overs (120 legal deliveries) or ten wickets; the chase can finish sooner. Wides and no-balls do not consume a legal ball. Ties are reported without a super over. The scoreboard shows legal balls left and the required chase rate. The assistant can answer format, remaining balls and required rate using stored match context. Player-level records are not simulated, so player-specific statistics remain unsupported.

Migration 005 is additive and preserves prior deliveries, predictions and global sequence IDs. An already-started uncapped round finishes under its original rules; the next demo round uses T20. Fresh/empty demo rounds use T20 immediately. No database reset is required.

### Simulated league and match results (Phase 13.1.3)

The public match ID remains `demo` and the simulator continues delivering balls every three seconds. Five fictional fixtures rotate after each completed round (shown as Match N). Migration 006 stores the fixture index on the match and its deliveries; earlier rounds retain Hyderabad Hawks versus Mumbai Blazers. The live scoreboard, commentary, predictions and summaries use the current fixture. The previous completed match result remains visible alongside the new live match, and is reconstructed from stored deliveries when a viewer refreshes. No real-world fixtures or player statistics are claimed. The league is a rotating fixture demo, not a standings or tournament system.

### Compound Ask questions (Phase 13.1.4)

Clear questions about the current fixture and format (including both in one question) are answered directly from the authoritative match context by either provider. For other questions Gemini selects up to four allowlisted question intents in one call; the server renders an answer for each from its recorded data. Unknown intents and unsupported player statistics are refused. This avoids paying for model calls to look up already-known metadata and does not change commentary or moderation. No migration or new environment variables are required.

### Prediction entry and accuracy (Phase 13.1.5)

Fans enter a non-negative whole-number run estimate, and the UI previews the required contest range (0–5, 6–10 or 11+) before submission. Only the three required API fields are sent; the exact typed number is not stored or scored independently. A draft is tied to the match number, innings and over, and cannot silently move to the next target. The server still scores correct ranges at 10 points, adjacent incorrect ranges at 3 and non-adjacent misses at 0, exactly as specified in the contest. Correct-hit counts exclude near misses; the frontend clearly distinguishes all outcomes and continues to use the server's points and leaderboard. No migration or API changes are required.

### Optional event prediction challenge

Alongside mandatory run predictions, authenticated fans can choose whether the next over will contain a wicket, wide, no-ball, four or six (matching the stored delivery event type). An event pick earns 5 points if that event occurs at least once, otherwise 0, settled after the over or innings ends. Points are independent of the contest runs leaderboard; the panel displays the user's event points for the current fixture. Multiple occurrences do not multiply points. The first delivery, including a wide or no-ball, locks the pick. Migration 007 creates an independent event-prediction table and preserves existing data.

Extra endpoints: authenticated `POST /api/matches/:id/event-predictions` with `{innings, over, roundNumber, event}` and `GET /api/matches/:id/event-predictions/me`. The round number prevents an old pick from being submitted to a new fixture. The original runs API and its 10/3/0 scoring are unchanged.

### Unified prediction experience

The Predict Next Over panel now takes one run estimate and an optional wicket, wide, no-ball, four or six pick, then saves them together. The atomic endpoint `POST /api/matches/:id/combined-predictions` accepts `{innings, over, bucket, roundNumber, event}` where event may be null or omitted. Both inserts share the same match row lock and commit or roll back together, and the exact typed run estimate still maps to the required contest bucket. Existing standalone endpoints remain supported. `GET /api/matches/:id/combined-predictions/me` returns both personal histories from one current-fixture snapshot; the UI pairs entries by round, innings and over, including legacy event-only entries.

The public `GET /api/matches/:id/combined-leaderboard` ranks by total of all rounds' runs and event points, with both types of points shown separately. The required `/leaderboard` remains exactly the runs-only contest ranking; no bonus event points enter it. Event points are 5/0, while mandatory runs scoring remains 10/3/0. The same WebSocket refreshes the combined board after either scoring notification; reconnecting also refreshes via HTTP. No migration beyond 007 is needed.

### Account experience and theme

- Use the sun/moon button in the header to switch between light and dark themes. The browser stores the preference locally, without requiring an account.
- Signup offers confirmation, independent eye-icon visibility controls and password screening in both the client and server. New registrations require at least 8 characters (up to bcrypt's existing 72 UTF-8 byte limit); a small local denylist and pattern checks reject common, repeated, sequential and account-related passwords. The meter reports whether the policy is met, not a guarantee of strength. Unique passphrases are allowed; character-class rules are not required. Login accepts existing credentials unchanged, and signup/login JSON shapes are unchanged. Automated signup clients must now provide an acceptable password. A comprehensive compromised-password dataset or breach API is not included.
- Open the account panel from your name in the header to see your name and email address. Signup takes you straight back to the match. Email/password sign-in with JWT remains the mandatory contest authentication flow; no email OTP or external email service is required.
- Migration `008_email_verification.sql` is retained for database migration history. Its unused email-verification fields/table are left intact; Phase 13.4 does not require a new migration.
- Password reset, compulsory MFA, social sign-in and cross-device theme synchronization are not implemented.

### Phase 14 — Player scorecards and bonuses

- The demo fixture uses a stable, explicitly fictional squad for each team. The backend walks committed deliveries in sequence to assign batting order, strike changes, dismissals, legal balls faced, boundaries, bowling rotation, extras, fall of wickets and latest partnership. Batting runs plus team extras reconcile with the team total. Bowling runs exclude byes/leg-byes. All WICKET outcomes credit the bowler; run-outs and other dismissal types are not separately modeled. These identities are deterministic simulated attributions, not independently persisted player IDs or live real-world players.
- The optional public `GET /api/matches/:id/scorecard` returns a round-scoped player scorecard. The collapsible panel only polls when expanded (and visible); it refreshes approximately every six seconds, independent of the original WebSocket ball payload. The Ask assistant supports “Who is the top scorer?” and “Who has taken the most wickets?” from the same calculated snapshot and identifies ties. Specific unknown player or real-world questions remain unsupported.
- Production build generates a versioned service worker precaching the static app shell and hashed assets. A separately stored public team scorecard contains the last score, current-round recent balls, fixture, previous result and timestamp; the optional player card is saved after opening it. No private API responses, auth tokens, chats or questions enter the service-worker or scorecard cache. Offline reload displays explicitly stale score data; cached scores never hydrate the prediction eligibility or replay cursor.
- On browsers with speech recognition, the mic button fills a bounded editable question after permission; it never automatically submits. The browser's recognition service may need a network connection. Typing remains available. G2 requests three grounded highlights for completed innings and automatically refreshes the visible selected summary once on innings completion. Wicket push notifications and Redis scaling were not implemented.
- Phase 14 changes no required endpoint shapes, scoring rules, database migrations, production environment settings or core WebSocket replay protocol.
- Public deployment smoke test (read-only, fifty sockets on one test machine; not a geographically distributed benchmark): `node server/scripts/live-smoke.mjs https://<backend> https://<frontend>`. Run after both components are deployed. It checks health, demo, player scorecard, delivery spread across 50 simultaneous sockets and ordered missed-ball replay. Timestamp-based latency depends on clock synchronization.
