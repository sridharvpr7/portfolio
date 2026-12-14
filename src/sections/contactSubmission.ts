export interface ContactSubmissionPayload {
  name: string;
  email: string;
  subject: string;
  message: string;
  _hp: string;
}

export interface EmailJsSubmissionConfig {
  serviceId: string;
  ownerTemplateId?: string;
  autoReplyTemplateId?: string;
  publicKey: string;
}

export type EmailJsSendFn = (
  serviceId: string,
  templateId: string,
  templateParams: Record<string, unknown>,
  options: { publicKey: string }
) => Promise<unknown>;

export type AutoReplyProvider = 'resend' | 'client_emailjs_unverified' | 'none' | 'unknown';
export type TelemetryStatus = 'confirmed' | 'unconfirmed';

export interface ContactApiParsedResponse {
  ok: boolean;
  error?: string;
  duplicate?: boolean;
  emailSent?: boolean | null;
  resendEmailSent?: boolean | null;
  autoReplyProvider?: AutoReplyProvider;
  telemetryStatus?: TelemetryStatus;
  telegramSent?: boolean;
  telemetryPersisted?: boolean;
}

export interface ContactSubmissionOutcome {
  delivered: boolean;
  emailJsAutoReplySent: boolean;
  telemetryWarning: string | null;
}

/**
 * Safely parses `/api/contact` JSON responses, rejecting non-OK HTTP statuses,
 * malformed JSON bodies, and payloads where `ok !== true`.
 */
export async function parseContactApiResponse(
  res: Pick<Response, 'ok' | 'status' | 'json'>
): Promise<ContactApiParsedResponse> {
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    return { ok: false, error: 'Invalid response from contact service' };
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Invalid response from contact service' };
  }

  const data = raw as Record<string, unknown>;
  if (!res.ok || data.ok !== true) {
    return {
      ok: false,
      error:
        typeof data.error === 'string' && data.error.trim()
          ? data.error
          : `Contact service error (${res.status})`,
    };
  }

  const validProvider =
    data.autoReplyProvider === 'resend' ||
    data.autoReplyProvider === 'client_emailjs_unverified' ||
    data.autoReplyProvider === 'none' ||
    data.autoReplyProvider === 'unknown'
      ? data.autoReplyProvider
      : undefined;

  const validTelemetryStatus =
    data.telemetryStatus === 'confirmed' || data.telemetryStatus === 'unconfirmed'
      ? data.telemetryStatus
      : undefined;

  return {
    ok: true,
    duplicate: data.duplicate === true,
    emailSent: typeof data.emailSent === 'boolean' || data.emailSent === null ? data.emailSent : undefined,
    resendEmailSent:
      typeof data.resendEmailSent === 'boolean' || data.resendEmailSent === null
        ? data.resendEmailSent
        : undefined,
    autoReplyProvider: validProvider,
    telemetryStatus: validTelemetryStatus,
    telegramSent: typeof data.telegramSent === 'boolean' ? data.telegramSent : undefined,
    telemetryPersisted: typeof data.telemetryPersisted === 'boolean' ? data.telemetryPersisted : undefined,
  };
}

function formatMissingItems(items: string[]): string {
  if (items.length === 1) return items[0]!;
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function buildTelemetryWarning(
  parsed: ContactApiParsedResponse,
  { viaEmailJs, emailJsAutoReplySent }: { viaEmailJs: boolean; emailJsAutoReplySent: boolean }
): string | null {
  const prefix = viaEmailJs ? 'Your email was delivered' : 'Your message was received';

  if (parsed.duplicate) {
    if (parsed.telemetryStatus === 'unconfirmed' || parsed.autoReplyProvider === 'unknown') {
      return `${prefix} previously, though backup logging and acknowledgment email status could not be confirmed.`;
    }
    if (
      !emailJsAutoReplySent &&
      (parsed.autoReplyProvider === 'none' ||
        parsed.autoReplyProvider === 'client_emailjs_unverified' ||
        parsed.emailSent === false ||
        parsed.emailSent === null)
    ) {
      return `${prefix} previously, though an acknowledgment email could not be confirmed.`;
    }
    return null;
  }

  const unconfirmed: string[] = [];
  if (parsed.telemetryPersisted === false) {
    unconfirmed.push('backup logging');
  }
  if (parsed.telegramSent === false) {
    unconfirmed.push('Telegram notification');
  }

  // Only warn on server Resend failure/unknown when EmailJS did not already send the auto-reply
  if (!emailJsAutoReplySent) {
    const resendStatus = parsed.resendEmailSent ?? parsed.emailSent;
    if (resendStatus !== true) {
      unconfirmed.push('acknowledgment email');
    }
  }

  if (unconfirmed.length === 0) {
    return null;
  }

  return `${prefix}, though ${formatMissingItems(unconfirmed)} could not be confirmed.`;
}

/**
 * Executes the contact submission workflow:
 * 1. Sends owner notification via EmailJS (if configured) or falls back to `/api/contact`.
 * 2. Sends visitor auto-reply via EmailJS (if configured alongside owner template) and tracks `emailJsAutoReplySent`.
 * 3. Sends `/api/contact` telemetry/Telegram request with `skipAutoReply: emailJsAutoReplySent` and inspects its HTTP + JSON result.
 */
export async function submitContactWorkflow({
  payload,
  emailJsConfig,
  sendEmailJs,
  fetchFn = fetch,
}: {
  payload: ContactSubmissionPayload;
  emailJsConfig: EmailJsSubmissionConfig;
  sendEmailJs: EmailJsSendFn;
  fetchFn?: typeof fetch;
}): Promise<ContactSubmissionOutcome> {
  if (emailJsConfig.ownerTemplateId) {
    const ownerParams = {
      from_name: payload.name,
      from_email: payload.email,
      to_name: 'Sridhar',
      name: payload.name,
      email: payload.email,
      subject: payload.subject,
      message: payload.message,
      reply_to: payload.email,
    };

    await sendEmailJs(
      emailJsConfig.serviceId,
      emailJsConfig.ownerTemplateId,
      ownerParams,
      { publicKey: emailJsConfig.publicKey }
    );

    let emailJsAutoReplySent = false;
    if (emailJsConfig.autoReplyTemplateId) {
      try {
        const autoReplyParams = {
          from_name: payload.name,
          from_email: payload.email,
          reply_to: 'sridharvpr7@gmail.com',
          subject: payload.subject,
          message: payload.message,
        };

        await sendEmailJs(
          emailJsConfig.serviceId,
          emailJsConfig.autoReplyTemplateId,
          autoReplyParams,
          { publicKey: emailJsConfig.publicKey }
        );
        emailJsAutoReplySent = true;
      } catch (autoReplyErr) {
        console.warn('[contact] EmailJS auto-reply delivery warning:', autoReplyErr);
      }
    }

    let telemetryWarning: string | null = null;
    try {
      const res = await fetchFn('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          skipAutoReply: emailJsAutoReplySent,
        }),
      });
      const parsed = await parseContactApiResponse(res);
      if (!parsed.ok) {
        console.warn('[contact] Background /api/contact telemetry failed:', parsed.error);
        telemetryWarning = emailJsAutoReplySent
          ? 'Your email was delivered, though backup logging and Telegram notification could not be confirmed.'
          : 'Your email was delivered, though backup logging, Telegram notification, and acknowledgment email fallback could not be confirmed.';
      } else {
        telemetryWarning = buildTelemetryWarning(parsed, {
          viaEmailJs: true,
          emailJsAutoReplySent,
        });
      }
    } catch (telemetryErr) {
      console.warn('[contact] Background /api/contact request failed:', telemetryErr);
      telemetryWarning = emailJsAutoReplySent
        ? 'Your email was delivered, though backup logging and Telegram notification could not be confirmed.'
        : 'Your email was delivered, though backup logging, Telegram notification, and acknowledgment email fallback could not be confirmed.';
    }

    return {
      delivered: true,
      emailJsAutoReplySent,
      telemetryWarning,
    };
  }

  // Fallback path when EMAILJS_OWNER_TEMPLATE_ID is absent: /api/contact is primary delivery
  const res = await fetchFn('/api/contact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const parsed = await parseContactApiResponse(res);
  if (!parsed.ok) {
    throw new Error(parsed.error || 'Failed to submit contact message');
  }

  return {
    delivered: true,
    emailJsAutoReplySent: false,
    telemetryWarning: buildTelemetryWarning(parsed, {
      viaEmailJs: false,
      emailJsAutoReplySent: false,
    }),
  };
}
