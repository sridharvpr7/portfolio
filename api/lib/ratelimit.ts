// api/lib/ratelimit.ts
// In-memory, instance-local fixed-window rate limiter with strict trusted-proxy IP extraction.
// Note: State is not shared across multiple server instances and resets on process restart.

import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

interface RateLimitRecord {
  count: number;
  windowStart: number;
  windowMs: number;
}

export const MAX_STORE_SIZE = 10_000;
const store = new Map<string, RateLimitRecord>();

/**
 * Normalizes a candidate IP string:
 * - Trims whitespace and lowercases IPv6 hex digits.
 * - Unwraps IPv4-mapped IPv6 addresses (`::ffff:1.2.3.4` -> `1.2.3.4`).
 * - Returns `null` if the value is not a valid IPv4 or IPv6 address.
 */
export function parseValidIp(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || isIP(trimmed) === 0) {
    return null;
  }

  if (trimmed.startsWith('::ffff:')) {
    const v4Candidate = trimmed.slice(7);
    if (isIP(v4Candidate) === 4) {
      return v4Candidate;
    }
  }

  return trimmed;
}

function isPrivateOrLoopbackIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const parts = ip.split('.').map(Number);
    const a = parts[0]!;
    const b = parts[1]!;
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 10) return true; // 10.0.0.0/8 RFC1918
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Render internal mesh
    return false;
  }

  if (ip === '::1') return true;
  // IPv6 unique local addresses (fc00::/7) and link-local (fe80::/10)
  if (/^(fc|fd|fe[89ab])/i.test(ip)) {
    return true;
  }
  return false;
}

function getExplicitTrustedProxyIps(): Set<string> {
  const raw = process.env.TRUSTED_PROXY_IPS;
  if (!raw) return new Set();
  const set = new Set<string>();
  for (const item of raw.split(',')) {
    const parsed = parseValidIp(item);
    if (parsed) set.add(parsed);
  }
  return set;
}

function isTrustedProxyPeer(remoteIp: string): boolean {
  const explicit = getExplicitTrustedProxyIps();
  if (explicit.has(remoteIp)) {
    return true;
  }

  // Only trust private/loopback peers when explicitly running behind Render or TRUST_PROXY=true
  const proxyEnabled =
    process.env.RENDER === 'true' || process.env.TRUST_PROXY === 'true';

  return proxyEnabled && isPrivateOrLoopbackIp(remoteIp);
}

/**
 * Extracts and validates the client IP safely under Render's reverse-proxy model.
 *
 * - Never trusts `X-Forwarded-For` unless proxy trust is explicitly enabled
 *   (`RENDER=true`, `TRUST_PROXY=true`, or `TRUSTED_PROXY_IPS`) AND the direct
 *   TCP socket peer is a verified trusted proxy.
 * - Parses and validates every `X-Forwarded-For` entry via `net.isIP`; any
 *   malformed entry invalidates the forwarded chain and falls back to `remoteIp`.
 * - Walks right-to-left (Render appends the true peer IP at the end of the
 *   header), skipping any additional trusted proxy hops.
 */
export function getClientIp(
  req: Pick<IncomingMessage, 'headers'> & { socket?: { remoteAddress?: string } }
): string {
  const rawRemote = req.socket?.remoteAddress || '';
  const remoteIp = rawRemote ? parseValidIp(rawRemote) : null;

  if (!remoteIp || !isTrustedProxyPeer(remoteIp)) {
    return remoteIp || 'unknown';
  }

  const xff = req.headers['x-forwarded-for'];
  const headerVal = Array.isArray(xff) ? xff.join(',') : xff;
  if (typeof headerVal !== 'string' || !headerVal.trim()) {
    return remoteIp;
  }

  const rawParts = headerVal.split(',').map((p) => p.trim());
  const parsedChain: string[] = [];

  for (const part of rawParts) {
    const valid = parseValidIp(part);
    if (!valid) {
      // Reject the entire forwarded chain if any entry is malformed or empty
      return remoteIp;
    }
    parsedChain.push(valid);
  }

  // Walk right-to-left and return the first non-proxy client IP
  for (let i = parsedChain.length - 1; i >= 0; i--) {
    const candidate = parsedChain[i]!;
    if (!isTrustedProxyPeer(candidate)) {
      return candidate;
    }
  }

  // All entries were valid private/loopback IPs (e.g. local proxy test) — return rightmost
  return parsedChain[parsedChain.length - 1] || remoteIp;
}

export function rateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; remaining: number } {
  if (
    !key ||
    !Number.isFinite(maxRequests) ||
    maxRequests <= 0 ||
    !Number.isFinite(windowMs) ||
    windowMs <= 0
  ) {
    return { allowed: false, remaining: 0 };
  }

  const now = Date.now();
  const existing = store.get(key);

  if (!existing || now - existing.windowStart > existing.windowMs) {
    if (!existing && store.size >= MAX_STORE_SIZE) {
      for (const [k, v] of store.entries()) {
        if (now - v.windowStart > v.windowMs) {
          store.delete(k);
        }
      }
      // Fail closed if store remains at capacity with active entries (never evict active records)
      if (store.size >= MAX_STORE_SIZE) {
        return { allowed: false, remaining: 0 };
      }
    }
    store.set(key, { count: 1, windowStart: now, windowMs });
    return { allowed: true, remaining: Math.max(0, maxRequests - 1) };
  }

  if (existing.count >= maxRequests) {
    return { allowed: false, remaining: 0 };
  }

  existing.count++;
  return { allowed: true, remaining: Math.max(0, maxRequests - existing.count) };
}

// Cleanup expired entries periodically (called lazily)
let lastClean = Date.now();
export function maybePruneStore(): void {
  const now = Date.now();
  if (now - lastClean < 60_000) return;
  lastClean = now;
  for (const [k, v] of store.entries()) {
    if (now - v.windowStart > v.windowMs) store.delete(k);
  }
}

export function getRateLimitStoreSize(): number {
  return store.size;
}

export function clearRateLimitStore(): void {
  store.clear();
  lastClean = Date.now();
}
