// api/auth/google.ts
// POST /api/auth/google
// Verifies a Google ID token, upserts visitor_account, creates session,
// and notifies Telegram for recognized visitors without exposing email/tokens.

import { OAuth2Client } from 'google-auth-library';
import { v4 as uuidv4 } from 'uuid';
import type { ApiRequest, ApiResponse } from '../lib/response.js';
import { getDb } from '../db/client.js';
import { createSession, setSessionCookie } from '../lib/session.js';
import { rateLimit, maybePruneStore, getClientIp } from '../lib/ratelimit.js';
import { getConfig, isTelegramEnabled } from '../lib/config.js';
import { verifyGoogleIdToken, MAX_GOOGLE_CREDENTIAL_LENGTH } from '../lib/googleAuth.js';
import { notifyVisitor } from '../lib/telegram.js';

const client = new OAuth2Client();

export default async function handler(req: ApiRequest, res: ApiResponse) {
  // Only POST
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  maybePruneStore();

  const cfg = getConfig();
  if (!cfg.enabled || !cfg.googleSignIn.enabled) {
    return res.status(503).json({ error: 'Google Sign-In is not enabled' });
  }

  // Rate limit: 10 attempts per IP per 5 minutes
  const ip = getClientIp(req);
  const rl = rateLimit(`auth:${ip}`, 10, 5 * 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: 'Too many requests' });
  }

  const { credential } = (req.body || {}) as { credential?: string };
  if (!credential || typeof credential !== 'string' || credential.length > MAX_GOOGLE_CREDENTIAL_LENGTH) {
    return res.status(400).json({ error: 'Missing or invalid credential' });
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) {
    console.error('[auth/google] Server configuration error: GOOGLE_CLIENT_ID is not configured');
    return res.status(500).json({ error: 'Server configuration error' });
  }

  // Verify token cryptographically
  let googleSub: string;
  let email: string;
  let name: string;

  try {
    const verified = await verifyGoogleIdToken(credential, clientId, client);
    googleSub = verified.sub;
    email = verified.email;
    name = verified.name;
  } catch (err) {
    console.error('[auth/google] Token verification failed:', err instanceof Error ? (err.stack || err.message) : err);
    return res.status(401).json({ error: 'Token verification failed' });
  }

  try {
    const sql = getDb();

    // Reject login if this Google account was previously deleted
    const existingRows = (await sql`
      SELECT id, deleted_at
      FROM visitor_accounts
      WHERE google_sub = ${googleSub}
      LIMIT 1
    `) as Array<{ id: string; deleted_at: Date | null }>;

    if (existingRows[0]?.deleted_at) {
      return res.status(403).json({ error: 'This account has been deleted.' });
    }

    // Upsert visitor account — trust ONLY server-verified claims; never resurrect deleted accounts
    const rows = (await sql`
      INSERT INTO visitor_accounts (google_sub, display_name, email, first_seen_at, last_seen_at, total_visits)
      VALUES (${googleSub}, ${name}, ${email}, NOW(), NOW(), 1)
      ON CONFLICT (google_sub) DO UPDATE
        SET last_seen_at = NOW(),
            total_visits = visitor_accounts.total_visits + 1,
            display_name = EXCLUDED.display_name
        WHERE visitor_accounts.deleted_at IS NULL
      RETURNING id, total_visits, first_seen_at, last_seen_at, display_name
    `) as Array<{
      id: string;
      total_visits: number;
      first_seen_at: Date;
      last_seen_at: Date;
      display_name: string;
    }>;

    const account = rows[0];
    if (!account) {
      return res.status(403).json({ error: 'This account has been deleted.' });
    }

    const sessionToken = uuidv4();
    const jwt = await createSession({
      sub: account.id,
      googleSub,
      sessionToken,
    });

    setSessionCookie(res, jwt);

    // Send recognized-visitor Telegram notification without exposing email or tokens
    if (isTelegramEnabled()) {
      const isNew = account.total_visits <= 1;
      const shouldNotify =
        isNew || (cfg.telegram.repeatVisitNotificationsEnabled && account.total_visits > 1);

      if (shouldNotify) {
        const ua = String(req.headers['user-agent'] || '');
        const deviceClass = /mobile|android|iphone|ipad/i.test(ua) ? 'Mobile' : 'Desktop';
        try {
          await notifyVisitor({
            isNew,
            isAnonymous: false,
            displayName: account.display_name,
            visitNumber: account.total_visits,
            firstSeenAt: account.first_seen_at,
            lastSeenAt: account.last_seen_at,
            pagePath: '/',
            deviceClass,
          });
        } catch (tgErr) {
          console.warn('[auth/google] Telegram notification failed:', tgErr instanceof Error ? tgErr.message : tgErr);
        }
      }
    }

    return res.status(200).json({
      ok: true,
      displayName: account.display_name,
      visitNumber: account.total_visits,
      isNew: account.total_visits === 1,
    });
  } catch (err) {
    console.error('[auth/google] Database operation failed:', err instanceof Error ? (err.stack || err.message) : err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
