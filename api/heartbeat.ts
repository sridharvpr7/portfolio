// api/heartbeat.ts
// POST /api/heartbeat
// Updates last_heartbeat_at for the verified active session (live visitor counter).

import type { ApiRequest, ApiResponse } from './lib/response.js';
import { getDb } from './db/client.js';
import { isAnalyticsEnabled } from './lib/config.js';
import { rateLimit, maybePruneStore, getClientIp } from './lib/ratelimit.js';
import { getAuthenticatedVisitor, verifyTrackingRequest } from './lib/session.js';

const SESSION_TOKEN_REGEX = /^[a-zA-Z0-9_-]{8,128}$/;

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).end();
  }

  maybePruneStore();

  const ip = getClientIp(req);
  const rl = rateLimit(`heartbeat:${ip}`, 30, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: 'Too many requests' });
  }

  if (!isAnalyticsEnabled()) {
    return res.status(200).json({ ok: true, disabled: true });
  }

  const { sessionToken } = (req.body || {}) as { sessionToken?: unknown };
  if (typeof sessionToken !== 'string' || !SESSION_TOKEN_REGEX.test(sessionToken)) {
    return res.status(400).json({ error: 'Invalid sessionToken' });
  }

  // Verify session ownership: either authenticated visitor matching sessionToken OR HMAC tracking proof
  const authSession = await getAuthenticatedVisitor(req);
  const isAuthOwner = Boolean(authSession && authSession.sessionToken === sessionToken);
  const isTrackingOwner = verifyTrackingRequest(req, sessionToken);

  if (!isAuthOwner && !isTrackingOwner) {
    return res.status(403).json({ error: 'Invalid or missing tracking session proof' });
  }

  try {
    const sql = getDb();
    await sql`
      UPDATE active_sessions SET last_heartbeat_at = NOW()
      WHERE session_token = ${sessionToken}
    `;
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[heartbeat] Database operation failed:', err instanceof Error ? (err.stack || err.message) : err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
