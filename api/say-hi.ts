// api/say-hi.ts
// GET    /api/say-hi — Public feature status only (never exposes names or visitor IDs)
// POST   /api/say-hi — Voluntary visitor name introduction associated with opaque visitorId
// DELETE /api/say-hi — Allows a visitor to delete their voluntarily submitted name

import type { ApiRequest, ApiResponse } from './lib/response.js';
import { getDb } from './db/client.js';
import { getAuthenticatedVisitor } from './lib/session.js';
import { rateLimit, maybePruneStore } from './lib/ratelimit.js';
import { getSiteSettings, ensureSayHiSchema } from './lib/settings.js';
import { isTelegramEnabled } from './lib/config.js';
import { sendTelegram, esc } from './lib/telegram.js';

const VISITOR_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;

function extractRequestIp(req: ApiRequest): string {
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff[0] : xff;
  return String(raw || req.socket?.remoteAddress || 'unknown').split(',')[0]?.trim() || 'unknown';
}

export function sanitizeVisitorName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // Reject control characters or newlines
  if (/[\r\n\t\x00-\x1f\x7f]/.test(raw)) return null;
  // Strip HTML angle brackets and collapse whitespace
  const cleaned = raw.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  if (cleaned.length < 1 || cleaned.length > 50) return null;
  // Reject URLs or script-like payloads
  if (/https?:\/\/|javascript:|data:/i.test(cleaned)) return null;
  return cleaned;
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  maybePruneStore();

  if (req.method === 'GET') {
    const settings = await getSiteSettings();
    return res.status(200).json({
      enabled: settings.sayHiEnabled,
      anonymousTrackingEnabled: settings.anonymousTrackingEnabled,
    });
  }

  if (req.method === 'DELETE') {
    const ip = extractRequestIp(req);
    const rl = rateLimit(`sayhi:del:${ip}`, 10, 60_000);
    if (!rl.allowed) {
      return res.status(429).json({ error: 'Too many requests' });
    }

    const body = (req.body || {}) as { visitorId?: string };
    const visitorId = typeof body.visitorId === 'string' ? body.visitorId.trim() : '';
    if (!VISITOR_ID_REGEX.test(visitorId)) {
      return res.status(400).json({ error: 'Invalid visitorId' });
    }

    if (!process.env.DATABASE_URL) {
      return res.status(200).json({ ok: true, deleted: true });
    }

    try {
      await ensureSayHiSchema();
      const sql = getDb();
      await sql`
        UPDATE visitor_profiles
        SET display_name = NULL,
            visitor_type = CASE WHEN visitor_account_id IS NOT NULL THEN 'google' ELSE 'anonymous' END,
            say_hi_at = NULL,
            deleted_at = NOW(),
            updated_at = NOW()
        WHERE visitor_id = ${visitorId}
      `;
      return res.status(200).json({ ok: true, deleted: true });
    } catch (err) {
      console.error('[say-hi] Delete failed:', err instanceof Error ? err.message : err);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const ip = extractRequestIp(req);
  const rl = rateLimit(`sayhi:${ip}`, 5, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
  }

  const settings = await getSiteSettings();
  if (!settings.sayHiEnabled) {
    return res.status(403).json({ error: 'Say Hi is currently disabled.' });
  }

  const body = (req.body || {}) as { visitorId?: unknown; name?: unknown };
  const visitorId = typeof body.visitorId === 'string' ? body.visitorId.trim() : '';
  if (!VISITOR_ID_REGEX.test(visitorId)) {
    return res.status(400).json({ error: 'Invalid visitor identifier.' });
  }

  const name = sanitizeVisitorName(body.name);
  if (!name) {
    return res.status(400).json({ error: 'Please enter a valid name (1-50 characters, no links or special control characters).' });
  }

  // Per-visitor rate limit to prevent spam
  const vidRl = rateLimit(`sayhi:vid:${visitorId}`, 3, 15 * 60_000);
  if (!vidRl.allowed) {
    return res.status(429).json({ error: 'Too many submissions for this session.' });
  }

  if (!process.env.DATABASE_URL) {
    return res.status(200).json({
      ok: true,
      visitorId,
      message: `Nice to meet you, ${name}!`,
    });
  }

  try {
    await ensureSayHiSchema();
    const sql = getDb();
    const session = await getAuthenticatedVisitor(req);

    // Prevent duplicate Say Hi submissions for the same visitorId
    const existingRows = (await sql`
      SELECT visitor_id, visitor_type, display_name, deleted_at
      FROM visitor_profiles
      WHERE visitor_id = ${visitorId}
      LIMIT 1
    `) as Array<{
      visitor_id: string;
      visitor_type: string;
      display_name: string | null;
      deleted_at: Date | null;
    }>;

    const existing = existingRows[0];
    if (
      existing &&
      !existing.deleted_at &&
      existing.visitor_type === 'say_hi' &&
      existing.display_name &&
      existing.display_name.toLowerCase() === name.toLowerCase()
    ) {
      return res.status(200).json({
        ok: true,
        duplicate: true,
        visitorId,
        message: `Nice to see you again, ${existing.display_name}!`,
      });
    }

    await sql`
      INSERT INTO visitor_profiles (
        visitor_id, visitor_type, display_name, visitor_account_id,
        first_seen_at, last_seen_at, total_visits, say_hi_at, deleted_at
      ) VALUES (
        ${visitorId},
        ${session ? 'google' : 'say_hi'},
        ${name},
        ${session?.sub ?? null},
        NOW(),
        NOW(),
        1,
        NOW(),
        NULL
      )
      ON CONFLICT (visitor_id) DO UPDATE SET
        visitor_type = CASE
          WHEN visitor_profiles.visitor_account_id IS NOT NULL OR EXCLUDED.visitor_account_id IS NOT NULL THEN 'google'
          ELSE 'say_hi'
        END,
        display_name = EXCLUDED.display_name,
        visitor_account_id = COALESCE(visitor_profiles.visitor_account_id, EXCLUDED.visitor_account_id),
        last_seen_at = NOW(),
        say_hi_at = NOW(),
        deleted_at = NULL,
        updated_at = NOW()
    `;

    if (isTelegramEnabled()) {
      await sendTelegram(
        `👋 *New Say Hi\\!*\n*Name:* ${esc(name)}\n*Visitor ID:* \`${esc(visitorId.slice(0, 12))}\``
      ).catch(() => {});
    }

    return res.status(200).json({
      ok: true,
      visitorId,
      message: `Thanks for saying hi, ${name}!`,
    });
  } catch (err) {
    console.error('[say-hi] Database operation failed:', err instanceof Error ? err.message : err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
