-- ============================================================
-- Portfolio Phase 3 — Server-Side Session Revocation Migration
-- Safe, backward-compatible migration. Never drops existing data.
-- ============================================================

CREATE TABLE IF NOT EXISTS revoked_sessions (
  jti                TEXT PRIMARY KEY,
  visitor_account_id UUID REFERENCES visitor_accounts(id) ON DELETE CASCADE,
  expires_at         TIMESTAMPTZ NOT NULL,
  revoked_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_revoked_sessions_account ON revoked_sessions(visitor_account_id);
CREATE INDEX IF NOT EXISTS idx_revoked_sessions_expires ON revoked_sessions(expires_at);

ALTER TABLE visitor_accounts ADD COLUMN IF NOT EXISTS sessions_revoked_at TIMESTAMPTZ;
