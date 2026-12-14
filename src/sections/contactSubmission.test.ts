import { describe, it, expect, vi } from 'vitest';
import {
  parseContactApiResponse,
  submitContactWorkflow,
  type ContactSubmissionPayload,
  type EmailJsSubmissionConfig,
} from './contactSubmission';

const basePayload: ContactSubmissionPayload = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  subject: 'Portfolio Inquiry',
  message: 'Interested in collaborating on an embedded systems project.',
  _hp: '',
};

const fullConfig: EmailJsSubmissionConfig = {
  serviceId: 'svc_test',
  ownerTemplateId: 'tpl_owner',
  autoReplyTemplateId: 'tpl_autoreply',
  publicKey: 'pk_test',
};

const apiOnlyConfig: EmailJsSubmissionConfig = {
  serviceId: 'svc_test',
  ownerTemplateId: undefined,
  autoReplyTemplateId: 'tpl_autoreply',
  publicKey: 'pk_test',
};

describe('parseContactApiResponse', () => {
  it('parses a valid API success response including telemetry and duplicate fields', async () => {
    const res = {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        duplicate: true,
        emailSent: null,
        resendEmailSent: false,
        autoReplyProvider: 'client_emailjs_unverified',
        telemetryStatus: 'confirmed',
        telegramSent: true,
        telemetryPersisted: true,
      }),
    };

    const parsed = await parseContactApiResponse(res);
    expect(parsed).toEqual({
      ok: true,
      duplicate: true,
      emailSent: null,
      resendEmailSent: false,
      autoReplyProvider: 'client_emailjs_unverified',
      telemetryStatus: 'confirmed',
      telegramSent: true,
      telemetryPersisted: true,
    });
  });

  it('rejects malformed JSON and non-OK HTTP responses safely', async () => {
    const malformed = await parseContactApiResponse({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    });
    expect(malformed).toEqual({ ok: false, error: 'Invalid response from contact service' });

    const nonOk = await parseContactApiResponse({
      ok: false,
      status: 503,
      json: async () => ({ error: 'Contact service is temporarily unavailable.' }),
    });
    expect(nonOk).toEqual({
      ok: false,
      error: 'Contact service is temporarily unavailable.',
    });
  });
});

describe('submitContactWorkflow', () => {
  it('A: EmailJS owner success + visitor auto-reply success sends skipAutoReply=true and ignores emailSent=false', async () => {
    const sendEmailJs = vi.fn().mockResolvedValue({ status: 200 });
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        emailSent: false,
        resendEmailSent: false,
        telegramSent: true,
        telemetryPersisted: true,
      }),
    });

    const outcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: fullConfig,
      sendEmailJs,
      fetchFn: fetchFn as any,
    });

    expect(outcome).toEqual({
      delivered: true,
      emailJsAutoReplySent: true,
      telemetryWarning: null,
    });
    expect(sendEmailJs).toHaveBeenCalledTimes(2);
    const body = JSON.parse(fetchFn.mock.calls[0]![1].body);
    expect(body.skipAutoReply).toBe(true);
  });

  it('B1: EmailJS auto-reply failure + successful Resend fallback produces no acknowledgment warning', async () => {
    const sendEmailJs = vi
      .fn()
      .mockResolvedValueOnce({ status: 200 })
      .mockRejectedValueOnce(new Error('EmailJS auto-reply quota exceeded'));
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        emailSent: true,
        resendEmailSent: true,
        telegramSent: true,
        telemetryPersisted: true,
      }),
    });

    const outcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: fullConfig,
      sendEmailJs,
      fetchFn: fetchFn as any,
    });

    expect(outcome).toEqual({
      delivered: true,
      emailJsAutoReplySent: false,
      telemetryWarning: null,
    });
    const body = JSON.parse(fetchFn.mock.calls[0]![1].body);
    expect(body.skipAutoReply).toBe(false);
  });

  it('B2: EmailJS auto-reply failure + failed Resend fallback displays acknowledgment-email warning without resending EmailJS', async () => {
    const sendEmailJs = vi
      .fn()
      .mockResolvedValueOnce({ status: 200 })
      .mockRejectedValueOnce(new Error('EmailJS auto-reply failed'));
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        emailSent: false,
        resendEmailSent: false,
        telegramSent: true,
        telemetryPersisted: true,
      }),
    });

    const outcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: fullConfig,
      sendEmailJs,
      fetchFn: fetchFn as any,
    });

    expect(outcome.delivered).toBe(true);
    expect(outcome.emailJsAutoReplySent).toBe(false);
    expect(outcome.telemetryWarning).toContain('acknowledgment email');
    expect(sendEmailJs).toHaveBeenCalledTimes(2);
  });

  it('C1: API-only fallback with successful acknowledgment email returns clean outcome', async () => {
    const sendEmailJs = vi.fn();
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        emailSent: true,
        resendEmailSent: true,
        telegramSent: true,
        telemetryPersisted: true,
      }),
    });

    const outcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: apiOnlyConfig,
      sendEmailJs,
      fetchFn: fetchFn as any,
    });

    expect(outcome).toEqual({
      delivered: true,
      emailJsAutoReplySent: false,
      telemetryWarning: null,
    });
    expect(sendEmailJs).not.toHaveBeenCalled();
  });

  it('C2: API-only fallback with failed acknowledgment email warns that acknowledgment email could not be confirmed', async () => {
    const sendEmailJs = vi.fn();
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        emailSent: false,
        resendEmailSent: false,
        telegramSent: true,
        telemetryPersisted: true,
      }),
    });

    const outcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: apiOnlyConfig,
      sendEmailJs,
      fetchFn: fetchFn as any,
    });

    expect(outcome.delivered).toBe(true);
    expect(outcome.telemetryWarning).toContain('acknowledgment email could not be confirmed');
  });

  it('C3: API-only fallback warns when both emailSent and resendEmailSent are omitted', async () => {
    const sendEmailJs = vi.fn();
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        telegramSent: true,
        telemetryPersisted: true,
      }),
    });

    const outcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: apiOnlyConfig,
      sendEmailJs,
      fetchFn: fetchFn as any,
    });

    expect(outcome.delivered).toBe(true);
    expect(outcome.telemetryWarning).toContain('acknowledgment email could not be confirmed');
  });

  it('reports database telemetry failure and Telegram notification failure accurately', async () => {
    const sendEmailJs = vi.fn().mockResolvedValue({ status: 200 });

    const dbFailFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        emailSent: false,
        telegramSent: true,
        telemetryPersisted: false,
      }),
    });
    const dbOutcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: fullConfig,
      sendEmailJs,
      fetchFn: dbFailFetch as any,
    });
    expect(dbOutcome.telemetryWarning).toContain('backup logging');

    const tgFailFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        emailSent: false,
        telegramSent: false,
        telemetryPersisted: true,
      }),
    });
    const tgOutcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: fullConfig,
      sendEmailJs,
      fetchFn: tgFailFetch as any,
    });
    expect(tgOutcome.telemetryWarning).toContain('Telegram notification');
  });

  it('D1: handles duplicate response with confirmed Resend telemetry cleanly without resending', async () => {
    const sendEmailJs = vi.fn();
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        duplicate: true,
        emailSent: true,
        resendEmailSent: true,
        autoReplyProvider: 'resend',
        telemetryStatus: 'confirmed',
      }),
    });

    const outcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: apiOnlyConfig,
      sendEmailJs,
      fetchFn: fetchFn as any,
    });

    expect(outcome.delivered).toBe(true);
    expect(outcome.telemetryWarning).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(sendEmailJs).not.toHaveBeenCalled();
  });

  it('D2: warns on duplicate response with unconfirmed telemetry or unknown email delivery status', async () => {
    const sendEmailJs = vi.fn();
    const unconfirmedFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        duplicate: true,
        emailSent: null,
        resendEmailSent: null,
        autoReplyProvider: 'unknown',
        telemetryStatus: 'unconfirmed',
      }),
    });

    const unconfirmedOutcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: apiOnlyConfig,
      sendEmailJs,
      fetchFn: unconfirmedFetch as any,
    });
    expect(unconfirmedOutcome.delivered).toBe(true);
    expect(unconfirmedOutcome.telemetryWarning).toContain('could not be confirmed');

    const unknownEmailFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        duplicate: true,
        emailSent: null,
        resendEmailSent: false,
        autoReplyProvider: 'client_emailjs_unverified',
        telemetryStatus: 'confirmed',
      }),
    });

    const unknownEmailOutcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: apiOnlyConfig,
      sendEmailJs,
      fetchFn: unknownEmailFetch as any,
    });
    expect(unknownEmailOutcome.delivered).toBe(true);
    expect(unknownEmailOutcome.telemetryWarning).toContain('acknowledgment email could not be confirmed');
    expect(unknownEmailOutcome.telemetryWarning).not.toContain('was previously sent');
  });

  it('D3: warns when duplicate response has client_emailjs_unverified, emailSent: null, and telemetryStatus: unconfirmed', async () => {
    const sendEmailJs = vi.fn();
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        duplicate: true,
        emailSent: null,
        resendEmailSent: null,
        autoReplyProvider: 'client_emailjs_unverified',
        telemetryStatus: 'unconfirmed',
      }),
    });

    const outcome = await submitContactWorkflow({
      payload: basePayload,
      emailJsConfig: apiOnlyConfig,
      sendEmailJs,
      fetchFn: fetchFn as any,
    });

    expect(outcome.delivered).toBe(true);
    expect(outcome.telemetryWarning).toContain('could not be confirmed');
    expect(outcome.telemetryWarning).not.toContain('acknowledgment email was');
    expect(sendEmailJs).not.toHaveBeenCalled();
  });
});
