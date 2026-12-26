-- Retain the original uncapped rules for every round that already has deliveries.
-- New demo rounds use T20. Persist the format on every ball so historical replay
-- uses the rules in effect when that delivery was recorded.
ALTER TABLE matches ADD COLUMN max_overs SMALLINT CHECK (max_overs = 20);
ALTER TABLE balls ADD COLUMN max_overs SMALLINT CHECK (max_overs = 20);

UPDATE matches SET max_overs = 20
WHERE id = 'demo' AND NOT EXISTS (
  SELECT 1 FROM balls WHERE match_id = matches.id AND round_number = matches.round_number
);
