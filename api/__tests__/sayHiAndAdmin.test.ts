import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as dbClient from '../db/client';
import { clearRateLimitStore } from '../lib/ratelimit';
import { clearSiteSettingsCache } from '../lib/settings';
import { createSession } from '../lib/session';

function makeMockRes() {
  const res: any = {
    _status: 200,
    _json: null as any,
    _headers: {} as Record<string, string>,
    setHeader(name: string, val: string) {
      this._headers[name.toLowerCase()] = val;
    },
    status(code: number) {
      this._status = code;
      return this;
    },
    json(body: unknown) {
      this._json = body;
      return this;
    },
    end() {
      return this;
    },
  };
  return res;
}

describe('Optional Say Hi & Admin Control', () => {
  const origDb = process.env.DATABASE_URL;
  const origSecret = process.env.SESSION_SECRET;
  const origAdminSecret = process.env.ADMIN_SECRET;
  const origAdminEmail = process.env.ADMIN_EMAIL;
  const origFetch = global.fetch;

  beforeEach(() => {
    clearRateLimitStore();
    clearSiteSettingsCache();
    process.env.DATABASE_URL = 'postgres://mock:mock@localhost:5432/mock';
    process.env.SESSION_SECRET = 'test-session-secret-at-least-32-chars!!';
    process.env.ADMIN_SECRET = 'test-admin-secret-at-least-32-chars!!';
    process.env.ADMIN_EMAIL = 'admin@example.com';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    global.fetch = origFetch;
    if (origDb !== undefined) process.env.DATABASE_URL = origDb;
    else delete process.env.DATABASE_URL;
    if (origSecret !== undefined) process.env.SESSION_SECRET = origSecret;
    else delete process.env.SESSION_SECRET;
    if (origAdminSecret !== undefined) process.env.ADMIN_SECRET = origAdminSecret;
    else delete process.env.ADMIN_SECRET;
    if (origAdminEmail !== undefined) process.env.ADMIN_EMAIL = origAdminEmail;
    else delete process.env.ADMIN_EMAIL;
  });

  it('1-2: GET /api/say-hi reflects enabled/disabled state without exposing visitor names', async () => {
    let sayHiEnabled = true;
    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
      const q = strings.join(' ');
      if (q.includes('FROM site_settings')) {
        return [
          { key: 'say_hi_enabled', value: sayHiEnabled },
          { key: 'anonymous_tracking_enabled', value: true },
        ];
      }
      return [];
    });
    vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);

    const { default: sayHiHandler } = await import('../say-hi');

    const resOn = makeMockRes();
    await sayHiHandler({ method: 'GET', headers: {} } as any, resOn);
    expect(resOn._status).toBe(200);
    expect(resOn._json).toEqual({ enabled: true, anonymousTrackingEnabled: true });

    // Disable and clear cache
    sayHiEnabled = false;
    clearSiteSettingsCache();

    const resOff = makeMockRes();
    await sayHiHandler({ method: 'GET', headers: {} } as any, resOff);
    expect(resOff._status).toBe(200);
    expect(resOff._json.enabled).toBe(false);

    // POST /api/say-hi must be rejected when disabled
    const postDisabled = makeMockRes();
    await sayHiHandler(
      {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.10' },
        body: { visitorId: 'vis_12345678', name: 'Alex' },
      } as any,
      postDisabled
    );
    expect(postDisabled._status).toBe(403);
  });

  it('3-6: validates names, prevents duplicates, supports anonymous tracking & deletion', async () => {
    const profiles = new Map<string, { visitor_type: string; display_name: string | null; deleted_at: Date | null }>();
    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join(' ');
      if (q.includes('FROM revoked_sessions')) {
        return [];
      }
      if (q.includes('FROM visitor_accounts')) {
        return [{ id: 'google-acc-uuid', deleted_at: null, sessions_revoked_at: null }];
      }
      if (q.includes('FROM site_settings')) {
        return [
          { key: 'say_hi_enabled', value: true },
          { key: 'anonymous_tracking_enabled', value: true },
        ];
      }
      if (q.includes('SELECT visitor_id, visitor_type, display_name, deleted_at')) {
        const vid = String(values[0]);
        const row = profiles.get(vid);
        return row ? [{ visitor_id: vid, ...row }] : [];
      }
      if (q.includes('INSERT INTO visitor_profiles')) {
        const vid = String(values[0]);
        const vtype = String(values[1]);
        const name = String(values[2]);
        profiles.set(vid, { visitor_type: vtype, display_name: name, deleted_at: null });
        return [];
      }
      if (q.includes('UPDATE visitor_profiles') && q.includes('display_name = NULL')) {
        const vid = String(values[0]);
        const existing = profiles.get(vid);
        if (existing) {
          profiles.set(vid, { visitor_type: 'anonymous', display_name: null, deleted_at: new Date() });
        }
        return [];
      }
      return [];
    });
    vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);

    const { default: sayHiHandler } = await import('../say-hi');

    // Invalid names rejected
    const badNames = ['', '   ', '<>', 'https://evil.com', 'javascript:alert(1)', 'a'.repeat(51), 'bad\nname'];
    for (let idx = 0; idx < badNames.length; idx++) {
      const badRes = makeMockRes();
      await sayHiHandler(
        {
          method: 'POST',
          headers: {},
          socket: { remoteAddress: `198.51.100.${100 + idx}` },
          body: { visitorId: 'vis_valid_1234', name: badNames[idx] },
        } as any,
        badRes
      );
      expect(badRes._status).toBe(400);
    }

    // Invalid visitorId rejected
    const badVidRes = makeMockRes();
    await sayHiHandler(
      {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.12' },
        body: { visitorId: 'bad', name: 'Alex' },
      } as any,
      badVidRes
    );
    expect(badVidRes._status).toBe(400);

    // Valid name submission
    const okRes = makeMockRes();
    await sayHiHandler(
      {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.13' },
        body: { visitorId: 'vis_valid_1234', name: '  <b>Alex</b>  ' },
      } as any,
      okRes
    );
    expect(okRes._status).toBe(200);
    expect(okRes._json.ok).toBe(true);
    expect(profiles.get('vis_valid_1234')?.display_name).toBe('bAlex/b');

    // Duplicate submission prevented
    const dupRes = makeMockRes();
    await sayHiHandler(
      {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.13' },
        body: { visitorId: 'vis_valid_1234', name: 'bAlex/b' },
      } as any,
      dupRes
    );
    expect(dupRes._status).toBe(200);
    expect(dupRes._json.duplicate).toBe(true);

    // Visitor can delete their submitted name
    const delRes = makeMockRes();
    await sayHiHandler(
      {
        method: 'DELETE',
        headers: {},
        socket: { remoteAddress: '198.51.100.13' },
        body: { visitorId: 'vis_valid_1234' },
      } as any,
      delRes
    );
    expect(delRes._status).toBe(200);
    expect(profiles.get('vis_valid_1234')?.display_name).toBeNull();
  });

  it('7-8: enforces admin authorization, CSRF origin, and settings validation', async () => {
    const dbSettings = new Map<string, unknown>([
      ['say_hi_enabled', true],
      ['anonymous_tracking_enabled', true],
    ]);
    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join(' ');
      if (q.includes('SELECT email, deleted_at')) {
        return [{ email: 'other-user@example.com', deleted_at: null }];
      }
      if (q.includes('FROM site_settings')) {
        return Array.from(dbSettings.entries()).map(([key, value]) => ({ key, value }));
      }
      if (q.includes("INSERT INTO site_settings (key, value, updated_at)") && q.includes("'say_hi_enabled'")) {
        dbSettings.set('say_hi_enabled', JSON.parse(String(values[0])));
        return [];
      }
      if (q.includes("INSERT INTO site_settings (key, value, updated_at)") && q.includes("'anonymous_tracking_enabled'")) {
        dbSettings.set('anonymous_tracking_enabled', JSON.parse(String(values[0])));
        return [];
      }
      return [];
    });
    vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);

    const { default: settingsHandler } = await import('../admin/settings');

    // Unauthenticated -> 401
    const unauthRes = makeMockRes();
    await settingsHandler({ method: 'GET', headers: {} } as any, unauthRes);
    expect(unauthRes._status).toBe(401);

    // Non-admin Google session -> 403
    const nonAdminJwt = await createSession({
      sub: 'user-uuid-1',
      googleSub: 'google-sub-non-admin',
      sessionToken: 'sess-1',
    });
    const nonAdminRes = makeMockRes();
    await settingsHandler(
      {
        method: 'GET',
        headers: { cookie: `pf_session=${nonAdminJwt}` },
      } as any,
      nonAdminRes
    );
    expect(nonAdminRes._status).toBe(403);

    // Untrusted CSRF origin on POST -> 403
    const csrfRes = makeMockRes();
    await settingsHandler(
      {
        method: 'POST',
        headers: {
          origin: 'https://evil.example.com',
          authorization: `Bearer ${process.env.ADMIN_SECRET}`,
        },
        socket: { remoteAddress: '198.51.100.20' },
        body: { sayHiEnabled: false },
      } as any,
      csrfRes
    );
    expect(csrfRes._status).toBe(403);

    // Authorized admin updates settings
    const okPost = makeMockRes();
    await settingsHandler(
      {
        method: 'POST',
        headers: {
          origin: 'https://sridhar-vpr-portfolio.onrender.com',
          authorization: `Bearer ${process.env.ADMIN_SECRET}`,
        },
        socket: { remoteAddress: '198.51.100.20' },
        body: { sayHiEnabled: false, anonymousTrackingEnabled: false },
      } as any,
      okPost
    );
    expect(okPost._status).toBe(200);
    expect(okPost._json.settings.sayHiEnabled).toBe(false);
    expect(okPost._json.settings.anonymousTrackingEnabled).toBe(false);

    // Non-boolean rejected -> 400
    const badType = makeMockRes();
    await settingsHandler(
      {
        method: 'POST',
        headers: {
          origin: 'https://sridhar-vpr-portfolio.onrender.com',
          authorization: `Bearer ${process.env.ADMIN_SECRET}`,
        },
        socket: { remoteAddress: '198.51.100.20' },
        body: { sayHiEnabled: 'yes' },
      } as any,
      badType
    );
    expect(badType._status).toBe(400);
  });

  it('9-10: anonymous tracking OFF stops anonymous /api/track events while preserving Google-authenticated visits and admin filters', async () => {
    let anonTracking = false;
    const insertedEvents: Array<{ visitorId: unknown; accountId: unknown }> = [];

    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join(' ');
      if (q.includes('FROM revoked_sessions')) {
        return [];
      }
      if (q.includes('FROM visitor_accounts')) {
        return [{ id: 'google-acc-uuid', deleted_at: null, sessions_revoked_at: null }];
      }
      if (q.includes('FROM site_settings')) {
        return [
          { key: 'say_hi_enabled', value: true },
          { key: 'anonymous_tracking_enabled', value: anonTracking },
        ];
      }
      if (q.includes('INSERT INTO visit_events')) {
        insertedEvents.push({ visitorId: values[1], accountId: values[2] });
        return [];
      }
      if (q.includes('FROM visitor_profiles vp')) {
        return [
          {
            visitor_id: 'vis_anon_1',
            effective_name: null,
            visitor_type: 'anonymous',
            first_seen_at: '2026-12-10T10:00:00Z',
            last_seen_at: '2026-12-10T10:00:00Z',
            total_visits: 1,
            deleted_at: null,
          },
          {
            visitor_id: 'vis_sayhi_1',
            effective_name: 'Maya',
            visitor_type: 'say_hi',
            first_seen_at: '2026-12-10T10:00:00Z',
            last_seen_at: '2026-12-11T10:00:00Z',
            total_visits: 3,
            deleted_at: null,
          },
          {
            visitor_id: 'vis_google_1',
            effective_name: 'Google User',
            visitor_type: 'google',
            first_seen_at: '2026-12-10T10:00:00Z',
            last_seen_at: '2026-12-12T10:00:00Z',
            total_visits: 2,
            deleted_at: null,
          },
        ];
      }
      return [];
    });
    vi.spyOn(dbClient, 'getDb').mockReturnValue(mockSql as any);

    const { default: trackHandler } = await import('../track');

    // Anonymous visit skipped when anonymousTrackingEnabled is false
    const anonRes = makeMockRes();
    await trackHandler(
      {
        method: 'POST',
        headers: { 'user-agent': 'Mozilla/5.0' },
        socket: { remoteAddress: '198.51.100.30' },
        body: { sessionToken: 'sess_anon', visitorId: 'vis_anon_1', pagePath: '/' },
      } as any,
      anonRes
    );
    expect(anonRes._status).toBe(200);
    expect(anonRes._json.anonymousTrackingDisabled).toBe(true);
    expect(insertedEvents).toHaveLength(0);

    // Authenticated Google visit still tracked
    const googleJwt = await createSession({
      sub: 'google-acc-uuid',
      googleSub: 'g-sub-1',
      sessionToken: 'sess_google',
    });
    const googleRes = makeMockRes();
    await trackHandler(
      {
        method: 'POST',
        headers: { 'user-agent': 'Mozilla/5.0', cookie: `pf_session=${googleJwt}` },
        socket: { remoteAddress: '198.51.100.31' },
        body: { sessionToken: 'sess_google', visitorId: 'vis_google_1', pagePath: '/' },
      } as any,
      googleRes
    );
    expect(googleRes._status).toBe(200);
    expect(insertedEvents).toHaveLength(1);
    expect(insertedEvents[0]?.accountId).toBe('google-acc-uuid');

    // Admin visitor filtering
    const { default: visitorsHandler } = await import('../admin/visitors');
    for (const [filter, expectedCount] of [
      ['all', 3],
      ['anonymous', 1],
      ['say_hi', 1],
      ['google', 1],
      ['returning', 2],
    ] as const) {
      const vRes = makeMockRes();
      await visitorsHandler(
        {
          method: 'GET',
          headers: { authorization: `Bearer ${process.env.ADMIN_SECRET}` },
          socket: { remoteAddress: '198.51.100.32' },
          query: { filter },
        } as any,
        vRes
      );
      expect(vRes._status).toBe(200);
      expect(vRes._json.visitors).toHaveLength(expectedCount);
    }
  });

  it('12: migration 003_say_hi_and_settings.sql is backward-compatible and non-destructive', () => {
    const sqlPath = path.resolve(process.cwd(), 'api/db/migrations/003_say_hi_and_settings.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS site_settings');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS visitor_profiles');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS visitor_id');
    expect(sql.toUpperCase()).not.toContain('DROP TABLE');
  });
});
