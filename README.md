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
   npm --prefix server install
   npm --prefix client install
   ```
3. Apply database migrations:
   ```bash
   npm --prefix server run migrate
   ```
4. Run automated checks and build frontend:
   ```bash
   npm --prefix server test
   node --test client/tests/matchState.test.js client/tests/phase951.test.js client/tests/phase103.test.js client/tests/phase104.test.js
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
