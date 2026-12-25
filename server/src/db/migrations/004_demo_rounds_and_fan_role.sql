-- Preserve historical rows and globally increasing ball seq across endless demo rounds.
ALTER TABLE matches ADD COLUMN round_number INTEGER NOT NULL DEFAULT 1 CHECK (round_number > 0);
ALTER TABLE balls ADD COLUMN round_number INTEGER NOT NULL DEFAULT 1 CHECK (round_number > 0);
ALTER TABLE predictions ADD COLUMN round_number INTEGER NOT NULL DEFAULT 1 CHECK (round_number > 0);
ALTER TABLE balls ADD COLUMN commentary_source TEXT NOT NULL DEFAULT 'fallback'
  CHECK (commentary_source IN ('fallback', 'mock', 'gemini'));
ALTER TABLE predictions DROP CONSTRAINT uq_predictions_user_match_innings_over;
ALTER TABLE predictions ADD CONSTRAINT uq_predictions_round_user_over
  UNIQUE (user_id, match_id, round_number, innings, over_number);
CREATE INDEX idx_balls_match_round_seq ON balls (match_id, round_number, seq);
CREATE INDEX idx_predictions_match_round ON predictions (match_id, round_number);
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('fan', 'user', 'admin', 'scorer'));
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'fan';
UPDATE users SET role = 'fan' WHERE role = 'user';
