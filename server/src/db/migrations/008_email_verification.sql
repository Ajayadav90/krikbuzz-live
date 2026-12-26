-- Optional ownership verification, independent of the existing JWT login flow.
ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMPTZ;
CREATE TABLE email_verification_challenges (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_digest TEXT NOT NULL CHECK (length(code_digest) = 64),
  requested_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  window_started_at TIMESTAMPTZ NOT NULL,
  send_count SMALLINT NOT NULL CHECK (send_count BETWEEN 1 AND 5)
);
