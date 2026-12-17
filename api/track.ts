// api/track.ts
// POST /api/track
// Records a visit event. Called once per session, not on every heartbeat.

import { v4 as uuidv4 } from 'uuid';
import type { ApiRequest, ApiResponse } from './lib/response.js';
import { getDb } from './db/client.js';
import { getAuthenticatedVisitor, setTrackingCookie } from './lib/session.js';
import { rateLimit, maybePruneStore, getClientIp } from './lib/ratelimit.js';
import { notifyVisitor } from './lib/telegram.js';
import { isAnalyticsEnabled, isTelegramEnabled, getConfig } from './lib/config.js';
import { getSiteSettings } from './lib/settings.js';

const VISITOR_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;
const SESSION_TOKEN_REGEX = /^[a-zA-Z0-9_-]{8,128}$/;

const BOT_PATTERNS = /bot|crawler|spider|headless|preview|lighthouse|pagespeed/i;

function classifyUserAgent(ua: string): { isBot: boolean; deviceClass: string } {
  if (BOT_PATTERNS.test(ua)) return { isBot: true, deviceClass: 'Bot' };
  if (/mobile|android|iphone|ipad/i.test(ua)) return { isBot: false, deviceClass: 'Mobile' };
  return { isBot: false, deviceClass: 'Desktop' };
}

export function sanitizePath(path: string): string {
  if (!path || typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) {
    return '/';
  }
  try {
    const url = new URL(path, 'http://localhost');
    if (url.origin !== 'http://localhost' || url.protocol !== 'http:') return '/';
    return url.pathname.slice(0, 200);
  } catch {
    return '/';
  }
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).end();
  }

  maybePruneStore();

  if (!isAnalyticsEnabled()) {
    return res.status(200).json({ ok: true, disabled: true });
  }

  const ip = getClientIp(req);
  const rl = rateLimit(`track:${ip}`, 5, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: 'Too many requests' });
  }

  const body = (req.body || {}) as {
    sessionToken?: string;
    visitorId?: string;
    pagePath?: string;
    referrer?: string;
  };

  if (body.sessionToken !== undefined) {
    if (typeof body.sessionToken !== 'string' || !SESSION_TOKEN_REGEX.test(body.sessionToken)) {
      return res.status(400).json({ error: 'Invalid sessionToken' });
    }
  }
  const sessionToken = body.sessionToken || uuidv4();
  const visitorId =
    typeof body.visitorId === 'string' && VISITOR_ID_REGEX.test(body.visitorId.trim())
      ? body.visitorId.trim()
      : null;
  const pagePath = sanitizePath(body.pagePath || '/');
  const referrer = typeof body.referrer === 'string' ? body.referrer.slice(0, 200) : null;
  const ua = String(req.headers['user-agent'] || '');
  const { isBot, deviceClass } = classifyUserAgent(ua);

  const cfg = getConfig();
  const settings = await getSiteSettings();
  const session = await getAuthenticatedVisitor(req);

  if (!session && !settings.anonymousTrackingEnabled) {
    return res.status(200).json({ ok: true, skipped: true, anonymousTrackingDisabled: true });
  }

  if (isBot && !settings.anonymousTrackingEnabled) {
    return res.status(200).json({ ok: true, skipped: true });
  }

  try {
    const sql = getDb();

    await sql`
      INSERT INTO visit_events (session_token, visitor_id, visitor_account_id, page_path, referrer, user_agent_class, is_bot)
      VALUES (${sessionToken}, ${visitorId}, ${session?.sub ?? null}, ${pagePath}, ${referrer}, ${deviceClass}, ${isBot})
    `;

    // Upsert into active_sessions for live counter
    await sql`
      INSERT INTO active_sessions (session_token, visitor_account_id, page_path, is_bot, last_heartbeat_at)
      VALUES (${sessionToken}, ${session?.sub ?? null}, ${pagePath}, ${isBot}, NOW())
      ON CONFLICT (session_token) DO UPDATE
        SET last_heartbeat_at = NOW(), page_path = EXCLUDED.page_path
    `;

    // Upsert visitor_profiles for returning-visitor recognition (non-bot)
    if (visitorId && !isBot) {
      await sql`
        INSERT INTO visitor_profiles (
          visitor_id, visitor_type, visitor_account_id, first_seen_at, last_seen_at, total_visits
        ) VALUES (
          ${visitorId},
          ${session ? 'google' : 'anonymous'},
          ${session?.sub ?? null},
          NOW(),
          NOW(),
          1
        )
        ON CONFLICT (visitor_id) DO UPDATE SET
          visitor_type = CASE
            WHEN visitor_profiles.visitor_account_id IS NOT NULL OR EXCLUDED.visitor_account_id IS NOT NULL THEN 'google'
            WHEN visitor_profiles.visitor_type = 'say_hi' AND visitor_profiles.deleted_at IS NULL THEN 'say_hi'
            ELSE 'anonymous'
          END,
          visitor_account_id = COALESCE(visitor_profiles.visitor_account_id, EXCLUDED.visitor_account_id),
          last_seen_at = NOW(),
          total_visits = visitor_profiles.total_visits + 1,
          updated_at = NOW()
      `.catch(() => {});
    }

    // Telegram notification (skip bots, skip if disabled)
    if (isTelegramEnabled() && !isBot) {
      const tgCfg = cfg.telegram;

      if (session) {
        // Authenticated: fetch account details
        const rows = (await sql`
          SELECT display_name, total_visits, first_seen_at, last_seen_at
          FROM visitor_accounts WHERE id = ${session.sub}
        `) as Array<{
          display_name: string;
          total_visits: number;
          first_seen_at: Date;
          last_seen_at: Date;
        }>;
        if (rows.length > 0 && rows[0]) {
          const acc = rows[0];
          const isNew = acc.total_visits <= 1;
          const shouldNotify =
            isNew || (tgCfg.repeatVisitNotificationsEnabled && acc.total_visits > 1);

          if (shouldNotify) {
            await notifyVisitor({
              isNew,
              isAnonymous: false,
              displayName: acc.display_name,
              visitNumber: acc.total_visits,
              firstSeenAt: acc.first_seen_at,
              lastSeenAt: acc.last_seen_at,
              pagePath,
              deviceClass,
              referrer: referrer || undefined,
            });
          }
        }
      } else if (tgCfg.anonymousNotificationsEnabled) {
        await notifyVisitor({
          isNew: false,
          isAnonymous: true,
          pagePath,
          deviceClass,
          referrer: referrer || undefined,
        });
      }
    }

    const trackingProof = setTrackingCookie(res, sessionToken);
    return res.status(200).json({
      ok: true,
      sessionToken,
      ...(trackingProof ? { trackingProof } : {}),
    });
  } catch (err) {
    console.error('[track] Database operation failed:', err instanceof Error ? (err.stack || err.message) : err);
    // Never expose raw DB error messages to client
    return res.status(500).json({ error: 'Internal server error' });
  }
}
