-- ============================================================
-- Portfolio Optional Say Hi & Admin Settings — Migration 003
-- Safe, backward-compatible migration. Never drops existing tables.
-- ============================================================

-- 1. Site settings persisted in DB (no redeploy needed)
CREATE TABLE IF NOT EXISTS site_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed safe defaults if not already set
INSERT INTO site_settings (key, value)
VALUES
  ('say_hi_enabled', 'true'::jsonb),
  ('anonymous_tracking_enabled', 'true'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- 2. Visitor profiles (associates opaque visitor_id with optional Say Hi name or Google account)
CREATE TABLE IF NOT EXISTS visitor_profiles (
  visitor_id         TEXT PRIMARY KEY,
  visitor_type       TEXT NOT NULL DEFAULT 'anonymous' CHECK (visitor_type IN ('anonymous', 'say_hi', 'google')),
  display_name       TEXT,
  visitor_account_id UUID REFERENCES visitor_accounts(id) ON DELETE SET NULL,
  first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  total_visits       INTEGER NOT NULL DEFAULT 1,
  say_hi_at          TIMESTAMPTZ,
  deleted_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_visitor_profiles_type      ON visitor_profiles(visitor_type);
CREATE INDEX IF NOT EXISTS idx_visitor_profiles_last_seen ON visitor_profiles(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_visitor_profiles_account   ON visitor_profiles(visitor_account_id);

-- 3. Associate visit_events with opaque visitor_id (nullable for backward compatibility)
ALTER TABLE visit_events ADD COLUMN IF NOT EXISTS visitor_id TEXT;
CREATE INDEX IF NOT EXISTS idx_visit_events_visitor_id ON visit_events(visitor_id);
