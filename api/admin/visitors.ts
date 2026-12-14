// api/admin/visitors.ts
// GET /api/admin/visitors?filter=all|anonymous|say_hi|google|returning
// Admin-only endpoint returning visitor profiles and recent visit history.

import type { ApiRequest, ApiResponse } from '../lib/response.js';
import { requireAdmin } from '../lib/adminAuth.js';
import { getDb } from '../db/client.js';
import { ensureSayHiSchema } from '../lib/settings.js';
import { rateLimit, maybePruneStore, getClientIp } from '../lib/ratelimit.js';

export type VisitorFilter = 'all' | 'anonymous' | 'say_hi' | 'google' | 'returning';

const VALID_FILTERS = new Set<VisitorFilter>([
  'all',
  'anonymous',
  'say_hi',
  'google',
  'returning',
]);

export interface AdminVisitorRecord {
  visitorId: string;
  visitorName: string | null;
  visitorType: 'Anonymous' | 'Say Hi' | 'Google Login';
  firstVisit: string;
  lastVisit: string;
  totalVisits: number;
  visitHistory: Array<{
    pagePath: string;
    visitedAt: string;
    deviceClass: string | null;
  }>;
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  maybePruneStore();

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const ip = getClientIp(req);
  const rl = rateLimit(`admin:visitors:${ip}`, 30, 60_000);
  if (!rl.allowed) {
    return res.status(429).json({ error: 'Too many requests' });
  }

  const rawFilter = typeof req.query?.filter === 'string' ? req.query.filter : 'all';
  const filter: VisitorFilter = VALID_FILTERS.has(rawFilter as VisitorFilter)
    ? (rawFilter as VisitorFilter)
    : 'all';

  if (!process.env.DATABASE_URL) {
    return res.status(200).json({ ok: true, filter, visitors: [] });
  }

  try {
    await ensureSayHiSchema();
    const sql = getDb();

    const rows = (await sql`
      SELECT
        vp.visitor_id,
        COALESCE(vp.display_name, va.display_name) AS effective_name,
        vp.visitor_type,
        vp.first_seen_at,
        vp.last_seen_at,
        vp.total_visits,
        vp.deleted_at
      FROM visitor_profiles vp
      LEFT JOIN visitor_accounts va ON vp.visitor_account_id = va.id
      WHERE vp.deleted_at IS NULL
      ORDER BY vp.last_seen_at DESC
      LIMIT 100
    `) as Array<{
      visitor_id: string;
      effective_name: string | null;
      visitor_type: 'anonymous' | 'say_hi' | 'google';
      first_seen_at: Date | string;
      last_seen_at: Date | string;
      total_visits: number;
      deleted_at: Date | null;
    }>;

    const historyRows = (await sql`
      SELECT visitor_id, page_path, visited_at, user_agent_class
      FROM visit_events
      WHERE visitor_id IS NOT NULL AND is_bot = FALSE
      ORDER BY visited_at DESC
      LIMIT 500
    `) as Array<{
      visitor_id: string;
      page_path: string;
      visited_at: Date | string;
      user_agent_class: string | null;
    }>;

    const historyMap = new Map<string, Array<{ pagePath: string; visitedAt: string; deviceClass: string | null }>>();
    for (const ev of historyRows) {
      const list = historyMap.get(ev.visitor_id) || [];
      if (list.length < 15) {
        list.push({
          pagePath: ev.page_path,
          visitedAt: new Date(ev.visited_at).toISOString(),
          deviceClass: ev.user_agent_class,
        });
        historyMap.set(ev.visitor_id, list);
      }
    }

    const mapped: AdminVisitorRecord[] = rows.map((r) => ({
      visitorId: r.visitor_id,
      visitorName: r.effective_name,
      visitorType:
        r.visitor_type === 'google'
          ? 'Google Login'
          : r.visitor_type === 'say_hi'
            ? 'Say Hi'
            : 'Anonymous',
      firstVisit: new Date(r.first_seen_at).toISOString(),
      lastVisit: new Date(r.last_seen_at).toISOString(),
      totalVisits: Number(r.total_visits) || 1,
      visitHistory: historyMap.get(r.visitor_id) || [],
    }));

    const filtered = mapped.filter((v) => {
      if (filter === 'anonymous') return v.visitorType === 'Anonymous';
      if (filter === 'say_hi') return v.visitorType === 'Say Hi';
      if (filter === 'google') return v.visitorType === 'Google Login';
      if (filter === 'returning') return v.totalVisits > 1;
      return true;
    });

    return res.status(200).json({ ok: true, filter, visitors: filtered });
  } catch (err) {
    console.error('[admin/visitors] Query failed:', err instanceof Error ? err.message : err);
    return res.status(500).json({ error: 'Failed to load visitors' });
  }
}
