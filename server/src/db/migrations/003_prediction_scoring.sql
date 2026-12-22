-- 003_prediction_scoring.sql
-- Additive migration adding idempotent scoring metadata columns to predictions.
-- Preserves all existing rows and previously applied migrations (001, 002).

ALTER TABLE predictions
  ADD COLUMN IF NOT EXISTS scored_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS actual_runs SMALLINT NULL,
  ADD COLUMN IF NOT EXISTS actual_bucket TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_predictions_actual_runs'
  ) THEN
    ALTER TABLE predictions
      ADD CONSTRAINT chk_predictions_actual_runs
      CHECK (actual_runs IS NULL OR actual_runs >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_predictions_actual_bucket'
  ) THEN
    ALTER TABLE predictions
      ADD CONSTRAINT chk_predictions_actual_bucket
      CHECK (actual_bucket IS NULL OR actual_bucket IN ('0-5', '6-10', '11+'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_predictions_scoring_consistency'
  ) THEN
    ALTER TABLE predictions
      ADD CONSTRAINT chk_predictions_scoring_consistency
      CHECK (
        (scored_at IS NULL AND actual_runs IS NULL AND actual_bucket IS NULL)
        OR (scored_at IS NOT NULL AND actual_runs IS NOT NULL AND actual_bucket IS NOT NULL)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_predictions_unscored_over
  ON predictions (match_id, innings, over_number)
  WHERE scored_at IS NULL;
