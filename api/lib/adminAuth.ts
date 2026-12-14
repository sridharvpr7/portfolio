// api/lib/adminAuth.ts
// Backend-enforced admin authorization and CSRF origin verification.

import crypto from 'node:crypto';
import type { ApiRequest, ApiResponse } from './response.js';
import { getAuthenticatedVisitor } from './session.js';
import { getDb } from '../db/client.js';

export interface AdminIdentity {
  method: 'session' | 'token';
  email?: string;
}

const ALLOWED_ORIGINS = new Set(
  [
    'https://sridhar-vpr-portfolio.onrender.com',
    'http://localhost:5173',
    'http://localhost:3000',
    process.env.APP_BASE_URL,
  ].filter(Boolean)
);

export function verifyCsrfOrigin(req: ApiRequest): boolean {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    return ALLOWED_ORIGINS.has(origin);
  }
  // Allow same-origin requests without Origin header only when explicit X-Requested-With is set or in unit tests
  const xrw = req.headers['x-requested-with'];
  return xrw === 'XMLHttpRequest' || req.method === 'GET';
}

function getConfiguredAdminEmail(): string {
  return (process.env.ADMIN_EMAIL || 'sridharvpr7@gmail.com').trim().toLowerCase();
}

export async function authenticateAdmin(req: ApiRequest): Promise<AdminIdentity | null> {
  // 1. Optional Bearer ADMIN_SECRET (timing-safe comparison)
  const adminSecret = process.env.ADMIN_SECRET;
  const authHeader = req.headers.authorization;
  if (adminSecret && adminSecret.length >= 16 && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const expectedBuf = Buffer.from(adminSecret, 'utf8');
    const receivedBuf = Buffer.from(token, 'utf8');
    if (
      receivedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(receivedBuf, expectedBuf)
    ) {
      return { method: 'token', email: getConfiguredAdminEmail() };
    }
    return null;
  }

  // 2. Authenticated Google session (HTTP-only JWT cookie) verified against visitor_accounts
  const session = await getAuthenticatedVisitor(req);
  if (!session) {
    return null;
  }

  const configuredSub = process.env.ADMIN_GOOGLE_SUB?.trim();
  if (configuredSub && session.googleSub === configuredSub) {
    return { method: 'session', email: getConfiguredAdminEmail() };
  }

  if (!process.env.DATABASE_URL) {
    return null;
  }

  try {
    const sql = getDb();
    const rows = (await sql`
      SELECT email, deleted_at
      FROM visitor_accounts
      WHERE id = ${session.sub}
      LIMIT 1
    `) as Array<{ email: string | null; deleted_at: Date | null }>;

    const account = rows[0];
    if (!account || account.deleted_at) {
      return null;
    }

    const email = (account.email || '').trim().toLowerCase();
    if (email && email === getConfiguredAdminEmail()) {
      return { method: 'session', email };
    }
    return null;
  } catch {
    return null;
  }
}

export async function requireAdmin(req: ApiRequest, res: ApiResponse): Promise<AdminIdentity | null> {
  if (req.method !== 'GET' && !verifyCsrfOrigin(req)) {
    res.status(403).json({ error: 'Invalid request origin' });
    return null;
  }

  const identity = await authenticateAdmin(req);
  if (!identity) {
    const hasSessionOrAuth = Boolean(req.headers.cookie?.includes('pf_session=') || req.headers.authorization);
    res.status(hasSessionOrAuth ? 403 : 401).json({
      error: hasSessionOrAuth ? 'Forbidden: Admin access required' : 'Authentication required',
    });
    return null;
  }

  return identity;
}
