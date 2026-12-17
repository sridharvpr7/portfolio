// api/lib/settings.ts
// Database-backed site settings for Say Hi and Anonymous Tracking.
// Applies changes dynamically without requiring a deployment.

import { getDb } from '../db/client.js';
import { getConfig } from './config.js';

export interface DynamicSiteSettings {
  sayHiEnabled: boolean;
  anonymousTrackingEnabled: boolean;
  googleSignInEnabled: boolean;
}

let cachedSettings: { value: DynamicSiteSettings; expiresAt: number } | null = null;
const SETTINGS_CACHE_TTL_MS = 5_000;

export function clearSiteSettingsCache(): void {
  cachedSettings = null;
}

export async function ensureSayHiSchema(): Promise<void> {
  const sql = getDb();
  await sql`
    CREATE TABLE IF NOT EXISTS site_settings (
      key        TEXT PRIMARY KEY,
      value      JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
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
    )
  `;
  await sql`ALTER TABLE visit_events ADD COLUMN IF NOT EXISTS visitor_id TEXT`;
}

export async function getSiteSettings(): Promise<DynamicSiteSettings> {
  const cfg = getConfig();
  const localSayHiEnabled = process.env.NODE_ENV !== 'production' && process.env.SAY_HI_LOCAL_ENABLED === 'true';
  const defaults: DynamicSiteSettings = {
    sayHiEnabled: cfg.enabled || localSayHiEnabled,
    anonymousTrackingEnabled: cfg.enabled && cfg.visitorAnalytics.anonymousTracking,
    googleSignInEnabled: cfg.enabled && cfg.googleSignIn.enabled,
  };

  if (!process.env.DATABASE_URL) {
    return defaults;
  }

  const now = Date.now();
  if (cachedSettings && now < cachedSettings.expiresAt) {
    return cachedSettings.value;
  }

  try {
    await ensureSayHiSchema();
    const sql = getDb();
    const rows = (await sql`
      SELECT key, value FROM site_settings
      WHERE key IN ('say_hi_enabled', 'anonymous_tracking_enabled')
    `) as Array<{ key: string; value: unknown }>;

    const map = new Map<string, unknown>();
    for (const row of rows) {
      map.set(row.key, row.value);
    }

    const sayHiVal = map.has('say_hi_enabled') ? Boolean(map.get('say_hi_enabled')) : defaults.sayHiEnabled;
    const anonVal = map.has('anonymous_tracking_enabled')
      ? Boolean(map.get('anonymous_tracking_enabled'))
      : defaults.anonymousTrackingEnabled;

    const resolved: DynamicSiteSettings = {
      sayHiEnabled: sayHiVal,
      anonymousTrackingEnabled: anonVal,
      googleSignInEnabled: defaults.googleSignInEnabled,
    };

    cachedSettings = { value: resolved, expiresAt: now + SETTINGS_CACHE_TTL_MS };
    return resolved;
  } catch (err) {
    console.warn('[settings] Failed to read site_settings, using safe defaults:', err instanceof Error ? err.message : String(err));
    return defaults;
  }
}

export async function updateSiteSettings(updates: {
  sayHiEnabled?: boolean;
  anonymousTrackingEnabled?: boolean;
}): Promise<DynamicSiteSettings> {
  await ensureSayHiSchema();
  const sql = getDb();

  if (typeof updates.sayHiEnabled === 'boolean') {
    const val = JSON.stringify(updates.sayHiEnabled);
    await sql`
      INSERT INTO site_settings (key, value, updated_at)
      VALUES ('say_hi_enabled', ${val}::jsonb, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `;
  }

  if (typeof updates.anonymousTrackingEnabled === 'boolean') {
    const val = JSON.stringify(updates.anonymousTrackingEnabled);
    await sql`
      INSERT INTO site_settings (key, value, updated_at)
      VALUES ('anonymous_tracking_enabled', ${val}::jsonb, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `;
  }

  clearSiteSettingsCache();
  return getSiteSettings();
}
