// api/lib/session.ts
// HTTP-only cookie-based JWT sessions using jose, with server-side revocation
// and HMAC tracking-token helpers for anonymous heartbeat ownership verification.

import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { v4 as uuidv4 } from 'uuid';
import type { IncomingMessage, ServerResponse } from 'http';
import { getDb } from '../db/client.js';

const COOKIE_NAME = 'pf_session';
const TRACK_COOKIE_NAME = 'pf_track';
const MAX_TOKEN_LENGTH = 4096;

function getCookieOpts(maxAgeSeconds = 2592000): string {
  const appBase = process.env.APP_BASE_URL || '';
  const isLocalHttp = appBase.startsWith('http://') && process.env.RENDER !== 'true';
  const securePart = isLocalHttp ? '' : ' Secure;';
  return `HttpOnly;${securePart} SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`;
}

export interface SessionPayload {
  sub: string;          // internal visitor_account.id (UUID)
  googleSub: string;    // verified Google sub claim
  sessionToken: string; // random opaque session id for heartbeats
  jti?: string;         // unique JWT ID for server-side revocation
  iat?: number;
  exp?: number;
}

function getSecretString(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32 || new Set(secret).size < 6) {
    throw new Error('SESSION_SECRET is missing or does not meet 32-byte entropy requirement');
  }
  return secret;
}

function getSecret(): Uint8Array {
  return new TextEncoder().encode(getSecretString());
}

export async function createSession(payload: Omit<SessionPayload, 'iat' | 'exp'>): Promise<string> {
  const jti = payload.jti || uuidv4();
  return new SignJWT({
    sub: payload.sub,
    googleSub: payload.googleSub,
    sessionToken: payload.sessionToken,
    jti,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime('30d')
    .sign(getSecret());
}

export async function verifySession(token: string): Promise<SessionPayload | null> {
  if (!token || typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) {
    return null;
  }

  try {
    const { payload } = await jwtVerify(token, getSecret(), {
      algorithms: ['HS256'],
    });

    if (
      typeof payload.sub !== 'string' ||
      payload.sub.length === 0 ||
      payload.sub.length > 128 ||
      typeof payload.googleSub !== 'string' ||
      payload.googleSub.length === 0 ||
      payload.googleSub.length > 255 ||
      typeof payload.sessionToken !== 'string' ||
      payload.sessionToken.length < 8 ||
      payload.sessionToken.length > 128 ||
      typeof payload.jti !== 'string' ||
      payload.jti.length < 8 ||
      payload.jti.length > 128 ||
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      typeof payload.iat !== 'number' ||
      !Number.isFinite(payload.iat)
    ) {
      return null;
    }

    return {
      sub: payload.sub,
      googleSub: payload.googleSub,
      sessionToken: payload.sessionToken,
      jti: payload.jti,
      iat: payload.iat,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

function appendSetCookie(res: ServerResponse, cookieValue: string): void {
  const existing = typeof (res as { getHeader?: (name: string) => unknown }).getHeader === 'function'
    ? (res as { getHeader: (name: string) => unknown }).getHeader('Set-Cookie')
    : undefined;
  if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing.map(String), cookieValue]);
  } else if (typeof existing === 'string' && existing.length > 0) {
    res.setHeader('Set-Cookie', [existing, cookieValue]);
  } else {
    res.setHeader('Set-Cookie', cookieValue);
  }
}

export function setSessionCookie(res: ServerResponse, token: string): void {
  appendSetCookie(res, `${COOKIE_NAME}=${token}; ${getCookieOpts()}`);
}

export function clearSessionCookie(res: ServerResponse): void {
  appendSetCookie(
    res,
    `${COOKIE_NAME}=; ${getCookieOpts(0)}`
  );
}

function extractSingleCookie(cookieHeader: string, cookieName: string): string | null {
  if (!cookieHeader || typeof cookieHeader !== 'string') return null;
  const values: string[] = [];
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name === cookieName) {
      values.push(part.slice(eqIdx + 1).trim());
    }
  }
  // Reject ambiguous duplicate cookies
  if (values.length !== 1 || !values[0]) {
    return null;
  }
  return values[0];
}

export function getSessionFromRequest(req: IncomingMessage): string | null {
  const cookieHeader = req.headers.cookie || '';
  return extractSingleCookie(cookieHeader, COOKIE_NAME);
}

export async function ensureRevocationSchema(): Promise<void> {
  const sql = getDb();
  await sql`
    CREATE TABLE IF NOT EXISTS revoked_sessions (
      jti                TEXT PRIMARY KEY,
      visitor_account_id UUID REFERENCES visitor_accounts(id) ON DELETE CASCADE,
      expires_at         TIMESTAMPTZ NOT NULL,
      revoked_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE visitor_accounts ADD COLUMN IF NOT EXISTS sessions_revoked_at TIMESTAMPTZ`;
}

export async function getAuthenticatedVisitor(req: IncomingMessage): Promise<SessionPayload | null> {
  const token = getSessionFromRequest(req);
  if (!token) return null;

  const session = await verifySession(token);
  if (!session || !session.jti) return null;

  if (!process.env.DATABASE_URL) {
    return session;
  }

  try {
    const sql = getDb();

    // Check explicit jti revocation
    const revoked = (await sql`
      SELECT jti FROM revoked_sessions WHERE jti = ${session.jti} LIMIT 1
    `) as Array<{ jti: string }>;
    if (revoked.length > 0) {
      return null;
    }

    // Check account existence, soft-delete, and account-wide session revocation
    const accounts = (await sql`
      SELECT id, deleted_at, sessions_revoked_at
      FROM visitor_accounts
      WHERE id = ${session.sub}
      LIMIT 1
    `) as Array<{
      id: string;
      deleted_at: Date | string | null;
      sessions_revoked_at?: Date | string | null;
    }>;

    const acc = accounts[0];
    if (!acc || acc.deleted_at) {
      return null;
    }

    if (acc.sessions_revoked_at && typeof session.iat === 'number') {
      const revokedMs = new Date(acc.sessions_revoked_at).getTime();
      // Add 1s tolerance only? No, strict comparison: tokens issued strictly before or at revocation (iat in seconds)
      if (Number.isFinite(revokedMs) && session.iat * 1000 < revokedMs) {
        return null;
      }
    }

    return session;
  } catch (err) {
    // Fail closed if DB verification fails
    console.warn('[session] DB session validation failed:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

export function createTrackingProof(sessionToken: string): string | null {
  try {
    const secret = getSecretString();
    return crypto
      .createHmac('sha256', secret)
      .update(`track:${sessionToken}`)
      .digest('hex');
  } catch {
    return null;
  }
}

export function verifyTrackingProof(sessionToken: string, proof: string): boolean {
  if (!sessionToken || !proof || typeof proof !== 'string') return false;
  const expected = createTrackingProof(sessionToken);
  if (!expected) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(proof.trim(), 'utf8');
  return (
    receivedBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(receivedBuf, expectedBuf)
  );
}

export function setTrackingCookie(res: ServerResponse, sessionToken: string): string | null {
  const proof = createTrackingProof(sessionToken);
  if (!proof) return null;
  appendSetCookie(res, `${TRACK_COOKIE_NAME}=${sessionToken}.${proof}; ${getCookieOpts()}`);
  return proof;
}

export function verifyTrackingRequest(
  req: IncomingMessage & { body?: unknown },
  sessionToken: string
): boolean {
  const cookieVal = extractSingleCookie(req.headers.cookie || '', TRACK_COOKIE_NAME);
  if (cookieVal) {
    const dotIdx = cookieVal.indexOf('.');
    if (dotIdx > 0) {
      const cookieSid = cookieVal.slice(0, dotIdx);
      const cookieProof = cookieVal.slice(dotIdx + 1);
      if (cookieSid === sessionToken && verifyTrackingProof(sessionToken, cookieProof)) {
        return true;
      }
    }
  }

  const headerProof = req.headers['x-tracking-proof'];
  if (typeof headerProof === 'string' && verifyTrackingProof(sessionToken, headerProof)) {
    return true;
  }

  const bodyProof =
    req.body && typeof req.body === 'object' && 'trackingProof' in req.body
      ? (req.body as { trackingProof?: unknown }).trackingProof
      : undefined;
  if (typeof bodyProof === 'string' && verifyTrackingProof(sessionToken, bodyProof)) {
    return true;
  }

  return false;
}
