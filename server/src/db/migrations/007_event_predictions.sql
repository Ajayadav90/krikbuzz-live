-- Optional fan challenge; isolated from the contest's runs leaderboard.
CREATE TABLE event_predictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL CHECK (round_number > 0),
  innings SMALLINT NOT NULL CHECK (innings IN (1, 2)),
  over_number SMALLINT NOT NULL CHECK (over_number >= 0),
  event_type TEXT NOT NULL CHECK (event_type IN ('WICKET', 'WIDE', 'NO_BALL', 'FOUR', 'SIX')),
  points INTEGER NOT NULL DEFAULT 0 CHECK (points IN (0, 5)),
  scored_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, match_id, round_number, innings, over_number)
);
CREATE INDEX idx_event_predictions_match_round_over
  ON event_predictions (match_id, round_number, innings, over_number)
  WHERE scored_at IS NULL;
