// api/admin/delete.ts
// POST /api/admin/delete
// Allows an authenticated visitor to soft-delete their own data (GDPR-style)
// and revokes all active sessions for that account.

import type { ApiRequest, ApiResponse } from '../lib/response.js';
import { getAuthenticatedVisitor, clearSessionCookie, ensureRevocationSchema } from '../lib/session.js';
import { getDb } from '../db/client.js';
import { isAnalyticsEnabled } from '../lib/config.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).end();
  }

  if (!isAnalyticsEnabled()) {
    return res.status(503).json({ error: 'Not enabled' });
  }

  const session = await getAuthenticatedVisitor(req);
  if (!session) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  try {
    await ensureRevocationSchema();
    const sql = getDb();

    const updateAccountQuery = sql`
      UPDATE visitor_accounts
      SET
        display_name = '[deleted]',
        email = NULL,
        email_consent = FALSE,
        greeting_sent = FALSE,
        deleted_at = NOW(),
        sessions_revoked_at = NOW()
      WHERE id = ${session.sub} AND deleted_at IS NULL
    `;
    const deleteSessionsQuery = sql`
      DELETE FROM active_sessions WHERE visitor_account_id = ${session.sub}
    `;

    const txSql = sql as unknown as { transaction?: (queries: unknown[]) => Promise<unknown> };
    if (typeof txSql.transaction === 'function') {
      await txSql.transaction([updateAccountQuery, deleteSessionsQuery]);
    } else {
      await updateAccountQuery;
      await deleteSessionsQuery;
    }

    clearSessionCookie(res);

    return res.status(200).json({ ok: true, message: 'Your data has been deleted.' });
  } catch (err) {
    console.error('[admin/delete] Database operation failed:', err instanceof Error ? (err.stack || err.message) : err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
