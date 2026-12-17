import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as dbClient from '../db/client';
import { clearSiteSettingsCache } from '../lib/settings';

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

describe('Say Hi Visitor Feature', () => {
  const origDb = process.env.DATABASE_URL;

  beforeEach(() => {
    clearSiteSettingsCache();
    process.env.DATABASE_URL = 'postgres://mock:mock@localhost:5432/mock';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (origDb !== undefined) process.env.DATABASE_URL = origDb;
    else delete process.env.DATABASE_URL;
  });

  it('GET /api/say-hi reflects enabled/disabled state without exposing visitor names', async () => {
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

    sayHiEnabled = false;
    clearSiteSettingsCache();

    const resOff = makeMockRes();
    await sayHiHandler({ method: 'GET', headers: {} } as any, resOff);
    expect(resOff._status).toBe(200);
    expect(resOff._json.enabled).toBe(false);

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

  it('validates names, prevents duplicates, and supports visitor self-deletion', async () => {
    const profiles = new Map<string, { visitor_type: string; display_name: string | null; deleted_at: Date | null }>();
    const mockSql = vi.fn().mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join(' ');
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

  it('migration 003_say_hi_and_settings.sql is backward-compatible and non-destructive', () => {
    const sqlPath = path.resolve(process.cwd(), 'api/db/migrations/003_say_hi_and_settings.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS site_settings');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS visitor_profiles');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS visitor_id');
    expect(sql.toUpperCase()).not.toContain('DROP TABLE');
  });
});
