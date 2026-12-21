# Krikbuzz Live

Full-stack real-time application built for a solo full-stack developer competition.

## Tech Stack

- **Frontend:** React + Vite + Tailwind CSS (`client/`)
- **Backend:** Node.js + Express (`server/`)
- **Database:** PostgreSQL via `pg`
- **Realtime:** Native WebSockets via `ws` (planned — Phase 5)
- **Auth:** JWT + `bcrypt` (planned — Phase 3)
- **AI:** Provider-abstracted Gemini API integration (planned — Phase 6)

## Project Status

- **Phase 1 — Repository Scaffold & Environment Safety:** Complete (pending final verification after problem statement lock).
- **Next:** Lock Phase 0 requirements from the complete problem statement, then proceed to Phase 2 (PostgreSQL schema, migrations, and seed).

## Local Setup

1. Copy environment templates (never commit `.env`):
   ```bash
   cp server/.env.example server/.env
   cp client/.env.example client/.env
   ```
2. Install dependencies:
   ```bash
   cd server && npm install
   cd ../client && npm install
   ```
3. Run tests:
   ```bash
   cd server && npm test
   ```
4. Build frontend:
   ```bash
   cd client && npm run build
   ```
5. Start locally (in separate terminals):
   ```bash
   cd server && npm run dev
   cd client && npm run dev
   ```

## Operational Endpoints

- `GET /health` — Reports server status and PostgreSQL connectivity (`200` healthy, `503` degraded).
