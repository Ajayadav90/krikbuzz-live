-- Existing matches and historical deliveries retain Hawks vs Blazers (index 0).
-- Only future demo rollovers rotate to another fixture.
ALTER TABLE matches ADD COLUMN fixture_index SMALLINT NOT NULL DEFAULT 0
  CHECK (fixture_index BETWEEN 0 AND 4);
ALTER TABLE balls ADD COLUMN fixture_index SMALLINT NOT NULL DEFAULT 0
  CHECK (fixture_index BETWEEN 0 AND 4);
