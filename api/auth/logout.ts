// api/auth/logout.ts
// POST /api/auth/logout
// Revokes the current session server-side and clears the session cookie.

import type { ApiRequest, ApiResponse } from '../lib/response.js';
import {
  clearSessionCookie,
  getSessionFromRequest,
  verifySession,
  ensureRevocationSchema,
} from '../lib/session.js';
import { getDb } from '../db/client.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const rawToken = getSessionFromRequest(req);
  const session = rawToken ? await verifySession(rawToken) : null;

  if (session?.jti && process.env.DATABASE_URL) {
    try {
      await ensureRevocationSchema();
      const sql = getDb();
      const expiresAt = session.exp
        ? new Date(session.exp * 1000).toISOString()
        : new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString();

      await sql`
        INSERT INTO revoked_sessions (jti, visitor_account_id, expires_at, revoked_at)
        VALUES (${session.jti}, ${session.sub}, ${expiresAt}::timestamptz, NOW())
        ON CONFLICT (jti) DO NOTHING
      `;
      await sql`
        DELETE FROM active_sessions WHERE session_token = ${session.sessionToken}
      `;
    } catch (err) {
      console.error('[auth/logout] Server-side session revocation failed:', err instanceof Error ? err.message : err);
      return res.status(500).json({ error: 'Failed to revoke session' });
    }
  }

  clearSessionCookie(res);
  return res.status(200).json({ ok: true });
}
