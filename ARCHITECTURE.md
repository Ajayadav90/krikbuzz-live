# Krikbuzz Live — architecture

## System diagram

```mermaid
flowchart LR
  Fan[React mobile-first client] -->|HTTPS REST /api| API[Express API]
  Fan <-->|WSS /ws?matchId=demo&since=seq| Hub[Native WebSocket hub]
  Sim[Single demo simulator] --> Tx[Ball transaction + cricket rules]
  API --> DB[(PostgreSQL / Neon)]
  Tx --> DB
  Tx -->|after commit| Hub
  Tx --> Settlement[Over settlement]
  Settlement --> DB
  Settlement --> Hub
  Tx -.-> Commentary[Async outcome commentary]
  Commentary --> AI[Gemini]
  Commentary --> DB
  Commentary --> Hub
  API -->|validated intent and moderation| AI
```

The deployment has one Render Web Service for Express, simulator and WebSocket hub, a separate Render Static Site for the Vite bundle, and Neon PostgreSQL. No Redis, queues or extra runtime dependencies are required at the current scale.

## Persistent data and invariants

| Table | Important fields and invariants |
|---|---|
| users | UUID, unique email, password hash, role (fan/admin; legacy user/scorer accepted by auth) |
| matches | Stable ID (`demo`), title, status, current round_number, max_overs and fixture_index |
| balls | match_id, globally increasing seq per match, round_number, innings, over_number, ball_number, event_type, runs, extras, total_runs, commentary, commentary_source, max_overs, fixture_index; unique (match_id, seq) |
| predictions | user_id, match_id, round_number, innings, over_number, bucket, points and scoring metadata; unique per fan per round/innings/over |
| event_predictions | Independent next-over event picks, unique by user/match/round/innings/over; separate 5/0 points |
| chat_messages | match/user reference, moderated text, creation timestamp |
| email_verification_challenges | Retained migration 008 data structure; optional email verification was removed from the current signup flow |
| schema_migrations | Applied migration filenames; prevents rerunning SQL |

Two innings follow stored deliveries. Wides and no-balls count toward total runs but not legal overs; a new demo round is T20 (120 legal deliveries per innings), ending when the side is all out, reaches the overs cap, or completes a chase. Migration 005 keeps an already-started uncapped round under its original rules and enables T20 at the next rollover; per-ball max_overs preserves the rules of historical replay. A tie is possible; no super-over is simulated. Run rate uses legal delivery count. Over numbers are zero-indexed in the API, displayed one-indexed in the UI. The simulator restarts a completed demo round automatically, retaining all old balls and predictions; only the active round contributes to the scoreboard, and global sequence IDs never reset. Leaderboard points accumulate across demo rounds. Historical rows remain replayable.

## Realtime and recovery

1. Simulator derives the next legal position and inserts a ball in a PostgreSQL transaction. A `FOR UPDATE` lock on the match serializes ball writers and prediction submissions. Score snapshot is computed from the committed round.
2. The committed ball is sent immediately to the room. Over settlement follows; asynchronous commentary never gates ball delivery.
3. A reconnecting browser supplies its last applied global sequence. The hub registers a replaying client, reads history in ascending order, reconstructs round-local score snapshots, queues live events during replay, skips duplicates and drains the queue before switching to live. Backpressure, heartbeat and connection caps protect the process; a disconnected viewer can reconnect with the cursor.
4. New browser sessions use `GET /api/matches/demo/state` (active round score, recent feed, lastSeq), then connect with the returned cursor. This avoids fetching years of history just to show the current board. `GET /api/matches/:id/balls?since=N` remains the lossless history endpoint.
5. A round notification clears the current score and feed without resetting the cursor. A ball's round_number also handles reconnect across a boundary.

## Prediction and chat correctness

The same parent row lock prevents accepting a prediction concurrently with the first delivery of its over. Server validation rejects duplicates, started/previous overs, ineligible innings and terminal matches. Database uniqueness is the final constraint. Six legal balls (or an innings-ending partial over) trigger idempotent settlement: exact/adjacent/other gives 10/3/0. Unscored rows alone are updated, and a leaderboard event follows. The unified UI can submit a run estimate mapped to a required bucket plus an optional wicket, wide, no-ball, four or six pick atomically under the same lock. Event points are 5/0 and remain separate from the mandatory runs-only leaderboard; the optional combined leaderboard displays both.

Chat uses Bearer JWT, validation, a bounded per-user limiter (5 submissions/10 seconds), and configured moderation. Abuse returns 422, moderation outage returns 503 rather than admitting unmoderated text. Approved messages are persisted before fan-out. Auth uses bcrypt hashes and signed JWTs; signup assigns fan and never accepts client-selected admin.

## AI trust boundary

- Commentary starts with a deterministic event line on the committed ball. A nonblocking Gemini call receives only the delivery event, bat runs and extras. Equal outcomes share a bounded generated-line cache; a successful result updates that sequence and emits a separate commentary event. Invalid numeric claims, timeout or provider failure keep the factual fallback. A generated line is not a full match narrative; semantic model output still needs live quality checks.
- For Ask, the LLM classifies into a fixed supported intent or UNKNOWN; the server builds the response using recorded state and statistics. No model-generated numbers are returned. The simulated player scorecard is deterministically derived from the fixed fictional squad and full committed delivery sequence; top scorer and wicket leader answers use that derived data, including ties. Arbitrary player-specific or real-world statistics are refused rather than guessed.
- Gemini moderation and innings summary also use bounded provider operations. Mock mode is explicitly selectable for local tests, never a silent substitute for production Gemini.

## Trade-offs / 100,000 fans

The first bottlenecks would be a single event loop, socket memory/network egress, replay queries and fan-out. Rate limiter state and simulator timers are process-local; adding instances today would duplicate simulation and lose cross-process fan-out. For scale, separate a single/leader-elected simulator, commit events to durable storage, use Redis pub/sub for cross-instance broadcast (not the source of replay truth), shared rate limiting, bounded replay batches or snapshot checkpoints, and load-balance WebSocket connections. Measure delivery p95/p99, reconnect backlog, DB write/lock latency, per-instance socket count, egress and CPU. Redis/G1 is not implemented.

At three-second cadence continuous operation produces about 28,800 deliveries per day. Retaining every delivery grows storage indefinitely. Monitor DB storage/compute quota and hosting uptime; do not silently truncate history to fit free plans. Free-service sleeping or quota exhaustion can break always-live behavior; the deployed service must be measured.

## Verification

See README for the current contract coverage and reproducible isolated PostgreSQL + 50-client test. In the public smoke test on 26 December 2026, the health/match/scorecard contract, 50-client fan-out and ordered reconnect replay passed. The maximum cross-client arrival spread was 309 ms; the largest client receipt minus stored timestamp was 2,240 ms, which is sensitive to clock alignment. Neither the local timing nor the spread alone proves the contest's absolute one-second public latency bound. Final live feature/provider checks remain separate.

The free Render backend can spin down while idle, pausing the in-process simulator; the next visit wakes the service and the simulator resumes from persistent Neon data. A manual mobile test after approximately 20 minutes idle recovered within about 1–2 minutes without a redeploy. This is demonstrated automatic cold-start recovery, not an always-on uptime guarantee. `/api/health` reports liveness; `/health` additionally checks PostgreSQL readiness. HTTP health probes can help identify failures but do not eliminate free-tier sleep.

**Fixture rotation and result retention.** The persisted `fixture_index` is updated atomically with demo round rollover under the match row lock and copied to each committed ball. A static server-owned fictional fixture catalog provides display names; replay uses the historic ball index. Completed score snapshots include a compact result derived from the persisted innings aggregates. The bootstrap state endpoint can reconstruct the immediately preceding round's result from its balls. The client retains the latest completed result separately from the current score and replay cursor, so the next match begins without changing the required simulator cadence. Non-ball round events cannot advance the delivery cursor. No standings or additional infrastructure is needed. The fictional roster is a static catalog, not external cricket data.

**Player projection and offline boundary.** `playerScorecard.js` reads the current round’s full delivery history, assigns fictional players in fixed batting order and rotates five bowlers by over number. It accounts for legal-delivery strike changes, physical runs (not the wide/no-ball penalty), and wickets. No player identities are sent in repetitive replay frames; the on-demand scorecard and Ask use the same deterministic projection. This deliberately models a simplified T20 match, not all real cricket dismissal types. The optional frontend caches only the public display snapshot locally, while the service worker caches the versioned static build. Offline data is labeled stale and never seeds the authoritative WebSocket cursor, auth or prediction state. On reconnect, fresh server state and ordered replay remain authoritative.
