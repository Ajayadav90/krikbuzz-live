-- 001_initial_schema.sql
-- Initial PostgreSQL schema for Krikbuzz Live.
-- Uses gen_random_uuid() (built into PostgreSQL 13+; no extensions required).

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (btrim(name) <> ''),
  email TEXT NOT NULL CHECK (btrim(email) <> ''),
  password_hash TEXT NOT NULL CHECK (btrim(password_hash) <> ''),
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'scorer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_users_email UNIQUE (email)
);

-- Enforce case-insensitive email uniqueness alongside the exact UNIQUE constraint.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower
  ON users (LOWER(email));

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY CHECK (btrim(id) <> ''),
  title TEXT NOT NULL CHECK (btrim(title) <> ''),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'completed', 'abandoned')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_matches_status_created_at
  ON matches (status, created_at DESC);

CREATE TABLE IF NOT EXISTS balls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq > 0),
  innings SMALLINT NOT NULL CHECK (innings IN (1, 2)),
  over_number SMALLINT NOT NULL CHECK (over_number >= 0),
  ball_number SMALLINT NOT NULL CHECK (ball_number >= 1),
  runs SMALLINT NOT NULL DEFAULT 0 CHECK (runs >= 0),
  extras SMALLINT NOT NULL DEFAULT 0 CHECK (extras >= 0),
  total_runs SMALLINT NOT NULL DEFAULT 0 CHECK (total_runs = runs + extras),
  event_type TEXT NOT NULL CHECK (btrim(event_type) <> ''),
  commentary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_balls_match_seq UNIQUE (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_innings_over
  ON balls (match_id, innings, over_number, ball_number);

CREATE TABLE IF NOT EXISTS predictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings SMALLINT NOT NULL CHECK (innings IN (1, 2)),
  over_number SMALLINT NOT NULL CHECK (over_number >= 0),
  bucket TEXT NOT NULL CONSTRAINT chk_predictions_bucket CHECK (bucket IN ('0-5', '6-10', '11+')),
  points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_predictions_user_match_innings_over
    UNIQUE (user_id, match_id, innings, over_number)
);

CREATE INDEX IF NOT EXISTS idx_predictions_match_innings_over
  ON predictions (match_id, innings, over_number);

CREATE INDEX IF NOT EXISTS idx_predictions_user_id
  ON predictions (user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  text TEXT NOT NULL CHECK (btrim(text) <> '' AND char_length(text) <= 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_match_created_at
  ON chat_messages (match_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_user_id
  ON chat_messages (user_id);
