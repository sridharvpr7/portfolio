import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  getClientIp,
  rateLimit,
  parseValidIp,
  maybePruneStore,
  getRateLimitStoreSize,
  clearRateLimitStore,
  MAX_STORE_SIZE,
} from '../lib/ratelimit';
import { parseJsonBody, PayloadTooLargeError, MalformedJsonError, MAX_JSON_BODY_BYTES } from '../server-router';
import { setupTelegramWebhook } from '../lib/telegram';
import { sendContactAutoReply, sendWelcomeEmail } from '../lib/email';
import githubActivityHandler, { clearGitHubActivityCache } from '../github/activity';

function makeMockRes() {
  const res: any = {
    _status: 200,
    _json: null as any,
    headers: {} as Record<string, string>,
    status(code: number) {
      this._status = code;
      return this;
    },
    json(data: unknown) {
      this._json = data;
      return this;
    },
    end() {
      return this;
    },
    setHeader(name: string, val: string) {
      this.headers[name.toLowerCase()] = val;
      return this;
    },
  };
  return res;
}

describe('P0-1 & P1-1: Telegram Webhook Security & Fail-Closed Verification', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = 'mock-token-123';
    process.env.TELEGRAM_CHAT_ID = '123456789';
    process.env.APP_BASE_URL = 'https://sridhar-vpr-portfolio.onrender.com';
  });

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it('rejects GET ?action=setWebhook and ?action=deleteWebhook with 403', async () => {
    const { default: webhookHandler } = await import('../telegram/webhook');

    for (const action of ['setWebhook', 'deleteWebhook']) {
      const req: any = { method: 'GET', headers: {}, query: { action, url: 'https://evil.example.com' } };
      const res = makeMockRes();
      await webhookHandler(req, res);
      expect(res._status).toBe(403);
    }
  });

  it('GET /api/telegram/webhook never exposes bot identity, webhookInfo, or masked chat IDs', async () => {
    const { default: webhookHandler } = await import('../telegram/webhook');
    const req: any = { method: 'GET', headers: {}, query: {} };
    const res = makeMockRes();
    await webhookHandler(req, res);

    expect(res._status).toBe(200);
    expect(res._json.bot).toBeUndefined();
    expect(res._json.webhookInfo).toBeUndefined();
    expect(res._json.webhookEndpoint).toBeUndefined();
    expect(res._json.configured.allowedChatIdsMasked).toBeUndefined();
  });

  it('setupTelegramWebhook rejects arbitrary URLs and missing TELEGRAM_WEBHOOK_SECRET', async () => {
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    const noSecret = await setupTelegramWebhook('https://sridhar-vpr-portfolio.onrender.com');
    expect(noSecret.ok).toBe(false);

    process.env.TELEGRAM_WEBHOOK_SECRET = 'valid-secret';
    const evilUrl = await setupTelegramWebhook('https://attacker.example.com');
    expect(evilUrl.ok).toBe(false);
    expect(evilUrl.description).toContain('Invalid or untrusted');
  });

  it('POST /api/telegram/webhook fails closed (503) when TELEGRAM_WEBHOOK_SECRET is missing', async () => {
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    const { default: webhookHandler } = await import('../telegram/webhook');

    const req: any = {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'anything' },
      body: { update_id: 1, message: { chat: { id: 123456789 }, text: '/help' } },
    };
    const res = makeMockRes();
    await webhookHandler(req, res);
    expect(res._status).toBe(503);
  });

  it('POST /api/telegram/webhook rejects missing or invalid secret token with 403', async () => {
    process.env.TELEGRAM_WEBHOOK_SECRET = 'expected-secret';
    const { default: webhookHandler } = await import('../telegram/webhook');

    for (const token of [undefined, '', 'wrong-secret']) {
      const req: any = {
        method: 'POST',
        headers: token !== undefined ? { 'x-telegram-bot-api-secret-token': token } : {},
        body: { update_id: 1, message: { chat: { id: 123456789 }, text: '/help' } },
      };
      const res = makeMockRes();
      await webhookHandler(req, res);
      expect(res._status).toBe(403);
    }
  });

  it('ignores unauthorized Telegram chats without replying or polluting rate-limit store', async () => {
    clearRateLimitStore();
    process.env.TELEGRAM_WEBHOOK_SECRET = 'expected-secret';
    process.env.TELEGRAM_CHAT_ID = '123456789';
    const origFetch = global.fetch;
    const fetchMock = vi.fn();
    global.fetch = fetchMock;

    try {
      const { default: webhookHandler } = await import('../telegram/webhook');
      const req: any = {
        method: 'POST',
        headers: { 'x-telegram-bot-api-secret-token': 'expected-secret' },
        body: { update_id: 99, message: { chat: { id: 999888777 }, text: '/views' } },
      };
      const res = makeMockRes();
      await webhookHandler(req, res);

      expect(res._status).toBe(200);
      expect(res._json.status).toBe('unauthorized');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(getRateLimitStoreSize()).toBe(0);
    } finally {
      global.fetch = origFetch;
    }
  });
});

describe('P1-2: Contact API Security & Email Relay Prevention', () => {
  it('rejects CRLF header injection attempts in contact fields', async () => {
    const { default: contactHandler } = await import('../contact');
    const req: any = {
      method: 'POST',
      headers: {},
      socket: { remoteAddress: '198.51.100.10' },
      body: {
        name: 'Alice\r\nBcc: victim@example.com',
        email: 'alice@example.com',
        subject: 'Hello',
        message: 'Testing header injection protection.',
      },
    };
    const res = makeMockRes();
    await contactHandler(req, res);
    expect(res._status).toBe(400);
  });

  it('rejects non-boolean skipAutoReply with 400', async () => {
    const { default: contactHandler } = await import('../contact');
    for (const badVal of ['true', 1, {}, []]) {
      const req: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.11' },
        body: {
          name: 'Valid User',
          email: 'valid@example.com',
          subject: 'Hello',
          message: 'Valid message body of sufficient length.',
          skipAutoReply: badVal,
        },
      };
      const res = makeMockRes();
      await contactHandler(req, res);
      expect(res._status).toBe(400);
    }
  });

  it('enforces per-recipient rate limit even when skipAutoReply is true, while sparing duplicates', async () => {
    const { default: contactHandler } = await import('../contact');
    const origDb = process.env.DATABASE_URL;
    const origFetch = global.fetch;
    delete process.env.DATABASE_URL;

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'ok' }) });
    global.fetch = fetchMock;

    try {
      const targetEmail = `relay-test-${Date.now()}@example.com`;

      // 1. Two distinct submissions with skipAutoReply: true still consume the 2/15m recipient quota
      for (let i = 1; i <= 2; i++) {
        const req: any = {
          method: 'POST',
          headers: {},
          socket: { remoteAddress: `198.51.100.${20 + i}` },
          body: {
            name: 'Valid User',
            email: targetEmail,
            subject: `Subject ${i}`,
            message: `Unique valid message number ${i} for rate limit test.`,
            skipAutoReply: true,
          },
        };
        const res = makeMockRes();
        await contactHandler(req, res);
        expect(res._status).toBe(200);
        expect(res._json.emailSent).toBe(false);
      }

      // 2. Duplicate of submission 2 short-circuits cleanly (200 duplicate) instead of 429
      const dupReq: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.25' },
        body: {
          name: 'Valid User',
          email: targetEmail,
          subject: 'Subject 2',
          message: 'Unique valid message number 2 for rate limit test.',
          skipAutoReply: true,
        },
      };
      const dupRes = makeMockRes();
      await contactHandler(dupReq, dupRes);
      expect(dupRes._status).toBe(200);
      expect(dupRes._json.duplicate).toBe(true);

      // 3. Third distinct submission is rate-limited (429) even with skipAutoReply: true
      const blockedReq: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.99' },
        body: {
          name: 'Valid User',
          email: targetEmail,
          subject: 'Subject 3',
          message: 'Third message to same recipient should be rate-limited.',
          skipAutoReply: true,
        },
      };
      const blockedRes = makeMockRes();
      await contactHandler(blockedReq, blockedRes);
      expect(blockedRes._status).toBe(429);
    } finally {
      global.fetch = origFetch;
      if (origDb) process.env.DATABASE_URL = origDb;
    }
  });

  it('prevents concurrent duplicate notifications via atomic DB ON CONFLICT DO NOTHING RETURNING', async () => {
    const dbClient = await import('../db/client');
    const { default: contactHandler } = await import('../contact');
    const origDb = process.env.DATABASE_URL;
    const origTgToken = process.env.TELEGRAM_BOT_TOKEN;
    const origTgChat = process.env.TELEGRAM_CHAT_ID;
    const origFetch = global.fetch;

    process.env.DATABASE_URL = 'postgres://mock:mock@localhost:5432/mock';
    process.env.TELEGRAM_BOT_TOKEN = 'mock-tg-token';
    process.env.TELEGRAM_CHAT_ID = '123456789';

    let inserted = false;
    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
      const query = strings.join(' ');
      if (query.includes('CREATE TABLE')) return [];
      if (query.includes('FROM contact_submissions') && !inserted) return [];
      if (query.includes('INSERT INTO contact_submissions')) {
        if (!inserted) {
          inserted = true;
          return [{ submission_id: 'sub_winner_1' }];
        }
        return []; // Conflict on concurrent insert
      }
      if (query.includes('FROM contact_submissions') && inserted) {
        return [{ submission_id: 'sub_winner_1', email_sent: false, telegram_sent: true }];
      }
      return [];
    });

    const spy = vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    global.fetch = fetchMock;

    try {
      const payload = {
        name: 'Concurrent User',
        email: `concurrent-${Date.now()}@example.com`,
        subject: 'Race Check',
        message: 'Testing concurrent atomic DB idempotency lock.',
        skipAutoReply: true,
      };

      const req1: any = { method: 'POST', headers: {}, socket: { remoteAddress: '198.51.100.61' }, body: payload };
      const req2: any = { method: 'POST', headers: {}, socket: { remoteAddress: '198.51.100.62' }, body: payload };
      const res1 = makeMockRes();
      const res2 = makeMockRes();

      await Promise.all([contactHandler(req1, res1), contactHandler(req2, res2)]);

      expect(res1._status).toBe(200);
      expect(res2._status).toBe(200);
      const duplicates = [res1._json, res2._json].filter((j) => j.duplicate === true);
      expect(duplicates).toHaveLength(1);
      // Telegram notification fetch must fire only ONCE for the winner
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      global.fetch = origFetch;
      if (origDb) process.env.DATABASE_URL = origDb;
      else delete process.env.DATABASE_URL;
      if (origTgToken) process.env.TELEGRAM_BOT_TOKEN = origTgToken;
      else delete process.env.TELEGRAM_BOT_TOKEN;
      if (origTgChat) process.env.TELEGRAM_CHAT_ID = origTgChat;
      else delete process.env.TELEGRAM_CHAT_ID;
    }
  });

  it('fails safely (503) without notifications when DB table initialization fails', async () => {
    const dbClient = await import('../db/client');
    const { default: contactHandler } = await import('../contact');
    const origDb = process.env.DATABASE_URL;
    const origFetch = global.fetch;

    process.env.DATABASE_URL = 'postgres://user:secret@localhost:5432/db';
    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
      if (strings.join(' ').includes('CREATE TABLE')) {
        throw new Error('permission denied for schema public (secret-sql-detail)');
      }
      return [];
    });
    const spy = vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);
    const fetchMock = vi.fn();
    global.fetch = fetchMock;

    try {
      const req: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.71' },
        body: {
          name: 'DB Init Fail',
          email: `dbinit-${Date.now()}@example.com`,
          subject: 'Init Failure',
          message: 'Testing safe failure when CREATE TABLE fails.',
        },
      };
      const res = makeMockRes();
      await contactHandler(req, res);

      expect(res._status).toBe(503);
      expect(res._json.ok).toBeUndefined();
      expect(JSON.stringify(res._json)).not.toContain('secret-sql-detail');
      expect(JSON.stringify(res._json)).not.toContain('postgres://');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      global.fetch = origFetch;
      if (origDb !== undefined) process.env.DATABASE_URL = origDb;
      else delete process.env.DATABASE_URL;
    }
  });

  it('fails safely (503) without notifications when DB duplicate lookup fails', async () => {
    const dbClient = await import('../db/client');
    const { default: contactHandler } = await import('../contact');
    const origDb = process.env.DATABASE_URL;
    const origFetch = global.fetch;

    process.env.DATABASE_URL = 'postgres://mock:mock@localhost:5432/mock';
    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
      const query = strings.join(' ');
      if (query.includes('CREATE TABLE')) return [];
      if (query.includes('SELECT submission_id')) {
        throw new Error('SELECT idempotency_key failed');
      }
      return [];
    });
    const spy = vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);
    const fetchMock = vi.fn();
    global.fetch = fetchMock;

    try {
      const req: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.72' },
        body: {
          name: 'DB Lookup Fail',
          email: `dblookup-${Date.now()}@example.com`,
          subject: 'Lookup Failure',
          message: 'Testing safe failure when duplicate lookup fails.',
        },
      };
      const res = makeMockRes();
      await contactHandler(req, res);

      expect(res._status).toBe(503);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      global.fetch = origFetch;
      if (origDb !== undefined) process.env.DATABASE_URL = origDb;
      else delete process.env.DATABASE_URL;
    }
  });

  it('fails safely (503) without notifications when DB atomic INSERT fails or DB is unavailable', async () => {
    const dbClient = await import('../db/client');
    const { default: contactHandler } = await import('../contact');
    const origDb = process.env.DATABASE_URL;
    const origFetch = global.fetch;

    process.env.DATABASE_URL = 'postgres://mock:mock@localhost:5432/mock';
    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
      const query = strings.join(' ');
      if (query.includes('CREATE TABLE')) return [];
      if (query.includes('SELECT submission_id')) return [];
      if (query.includes('INSERT INTO contact_submissions')) {
        throw new Error('connection terminated unexpectedly');
      }
      return [];
    });
    const spy = vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);
    const fetchMock = vi.fn();
    global.fetch = fetchMock;

    try {
      const req1: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.73' },
        body: {
          name: 'DB Insert Fail',
          email: `dbinsert-${Date.now()}@example.com`,
          subject: 'Insert Failure',
          message: 'Testing safe failure when atomic INSERT fails.',
        },
      };
      const res1 = makeMockRes();
      await contactHandler(req1, res1);
      expect(res1._status).toBe(503);
      expect(fetchMock).not.toHaveBeenCalled();

      // Simulate getDb() throwing directly (DB completely unavailable)
      spy.mockImplementation(() => {
        throw new Error('Neon connection refused');
      });
      const req2: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.74' },
        body: {
          name: 'DB Unavailable',
          email: `dbunavail-${Date.now()}@example.com`,
          subject: 'DB Down',
          message: 'Testing safe failure when getDb throws.',
        },
      };
      const res2 = makeMockRes();
      await contactHandler(req2, res2);
      expect(res2._status).toBe(503);
      expect(res2._json.ok).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      global.fetch = origFetch;
      if (origDb !== undefined) process.env.DATABASE_URL = origDb;
      else delete process.env.DATABASE_URL;
    }
  });

  it('returns 503 without notifications when atomic INSERT conflicts and conflict SELECT returns empty', async () => {
    const dbClient = await import('../db/client');
    const { default: contactHandler } = await import('../contact');
    const origDb = process.env.DATABASE_URL;
    const origFetch = global.fetch;

    process.env.DATABASE_URL = 'postgres://mock:mock@localhost:5432/mock';
    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
      const query = strings.join(' ');
      if (query.includes('CREATE TABLE')) return [];
      if (query.includes('SELECT submission_id')) return [];
      if (query.includes('INSERT INTO contact_submissions')) return [];
      return [];
    });
    const spy = vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);
    const fetchMock = vi.fn();
    global.fetch = fetchMock;

    try {
      const req: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.75' },
        body: {
          name: 'Empty Conflict User',
          email: `emptyconflict-${Date.now()}@example.com`,
          subject: 'Conflict Empty',
          message: 'Testing empty conflict SELECT returns 503 safely.',
        },
      };
      const res = makeMockRes();
      await contactHandler(req, res);

      expect(res._status).toBe(503);
      expect(res._json.ok).toBeUndefined();
      expect(res._json.submissionId).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      global.fetch = origFetch;
      if (origDb !== undefined) process.env.DATABASE_URL = origDb;
      else delete process.env.DATABASE_URL;
    }
  });

  it('preserves delivery results and does not retry notifications if telemetry UPDATE fails', async () => {
    const dbClient = await import('../db/client');
    const { default: contactHandler } = await import('../contact');
    const origDb = process.env.DATABASE_URL;
    const origTgToken = process.env.TELEGRAM_BOT_TOKEN;
    const origTgChat = process.env.TELEGRAM_CHAT_ID;
    const origResend = process.env.RESEND_API_KEY;
    const origFrom = process.env.EMAIL_FROM_ADDRESS;
    const origFetch = global.fetch;

    process.env.DATABASE_URL = 'postgres://mock:mock@localhost:5432/mock';
    process.env.TELEGRAM_BOT_TOKEN = 'mock-tg-token';
    process.env.TELEGRAM_CHAT_ID = '123456789';
    process.env.RESEND_API_KEY = 'mock-resend-key';
    process.env.EMAIL_FROM_ADDRESS = 'Sridhar <onboarding@resend.dev>';

    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
      const query = strings.join(' ');
      if (query.includes('CREATE TABLE')) return [];
      if (query.includes('SELECT submission_id')) return [];
      if (query.includes('INSERT INTO contact_submissions')) return [{ submission_id: 'sub_tel_fail' }];
      if (query.includes('UPDATE contact_submissions')) {
        throw new Error('telemetry write timeout');
      }
      return [];
    });
    const spy = vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, id: 'em_1' }) });
    global.fetch = fetchMock;

    try {
      const req: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.76' },
        body: {
          name: 'Telemetry Fail User',
          email: `telfail-${Date.now()}@example.com`,
          subject: 'Telemetry Failure',
          message: 'Testing telemetry UPDATE failure preserves delivery status.',
        },
      };
      const res = makeMockRes();
      await contactHandler(req, res);

      expect(res._status).toBe(200);
      expect(res._json.ok).toBe(true);
      expect(res._json.emailSent).toBe(true);
      expect(res._json.telegramSent).toBe(true);
      expect(res._json.telemetryPersisted).toBe(false);
      // Exactly 1 Telegram + 1 Resend call, no retries
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
      global.fetch = origFetch;
      if (origDb !== undefined) process.env.DATABASE_URL = origDb;
      else delete process.env.DATABASE_URL;
      if (origTgToken !== undefined) process.env.TELEGRAM_BOT_TOKEN = origTgToken;
      else delete process.env.TELEGRAM_BOT_TOKEN;
      if (origTgChat !== undefined) process.env.TELEGRAM_CHAT_ID = origTgChat;
      else delete process.env.TELEGRAM_CHAT_ID;
      if (origResend !== undefined) process.env.RESEND_API_KEY = origResend;
      else delete process.env.RESEND_API_KEY;
      if (origFrom !== undefined) process.env.EMAIL_FROM_ADDRESS = origFrom;
      else delete process.env.EMAIL_FROM_ADDRESS;
    }
  });

  it('distinguishes unconfirmed telemetry from confirmed delivery status on duplicate lookup', async () => {
    const dbClient = await import('../db/client');
    const { default: contactHandler } = await import('../contact');
    const origDb = process.env.DATABASE_URL;
    const origFetch = global.fetch;

    process.env.DATABASE_URL = 'postgres://mock:mock@localhost:5432/mock';
    let rowState = {
      submission_id: 'sub_unconfirmed_1',
      email_sent: false,
      telegram_sent: false,
      email_error: null as string | null,
      telegram_error: null as string | null,
    };

    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
      const query = strings.join(' ');
      if (query.includes('CREATE TABLE')) return [];
      if (query.includes('SELECT submission_id')) return [rowState];
      return [];
    });
    const spy = vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);
    const fetchMock = vi.fn();
    global.fetch = fetchMock;

    try {
      const req1: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.77' },
        body: {
          name: 'Unconfirmed Telemetry',
          email: `unconf-${Date.now()}@example.com`,
          subject: 'Unconfirmed Check',
          message: 'Testing unconfirmed duplicate telemetry status.',
        },
      };
      const res1 = makeMockRes();
      await contactHandler(req1, res1);

      expect(res1._status).toBe(200);
      expect(res1._json.duplicate).toBe(true);
      expect(res1._json.telemetryStatus).toBe('unconfirmed');
      expect(res1._json.emailSent).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();

      // Now confirm telemetry was written with client EmailJS skip marker
      rowState = {
        submission_id: 'sub_emailjs_1',
        email_sent: false,
        telegram_sent: true,
        email_error: 'Skipped server auto-reply (client EmailJS mode)',
        telegram_error: null,
      };
      const req2: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.78' },
        body: {
          name: 'EmailJS Telemetry',
          email: `emailjs-${Date.now()}@example.com`,
          subject: 'EmailJS Check',
          message: 'Testing EmailJS duplicate telemetry does not report emailSent false.',
        },
      };
      const res2 = makeMockRes();
      await contactHandler(req2, res2);

      expect(res2._status).toBe(200);
      expect(res2._json.duplicate).toBe(true);
      expect(res2._json.telemetryStatus).toBe('confirmed');
      expect(res2._json.autoReplyProvider).toBe('client_emailjs_unverified');
      expect(res2._json.resendEmailSent).toBe(false);
      expect(res2._json.emailSent).toBeNull();

      // Confirmed Resend failure -> autoReplyProvider: 'none', emailSent: false
      rowState = {
        submission_id: 'sub_resend_fail_1',
        email_sent: false,
        telegram_sent: true,
        email_error: 'RESEND_API_KEY is not configured on the server',
        telegram_error: null,
      };
      const req3: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.79' },
        body: {
          name: 'Resend Fail Telemetry',
          email: `resendfail-${Date.now()}@example.com`,
          subject: 'Resend Fail Check',
          message: 'Testing confirmed Resend failure duplicate telemetry.',
        },
      };
      const res3 = makeMockRes();
      await contactHandler(req3, res3);

      expect(res3._status).toBe(200);
      expect(res3._json.autoReplyProvider).toBe('none');
      expect(res3._json.resendEmailSent).toBe(false);
      expect(res3._json.emailSent).toBe(false);

      // Confirmed Resend success -> autoReplyProvider: 'resend', emailSent: true
      rowState = {
        submission_id: 'sub_resend_ok_1',
        email_sent: true,
        telegram_sent: true,
        email_error: null,
        telegram_error: null,
      };
      const req4: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.80' },
        body: {
          name: 'Resend OK Telemetry',
          email: `resendok-${Date.now()}@example.com`,
          subject: 'Resend OK Check',
          message: 'Testing confirmed Resend success duplicate telemetry.',
        },
      };
      const res4 = makeMockRes();
      await contactHandler(req4, res4);

      expect(res4._status).toBe(200);
      expect(res4._json.autoReplyProvider).toBe('resend');
      expect(res4._json.resendEmailSent).toBe(true);
      expect(res4._json.emailSent).toBe(true);
    } finally {
      spy.mockRestore();
      global.fetch = origFetch;
      if (origDb !== undefined) process.env.DATABASE_URL = origDb;
      else delete process.env.DATABASE_URL;
    }
  });

  it('skips Resend when skipAutoReply is true without marking Resend as sent, and falls back to Resend when skipAutoReply is false', async () => {
    const { default: contactHandler } = await import('../contact');
    const origDb = process.env.DATABASE_URL;
    const origResend = process.env.RESEND_API_KEY;
    const origFrom = process.env.EMAIL_FROM_ADDRESS;
    const origFetch = global.fetch;

    delete process.env.DATABASE_URL;
    process.env.RESEND_API_KEY = 'mock-resend-key';
    process.env.EMAIL_FROM_ADDRESS = 'Sridhar <onboarding@resend.dev>';

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'resend_123' }) });
    global.fetch = fetchMock;

    try {
      // 1. Client EmailJS succeeded -> skipAutoReply: true -> Resend NOT called, emailSent remains false
      const skipRes = makeMockRes();
      await contactHandler(
        {
          method: 'POST',
          headers: {},
          socket: { remoteAddress: '198.51.100.81' },
          body: {
            name: 'EmailJS User',
            email: `skip-${Date.now()}@example.com`,
            subject: 'EmailJS Success',
            message: 'Testing that skipAutoReply skips Resend without claiming Resend succeeded.',
            skipAutoReply: true,
          },
        } as any,
        skipRes
      );

      expect(skipRes._status).toBe(200);
      expect(skipRes._json.emailSent).toBe(false);
      expect(skipRes._json.resendEmailSent).toBe(false);
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('resend.com'))).toBe(false);

      // 2. Client EmailJS failed -> skipAutoReply: false -> Resend fallback IS attempted
      const fallbackRes = makeMockRes();
      await contactHandler(
        {
          method: 'POST',
          headers: {},
          socket: { remoteAddress: '198.51.100.82' },
          body: {
            name: 'Fallback User',
            email: `fallback-${Date.now()}@example.com`,
            subject: 'EmailJS Failed',
            message: 'Testing that skipAutoReply false triggers Resend fallback.',
            skipAutoReply: false,
          },
        } as any,
        fallbackRes
      );

      expect(fallbackRes._status).toBe(200);
      expect(fallbackRes._json.emailSent).toBe(true);
      expect(fallbackRes._json.resendEmailSent).toBe(true);
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('resend.com'))).toBe(true);
    } finally {
      global.fetch = origFetch;
      if (origDb !== undefined) process.env.DATABASE_URL = origDb;
      else delete process.env.DATABASE_URL;
      if (origResend !== undefined) process.env.RESEND_API_KEY = origResend;
      else delete process.env.RESEND_API_KEY;
      if (origFrom !== undefined) process.env.EMAIL_FROM_ADDRESS = origFrom;
      else delete process.env.EMAIL_FROM_ADDRESS;
    }
  });

  it('ContactSection.tsx delegates to submitContactWorkflow and tracks emailJsAutoReplySent rather than template ID presence', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const sectionSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/sections/ContactSection.tsx'),
      'utf8'
    );
    const workflowSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/sections/contactSubmission.ts'),
      'utf8'
    );
    expect(sectionSource).toContain('submitContactWorkflow');
    expect(sectionSource).not.toContain('skipAutoReply: Boolean(EMAILJS_AUTOREPLY_TEMPLATE_ID)');
    expect(workflowSource).toContain('let emailJsAutoReplySent = false;');
    expect(workflowSource).toContain('emailJsAutoReplySent = true;');
    expect(workflowSource).toContain('skipAutoReply: emailJsAutoReplySent');
  });

  it('sendContactAutoReply and sendWelcomeEmail reject CRLF and malformed recipients', async () => {
    process.env.RESEND_API_KEY = 'mock-key';
    process.env.EMAIL_FROM_ADDRESS = 'Sridhar <onboarding@resend.dev>';

    const autoRes = await sendContactAutoReply({
      to: 'bad\r\n@example.com',
      name: 'Test',
      subject: 'Hello',
    });
    expect(autoRes.ok).toBe(false);
    expect(autoRes.error).toContain('Invalid recipient');

    const origFetch = global.fetch;
    const fetchMock = vi.fn();
    global.fetch = fetchMock;
    try {
      expect(await sendWelcomeEmail({ to: 'bad\r\n@example.com', name: 'Test', subject: 'Hi' })).toBe(false);
      expect(await sendWelcomeEmail({ to: 'not-an-email', name: 'Test', subject: 'Hi' })).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = origFetch;
    }
  });
});

describe('P1-3: Rate Limiting, Trusted Proxy IP & Heartbeat Protection', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    clearRateLimitStore();
    delete process.env.RENDER;
    delete process.env.TRUST_PROXY;
    delete process.env.TRUSTED_PROXY_IPS;
  });

  afterEach(() => {
    process.env = { ...origEnv };
    vi.useRealTimers();
  });

  it('ignores spoofed X-Forwarded-For from an untrusted public peer', () => {
    process.env.RENDER = 'true';
    const ip = getClientIp({
      headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' },
      socket: { remoteAddress: '198.51.100.44' },
    });
    expect(ip).toBe('198.51.100.44');
  });

  it('never trusts X-Forwarded-For solely because socket is private/loopback when proxy trust is disabled', () => {
    const ipLoopback = getClientIp({
      headers: { 'x-forwarded-for': '203.0.113.99' },
      socket: { remoteAddress: '127.0.0.1' },
    });
    expect(ipLoopback).toBe('127.0.0.1');

    const ipPrivate = getClientIp({
      headers: { 'x-forwarded-for': '203.0.113.99' },
      socket: { remoteAddress: '10.0.0.5' },
    });
    expect(ipPrivate).toBe('10.0.0.5');
  });

  it('extracts rightmost client IP for trusted Render proxy requests', () => {
    process.env.RENDER = 'true';
    const ip = getClientIp({
      headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.77' },
      socket: { remoteAddress: '10.0.0.5' },
    });
    expect(ip).toBe('203.0.113.77');

    // Explicit TRUSTED_PROXY_IPS support
    delete process.env.RENDER;
    process.env.TRUSTED_PROXY_IPS = '10.20.30.40';
    const ipExplicit = getClientIp({
      headers: { 'x-forwarded-for': '198.51.100.12' },
      socket: { remoteAddress: '10.20.30.40' },
    });
    expect(ipExplicit).toBe('198.51.100.12');
  });

  it('rejects missing and malformed X-Forwarded-For entries and falls back to remote IP', () => {
    process.env.RENDER = 'true';
    expect(
      getClientIp({ headers: {}, socket: { remoteAddress: '10.0.0.5' } })
    ).toBe('10.0.0.5');

    for (const badHeader of ['not-an-ip', '999.999.999.999', '1.2.3.4, bad-hop', '203.0.113.5:8080', '']) {
      const ip = getClientIp({
        headers: { 'x-forwarded-for': badHeader },
        socket: { remoteAddress: '10.0.0.5' },
      });
      expect(ip).toBe('10.0.0.5');
    }
  });

  it('normalizes IPv4-mapped IPv6 and uppercase IPv6 addresses consistently', () => {
    process.env.RENDER = 'true';
    expect(parseValidIp('::ffff:203.0.113.5')).toBe('203.0.113.5');
    expect(parseValidIp('2001:DB8::1')).toBe('2001:db8::1');
    expect(parseValidIp('invalid')).toBeNull();

    const ip = getClientIp({
      headers: { 'x-forwarded-for': '::ffff:203.0.113.5' },
      socket: { remoteAddress: '::ffff:127.0.0.1' },
    });
    expect(ip).toBe('203.0.113.5');

    // Pure IPv6 client behind IPv6 ULA/link-local proxy
    const ipv6 = getClientIp({
      headers: { 'x-forwarded-for': '2001:DB8::42, fd00::1' },
      socket: { remoteAddress: 'fe80::1' },
    });
    expect(ipv6).toBe('2001:db8::42');
  });

  it('handles multiple X-Forwarded-For header values without discarding earlier entries', () => {
    process.env.RENDER = 'true';
    // When earlier header has the client IP and last header only has a trusted proxy hop
    const ip = getClientIp({
      headers: { 'x-forwarded-for': ['203.0.113.45, 10.0.0.2', '10.0.0.3'] },
      socket: { remoteAddress: '10.0.0.1' },
    });
    expect(ip).toBe('203.0.113.45');

    // Any malformed entry in an earlier header invalidates the entire chain
    const invalidEarly = getClientIp({
      headers: { 'x-forwarded-for': ['not-an-ip', '203.0.113.45'] },
      socket: { remoteAddress: '10.0.0.1' },
    });
    expect(invalidEarly).toBe('10.0.0.1');
  });

  it('enforces 10,000-entry store capacity and cleans up expired entries', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T10:00:00Z'));
    clearRateLimitStore();

    // Fill 5,000 short-lived keys and 5,000 longer-lived keys
    for (let i = 0; i < 5000; i++) {
      rateLimit(`short:${i}`, 5, 1_000);
    }
    for (let i = 0; i < 5000; i++) {
      rateLimit(`long:${i}`, 5, 300_000);
    }
    expect(getRateLimitStoreSize()).toBe(MAX_STORE_SIZE);

    // Advance past short window + prune interval
    vi.advanceTimersByTime(65_000);
    maybePruneStore();
    expect(getRateLimitStoreSize()).toBe(5000);

    // Fill back to cap + 50 more -> store size must never exceed MAX_STORE_SIZE
    for (let i = 0; i < 5050; i++) {
      rateLimit(`overflow:${i}`, 5, 60_000);
    }
    expect(getRateLimitStoreSize()).toBeLessThanOrEqual(MAX_STORE_SIZE);
  });

  it('rate-limits excessive POST /api/heartbeat requests with 429', async () => {
    const { default: heartbeatHandler } = await import('../heartbeat');
    const origDb = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;

    try {
      const testIp = `203.0.113.${Math.floor(Math.random() * 200) + 10}`;
      for (let i = 0; i < 30; i++) {
        const req: any = {
          method: 'POST',
          headers: {},
          socket: { remoteAddress: testIp },
          body: {},
        };
        const res = makeMockRes();
        await heartbeatHandler(req, res);
        expect([200, 400]).toContain(res._status);
      }

      const overReq: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: testIp },
        body: {},
      };
      const overRes = makeMockRes();
      await heartbeatHandler(overReq, overRes);
      expect(overRes._status).toBe(429);
    } finally {
      if (origDb) process.env.DATABASE_URL = origDb;
    }
  });

  it('rateLimit helper enforces window limits accurately', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    clearRateLimitStore();

    const key = 'unit:deterministic-window';
    expect(rateLimit(key, 2, 60_000)).toEqual({ allowed: true, remaining: 1 });
    expect(rateLimit(key, 2, 60_000)).toEqual({ allowed: true, remaining: 0 });
    expect(rateLimit(key, 2, 60_000)).toEqual({ allowed: false, remaining: 0 });

    // Window expiry resets counter cleanly
    vi.advanceTimersByTime(60_001);
    expect(rateLimit(key, 2, 60_000)).toEqual({ allowed: true, remaining: 1 });

    // Invalid limits fail closed
    expect(rateLimit('unit:invalid-max', 0, 60_000)).toEqual({ allowed: false, remaining: 0 });
    expect(rateLimit('unit:invalid-win', 5, 0)).toEqual({ allowed: false, remaining: 0 });
  });

  it('never evicts active entries under store pressure and fails closed for new keys', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T13:00:00Z'));
    clearRateLimitStore();

    // Exhaust quota for an attacker key first (oldest entry in the store)
    const attackerKey = 'attacker:203.0.113.10';
    expect(rateLimit(attackerKey, 2, 300_000).allowed).toBe(true);
    expect(rateLimit(attackerKey, 2, 300_000).allowed).toBe(true);
    expect(rateLimit(attackerKey, 2, 300_000).allowed).toBe(false);

    // Fill remaining 9,999 slots with active entries
    for (let i = 1; i < MAX_STORE_SIZE; i++) {
      expect(rateLimit(`active:${i}`, 5, 300_000).allowed).toBe(true);
    }
    expect(getRateLimitStoreSize()).toBe(MAX_STORE_SIZE);

    // Flood with new keys while all 10,000 entries are active -> must fail closed
    for (let i = 0; i < 25; i++) {
      expect(rateLimit(`flood:${i}`, 5, 300_000)).toEqual({ allowed: false, remaining: 0 });
    }
    expect(getRateLimitStoreSize()).toBe(MAX_STORE_SIZE);

    // Attacker's active rate-limit record must NOT have been evicted
    expect(rateLimit(attackerKey, 2, 300_000)).toEqual({ allowed: false, remaining: 0 });
  });

  it('reclaims expired entries when capacity is reached without evicting active records', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T14:00:00Z'));
    clearRateLimitStore();

    const activeKey = 'active:preserved';
    expect(rateLimit(activeKey, 2, 300_000).allowed).toBe(true);
    expect(rateLimit(activeKey, 2, 300_000).allowed).toBe(true);
    expect(rateLimit(activeKey, 2, 300_000).allowed).toBe(false);

    // Fill remaining 9,999 slots with short-lived entries
    for (let i = 1; i < MAX_STORE_SIZE; i++) {
      expect(rateLimit(`ephemeral:${i}`, 5, 1_000).allowed).toBe(true);
    }
    expect(getRateLimitStoreSize()).toBe(MAX_STORE_SIZE);

    // Advance past ephemeral window (1s), still within activeKey window (300s)
    vi.advanceTimersByTime(2_000);

    // A new key triggers expired-entry cleanup and succeeds; activeKey stays blocked
    expect(rateLimit('new:after-expiry', 5, 60_000)).toEqual({ allowed: true, remaining: 4 });
    expect(getRateLimitStoreSize()).toBe(2);
    expect(rateLimit(activeKey, 2, 300_000)).toEqual({ allowed: false, remaining: 0 });
  });
});

describe('P1-4: Request Body Size Limit (HTTP 413)', () => {
  it('rejects requests exceeding MAX_JSON_BODY_BYTES via Content-Length', async () => {
    const req: any = new EventEmitter();
    req.headers = {
      'content-type': 'application/json',
      'content-length': String(MAX_JSON_BODY_BYTES + 1),
    };
    await expect(parseJsonBody(req)).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it('rejects streamed chunks exceeding size limit with PayloadTooLargeError', async () => {
    const req: any = new EventEmitter();
    req.headers = { 'content-type': 'application/json' };
    req.destroy = vi.fn();

    const promise = parseJsonBody(req, 128);
    req.emit('data', Buffer.alloc(100, 'a'));
    req.emit('data', Buffer.alloc(50, 'b'));

    await expect(promise).rejects.toBeInstanceOf(PayloadTooLargeError);
    expect(req.destroy).toHaveBeenCalled();
  });

  it('rejects malformed JSON with MalformedJsonError (HTTP 400) without exposing internals', async () => {
    const req: any = new EventEmitter();
    req.headers = { 'content-type': 'application/json' };
    const promise = parseJsonBody(req);
    req.emit('data', Buffer.from('{bad json'));
    req.emit('end');
    await expect(promise).rejects.toBeInstanceOf(MalformedJsonError);
  });

  it('resolves empty JSON body to {} and parses valid JSON cleanly', async () => {
    const emptyReq: any = new EventEmitter();
    emptyReq.headers = { 'content-type': 'application/json' };
    const emptyPromise = parseJsonBody(emptyReq);
    emptyReq.emit('end');
    await expect(emptyPromise).resolves.toEqual({});

    const validReq: any = new EventEmitter();
    validReq.headers = { 'content-type': 'application/json' };
    const validPromise = parseJsonBody(validReq);
    validReq.emit('data', Buffer.from('{"ok":true}'));
    validReq.emit('end');
    await expect(validPromise).resolves.toEqual({ ok: true });
  });
});

describe('P1-5: GitHub Activity Failure Handling (No Fabricated Data)', () => {
  const origFetch = global.fetch;

  beforeEach(() => {
    clearGitHubActivityCache();
  });

  afterEach(() => {
    global.fetch = origFetch;
    vi.useRealTimers();
  });

  it('returns 503 unavailable and enforces negative-cache cooldown during outage', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 429 });
    global.fetch = fetchMock;

    const req1: any = { method: 'GET', headers: {} };
    const res1 = makeMockRes();
    await githubActivityHandler(req1, res1);

    expect(res1._status).toBe(503);
    expect(res1._json.available).toBe(false);
    expect(res1._json.repos).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Second request within 60s cooldown must NOT hit upstream fetch again
    const req2: any = { method: 'GET', headers: {} };
    const res2 = makeMockRes();
    await githubActivityHandler(req2, res2);
    expect(res2._status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('serves stale real cache when a refresh fails after a prior successful fetch', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T10:00:00Z'));

    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/repos?sort=updated&per_page=8')) {
        return {
          ok: true,
          json: async () => [
            {
              id: 101,
              name: 'portfolio',
              description: 'Real repo',
              html_url: 'https://github.com/sridharvpr7/portfolio',
              stargazers_count: 1,
              forks_count: 0,
              language: 'TypeScript',
              updated_at: '2026-12-09T09:00:00Z',
            },
          ],
        };
      }
      return {
        ok: true,
        json: async () => ({
          login: 'sridharvpr7',
          name: 'Sridhar VPR',
          avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
          html_url: 'https://github.com/sridharvpr7',
          public_repos: 1,
          followers: 1,
          following: 1,
          bio: 'ECE Student',
        }),
      };
    });

    const okRes = makeMockRes();
    await githubActivityHandler({ method: 'GET', headers: {} } as any, okRes);
    expect(okRes._status).toBe(200);
    expect(okRes._json.repos).toHaveLength(1);

    // Advance past 15-minute cache TTL, then fail upstream with 503
    vi.advanceTimersByTime(16 * 60 * 1000);
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });

    const staleRes = makeMockRes();
    await githubActivityHandler({ method: 'GET', headers: {} } as any, staleRes);
    expect(staleRes._status).toBe(200);
    expect(staleRes._json.stale).toBe(true);
    expect(staleRes._json.repos[0].name).toBe('portfolio');
  });

  it('returns 503 unavailable on network timeout without fake data', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('Network timeout'));
    const req: any = { method: 'GET', headers: {} };
    const res = makeMockRes();
    await githubActivityHandler(req, res);

    expect(res._status).toBe(503);
    expect(res._json.available).toBe(false);
    expect(res._json.repos).toBeUndefined();
  });
});
