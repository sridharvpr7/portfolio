// api/admin/settings.ts
// GET  /api/admin/settings — Admin-only read of Say Hi & Anonymous Tracking settings
// POST /api/admin/settings — Admin-only update persisted in PostgreSQL site_settings

import type { ApiRequest, ApiResponse } from '../lib/response.js';
import { requireAdmin } from '../lib/adminAuth.js';
import { getSiteSettings, updateSiteSettings } from '../lib/settings.js';
import { rateLimit, maybePruneStore, getClientIp } from '../lib/ratelimit.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  maybePruneStore();

  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const admin = await requireAdmin(req, res);
  if (!admin) return;

  if (req.method === 'GET') {
    const settings = await getSiteSettings();
    return res.status(200).json({
      ok: true,
      settings,
      admin: { method: admin.method, email: admin.email },
    });
  }

  const ip = getClientIp(req);
  const rl = rateLimit(`admin:settings:${ip}`, 20, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: 'Too many requests' });
  }

  const body = (req.body || {}) as {
    sayHiEnabled?: unknown;
    anonymousTrackingEnabled?: unknown;
  };

  if (body.sayHiEnabled !== undefined && typeof body.sayHiEnabled !== 'boolean') {
    return res.status(400).json({ error: 'sayHiEnabled must be a boolean' });
  }
  if (
    body.anonymousTrackingEnabled !== undefined &&
    typeof body.anonymousTrackingEnabled !== 'boolean'
  ) {
    return res.status(400).json({ error: 'anonymousTrackingEnabled must be a boolean' });
  }
  if (body.sayHiEnabled === undefined && body.anonymousTrackingEnabled === undefined) {
    return res.status(400).json({ error: 'No valid settings provided' });
  }

  if (!process.env.DATABASE_URL) {
    return res.status(503).json({ error: 'Database is not configured' });
  }

  try {
    const settings = await updateSiteSettings({
      sayHiEnabled: body.sayHiEnabled as boolean | undefined,
      anonymousTrackingEnabled: body.anonymousTrackingEnabled as boolean | undefined,
    });
    return res.status(200).json({ ok: true, settings });
  } catch (err) {
    console.error('[admin/settings] Update failed:', err instanceof Error ? err.message : err);
    return res.status(500).json({ error: 'Failed to update settings' });
  }
}
