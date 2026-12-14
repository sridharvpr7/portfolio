// api/email/consent.ts
// POST /api/email/consent
// Records explicit email-greeting consent and sends the welcome email.
// Requires an authenticated session.

import type { ApiRequest, ApiResponse } from '../lib/response.js';
import { getAuthenticatedVisitor } from '../lib/session.js';
import { getDb } from '../db/client.js';
import { sendWelcomeEmail } from '../lib/email.js';
import { isEmailEnabled, getConfig } from '../lib/config.js';
import { rateLimit } from '../lib/ratelimit.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).end();
  }

  if (!isEmailEnabled()) {
    return res.status(503).json({ error: 'Email greeting is not enabled' });
  }

  const session = await getAuthenticatedVisitor(req);
  if (!session) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  // Rate limit per visitor
  const rl = rateLimit(`email:${session.sub}`, 3, 60 * 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: 'Too many requests' });
  }

  const body = (req.body || {}) as { consent?: unknown; unsubscribe?: unknown };
  if (body.consent !== undefined && typeof body.consent !== 'boolean') {
    return res.status(400).json({ error: 'consent must be a boolean' });
  }
  if (body.unsubscribe !== undefined && typeof body.unsubscribe !== 'boolean') {
    return res.status(400).json({ error: 'unsubscribe must be a boolean' });
  }
  if (body.consent === undefined && body.unsubscribe === undefined) {
    return res.status(400).json({ error: 'Missing consent or unsubscribe parameter' });
  }
  if (body.consent === true && body.unsubscribe === true) {
    return res.status(400).json({ error: 'Contradictory consent and unsubscribe parameters' });
  }

  if (body.consent === false || body.unsubscribe === true) {
    // Visitor declined or opted out — fail closed if DB update fails
    try {
      const sql = getDb();
      await sql`
        UPDATE visitor_accounts
        SET email_consent = FALSE, email_unsubscribed = TRUE, email_unsub_at = NOW()
        WHERE id = ${session.sub} AND deleted_at IS NULL
      `;
      return res.status(200).json({ ok: true, sent: false, unsubscribed: true });
    } catch (err) {
      console.error('[email/consent] Error updating opt-out:', err instanceof Error ? (err.stack || err.message) : err);
      return res.status(500).json({ error: 'Failed to update email preference' });
    }
  }

  // Explicit affirmative consent required
  if (body.consent !== true) {
    return res.status(400).json({ error: 'Explicit consent is required' });
  }

  try {
    const sql = getDb();
    const cfg = getConfig();

    // Atomic claim prevents concurrent duplicate greeting emails
    const claimed = (await sql`
      UPDATE visitor_accounts
      SET email_consent = TRUE,
          email_consent_at = NOW(),
          greeting_sent = TRUE,
          greeting_sent_at = NOW()
      WHERE id = ${session.sub}
        AND deleted_at IS NULL
        AND email_unsubscribed = FALSE
        AND (greeting_sent = FALSE OR ${!cfg.emailGreeting.sendOnlyOnce})
      RETURNING id, display_name, email
    `) as Array<{ id: string; display_name: string | null; email: string | null }>;

    if (!claimed.length || !claimed[0]) {
      const statusRows = (await sql`
        SELECT id, greeting_sent, email_unsubscribed, deleted_at
        FROM visitor_accounts
        WHERE id = ${session.sub}
        LIMIT 1
      `) as Array<{
        id: string;
        greeting_sent: boolean;
        email_unsubscribed: boolean;
        deleted_at: Date | null;
      }>;

      const existing = statusRows[0];
      if (!existing || existing.deleted_at) {
        return res.status(404).json({ error: 'Account not found' });
      }
      if (existing.email_unsubscribed) {
        return res.status(200).json({ ok: true, sent: false, reason: 'unsubscribed' });
      }
      return res.status(200).json({ ok: true, sent: false, reason: 'already_sent' });
    }

    const acc = claimed[0];
    if (!acc.email) {
      await sql`
        UPDATE visitor_accounts SET greeting_sent = FALSE, greeting_sent_at = NULL
        WHERE id = ${session.sub}
      `;
      return res.status(400).json({ error: 'No verified email available' });
    }

    const sent = await sendWelcomeEmail({
      to: acc.email,
      name: acc.display_name || 'there',
      subject: cfg.emailGreeting.subject,
    });

    if (!sent) {
      await sql`
        UPDATE visitor_accounts SET greeting_sent = FALSE, greeting_sent_at = NULL
        WHERE id = ${session.sub}
      `;
    }

    return res.status(200).json({ ok: true, sent });
  } catch (err) {
    console.error('[email/consent] Database operation failed:', err instanceof Error ? (err.stack || err.message) : err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
