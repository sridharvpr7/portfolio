// api/contact.ts
// POST /api/contact
// Handles contact form submissions with persistent PostgreSQL idempotency,
// independent Telegram notifications, and Resend automated replies.

import crypto from 'node:crypto';
import type { ApiRequest, ApiResponse } from './lib/response.js';
import { rateLimit, maybePruneStore, getClientIp } from './lib/ratelimit.js';
import { notifyContactSubmission } from './lib/telegram.js';
import { sendContactAutoReply } from './lib/email.js';
import { getDb } from './db/client.js';

interface ContactRequestBody {
  name?: string;
  email?: string;
  subject?: string;
  message?: string;
  _hp?: string;
  skipAutoReply?: boolean;
}

interface ContactSubmissionRow {
  submission_id: string;
  email_sent: boolean;
  telegram_sent: boolean;
  email_error?: string | null;
  telegram_error?: string | null;
}

const CLIENT_EMAILJS_SKIP_MARKER = 'Skipped server auto-reply (client EmailJS mode)';

function buildDuplicateResponse(existing: ContactSubmissionRow) {
  const telemetryConfirmed = Boolean(
    existing.email_sent ||
    existing.telegram_sent ||
    existing.email_error != null ||
    existing.telegram_error != null
  );
  const clientAutoReplyReported = existing.email_error === CLIENT_EMAILJS_SKIP_MARKER;

  const autoReplyProvider = !telemetryConfirmed
    ? 'unknown'
    : existing.email_sent
      ? 'resend'
      : clientAutoReplyReported
        ? 'client_emailjs_unverified'
        : 'none';

  // Never report emailSent: false as proof that no acknowledgment was sent when client EmailJS was used
  // or when telemetry is unconfirmed.
  const emailSent = !telemetryConfirmed || clientAutoReplyReported
    ? null
    : existing.email_sent;

  return {
    ok: true,
    submissionId: existing.submission_id,
    duplicate: true,
    emailSent,
    resendEmailSent: telemetryConfirmed ? existing.email_sent : null,
    autoReplyProvider,
    telemetryStatus: telemetryConfirmed ? 'confirmed' : 'unconfirmed',
    message: existing.email_sent
      ? 'Message already received! An acknowledgment email was previously sent to your inbox.'
      : 'Message already received! Thank you for getting in touch.',
  };
}

// In-memory sliding cache as resilient fallback if database is offline/unconfigured
interface RecentSubmission {
  id: string;
  timestamp: number;
}
const recentSubmissions = new Map<string, RecentSubmission>();

function pruneRecentSubmissions(): void {
  const now = Date.now();
  for (const [key, sub] of recentSubmissions.entries()) {
    if (now - sub.timestamp > 60_000) {
      recentSubmissions.delete(key);
    }
  }
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  maybePruneStore();
  pruneRecentSubmissions();

  // Rate limiting by trusted client IP (5 requests per minute)
  const ip = getClientIp(req);
  const rl = rateLimit(`contact:${ip}`, 5, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: 'Too many requests. Please wait a moment before sending another message.' });
  }

  const body = (req.body || {}) as ContactRequestBody;

  // Bot honeypot check — silently absorb spam bots
  if (body._hp) {
    return res.status(200).json({ ok: true, submissionId: 'ack_bot' });
  }

  if (body.skipAutoReply !== undefined && typeof body.skipAutoReply !== 'boolean') {
    return res.status(400).json({ error: 'Invalid skipAutoReply flag.' });
  }
  const skipAutoReply = body.skipAutoReply === true;

  if (
    typeof body.name !== 'string' ||
    typeof body.email !== 'string' ||
    typeof body.subject !== 'string' ||
    typeof body.message !== 'string'
  ) {
    return res.status(400).json({ error: 'Invalid contact payload.' });
  }

  // Reject header injection characters in single-line fields
  if (/[\r\n]/.test(body.name) || /[\r\n]/.test(body.email) || /[\r\n]/.test(body.subject)) {
    return res.status(400).json({ error: 'Invalid characters in form fields.' });
  }

  const name = body.name.trim();
  const email = body.email.trim().toLowerCase();
  const subject = body.subject.trim();
  const message = body.message.trim();

  // Strict input validation
  if (name.length < 2 || name.length > 100) {
    return res.status(400).json({ error: 'Please enter a valid name (2-100 characters).' });
  }
  if (!email || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email) || email.length > 200) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (subject.length < 2 || subject.length > 200) {
    return res.status(400).json({ error: 'Please enter a valid subject (2-200 characters).' });
  }
  if (message.length < 10 || message.length > 5000) {
    return res.status(400).json({ error: 'Please enter a message (between 10 and 5000 characters).' });
  }

  // Generate SHA-256 idempotency key based on message contents and sender
  const hash = crypto.createHash('sha256').update(`${email}:${subject}:${message}`).digest('hex');
  const idempotencyKey = `contact:${hash}`;

  // 1. Fast-path duplicate check in Neon DB (avoids consuming recipient quota on retries)
  if (process.env.DATABASE_URL) {
    try {
      const sql = getDb();

      await sql`
        CREATE TABLE IF NOT EXISTS contact_submissions (
          id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          idempotency_key  TEXT UNIQUE NOT NULL,
          submission_id    TEXT UNIQUE NOT NULL,
          visitor_name     TEXT NOT NULL,
          visitor_email    TEXT NOT NULL,
          subject          TEXT NOT NULL,
          message          TEXT NOT NULL,
          telegram_sent    BOOLEAN NOT NULL DEFAULT FALSE,
          telegram_error   TEXT,
          email_sent       BOOLEAN NOT NULL DEFAULT FALSE,
          email_error      TEXT,
          created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_contact_submissions_key ON contact_submissions(idempotency_key)
      `;

      const existingRows = await sql`
        SELECT submission_id, email_sent, telegram_sent, email_error, telegram_error
        FROM contact_submissions
        WHERE idempotency_key = ${idempotencyKey}
        LIMIT 1
      ` as ContactSubmissionRow[];

      if (existingRows.length > 0) {
        const existing = existingRows[0]!;
        console.log(`[contact] Duplicate submission prevented via Neon DB idempotency key: ${idempotencyKey}`);
        return res.status(200).json(buildDuplicateResponse(existing));
      }
    } catch (dbErr) {
      console.error('[contact] Database idempotency lookup failed:', dbErr instanceof Error ? dbErr.message : String(dbErr));
      return res.status(503).json({
        error: 'Contact service is temporarily unavailable. Please try again shortly.',
      });
    }
  }

  // In-memory duplicate fallback (only used when DATABASE_URL is not configured)
  if (!process.env.DATABASE_URL) {
    const memExisting = recentSubmissions.get(idempotencyKey);
    if (memExisting && Date.now() - memExisting.timestamp < 30_000) {
      console.log(`[contact] Duplicate submission prevented via in-memory cache: ${idempotencyKey}`);
      return res.status(200).json({
        ok: true,
        submissionId: memExisting.id,
        duplicate: true,
        emailSent: false,
        message: 'Message already received! Thank you.',
      });
    }
  }

  // Enforce per-recipient rate limit for every new valid submission regardless of skipAutoReply
  const emailRl = rateLimit(`contact:email:${email}`, 2, 15 * 60_000);
  if (!emailRl.allowed) {
    return res.status(429).json({ error: 'Too many submissions for this email address. Please wait before trying again.' });
  }

  const submissionId = `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  // 2. Atomic PostgreSQL insert — only the winner of concurrent requests sends notifications
  if (process.env.DATABASE_URL) {
    try {
      const sql = getDb();
      const inserted = await sql`
        INSERT INTO contact_submissions (
          idempotency_key, submission_id, visitor_name, visitor_email, subject, message
        ) VALUES (
          ${idempotencyKey}, ${submissionId}, ${name}, ${email}, ${subject}, ${message}
        )
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING submission_id
      ` as Array<{ submission_id: string }>;

      if (inserted.length === 0) {
        const conflictRows = await sql`
          SELECT submission_id, email_sent, telegram_sent, email_error, telegram_error
          FROM contact_submissions
          WHERE idempotency_key = ${idempotencyKey}
          LIMIT 1
        ` as ContactSubmissionRow[];

        const existing = conflictRows[0];
        if (!existing?.submission_id) {
          console.error(`[contact] Atomic conflict occurred, but existing row could not be retrieved: ${idempotencyKey}`);
          return res.status(503).json({
            error: 'Contact service is temporarily unavailable. Please try again shortly.',
          });
        }

        console.log(`[contact] Concurrent duplicate prevented via atomic DB conflict: ${idempotencyKey}`);
        return res.status(200).json(buildDuplicateResponse(existing));
      }
    } catch (dbInsertErr) {
      console.error('[contact] Database submission persistence failed:', dbInsertErr instanceof Error ? dbInsertErr.message : String(dbInsertErr));
      return res.status(503).json({
        error: 'Contact service is temporarily unavailable. Please try again shortly.',
      });
    }
  }

  if (!process.env.DATABASE_URL) {
    recentSubmissions.set(idempotencyKey, { id: submissionId, timestamp: Date.now() });
  }

  // 2. Dispatch Telegram notification (verified independently)
  let telegramSent = false;
  let telegramError: string | null = null;
  try {
    const tgRes = await notifyContactSubmission({
      visitorName: name,
      visitorEmail: email,
      subject,
      visitorMessage: message,
      submissionId,
    });
    telegramSent = Boolean(tgRes.ok);
    if (!tgRes.ok) {
      telegramError = tgRes.description || 'Unknown Telegram error';
      console.warn('[contact] Telegram notification could not be delivered:', telegramError);
    }
  } catch (tgErr) {
    telegramError = tgErr instanceof Error ? tgErr.message : String(tgErr);
    console.error('[contact] Telegram notification failed:', telegramError);
  }

  // 3. Dispatch automated acknowledgment email via Resend (email_sent tracks server-side Resend only)
  let emailSent = false;
  let emailError: string | null = skipAutoReply
    ? CLIENT_EMAILJS_SKIP_MARKER
    : null;
  if (!skipAutoReply) {
    try {
      const emailRes = await sendContactAutoReply({
        to: email,
        name,
        subject,
        replyTo: 'sridharvpr7@gmail.com',
        submissionId,
      });
      emailSent = Boolean(emailRes.ok);
      if (!emailRes.ok) {
        emailError = emailRes.error || 'Unknown email delivery error';
        console.warn(`[contact] Auto-reply email delivery failed for ${email}: ${emailError}`);
      }
    } catch (emailErr) {
      emailError = emailErr instanceof Error ? emailErr.message : String(emailErr);
      console.error('[contact] Resend auto-reply exception:', emailError);
    }
  }

  // 4. Update Neon DB with delivery telemetry (do not retry notifications if persistence fails)
  let telemetryPersisted = !process.env.DATABASE_URL;
  if (process.env.DATABASE_URL) {
    try {
      const sql = getDb();
      await sql`
        UPDATE contact_submissions
        SET telegram_sent = ${telegramSent},
            telegram_error = ${telegramError},
            email_sent = ${emailSent},
            email_error = ${emailError}
        WHERE submission_id = ${submissionId}
      `;
      telemetryPersisted = true;
    } catch (dbUpdateErr) {
      telemetryPersisted = false;
      console.warn('[contact] Database telemetry update failed:', dbUpdateErr instanceof Error ? dbUpdateErr.message : String(dbUpdateErr));
    }
  }

  // 5. Construct accurate response message: do not claim email was sent if it failed
  const responseMessage = emailSent
    ? 'Thank you for reaching out! Your message has been sent, and an acknowledgment email has been sent to your inbox.'
    : 'Thank you for reaching out! Your message has been delivered to Sridhar.';

  return res.status(200).json({
    ok: true,
    submissionId,
    emailSent,
    resendEmailSent: emailSent,
    telegramSent,
    telemetryPersisted,
    message: responseMessage,
  });
}
