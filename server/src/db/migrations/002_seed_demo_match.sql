-- 002_seed_demo_match.sql
-- Idempotent seed for the demo match so re-running migrations never duplicates or fails.

INSERT INTO matches (id, title, status)
VALUES ('demo', 'Krikbuzz Demo Match', 'scheduled')
ON CONFLICT (id) DO NOTHING;
