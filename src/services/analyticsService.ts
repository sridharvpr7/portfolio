// src/services/analyticsService.ts
// Frontend analytics service — communicates with Vercel API routes.
// Degrades gracefully: if backend is unreachable, the portfolio still works.

export interface StatsPayload {
  enabled: boolean;
  liveVisitors: number;
  totalVisits: number;
  uniqueVisitors: number;
  todayVisits: number;
}

const DISABLED_STATS: StatsPayload = {
  enabled: false,
  liveVisitors: 0,
  totalVisits: 0,
  uniqueVisitors: 0,
  todayVisits: 0,
};

const SESSION_KEY = 'pf_sid';
const TRACKED_KEY = 'pf_tracked';
const TRACK_PROOF_KEY = 'pf_tproof';
const VISITOR_ID_KEY = 'pf_vid';

// Generate or retrieve an opaque random Visitor ID (no browser fingerprinting)
export function getVisitorId(): string {
  try {
    let vid = localStorage.getItem(VISITOR_ID_KEY);
    if (!vid || !/^[a-zA-Z0-9_-]{8,64}$/.test(vid)) {
      vid = crypto.randomUUID();
      localStorage.setItem(VISITOR_ID_KEY, vid);
    }
    return vid;
  } catch {
    return getSessionToken();
  }
}

// Generate or retrieve an opaque first-party session token
function getSessionToken(): string {
  try {
    let token = sessionStorage.getItem(SESSION_KEY);
    if (!token) {
      token = crypto.randomUUID();
      sessionStorage.setItem(SESSION_KEY, token);
    }
    return token;
  } catch {
    return crypto.randomUUID();
  }
}

// Track a single visit (called once per session)
export async function trackVisit(): Promise<void> {
  try {
    // Only track once per session tab
    if (sessionStorage.getItem(TRACKED_KEY)) return;
    sessionStorage.setItem(TRACKED_KEY, '1');
  } catch {
    // sessionStorage unavailable — proceed anyway
  }

  const sessionToken = getSessionToken();
  const visitorId = getVisitorId();
  const pagePath = window.location.pathname;
  const referrer =
    document.referrer && new URL(document.referrer).hostname !== window.location.hostname
      ? document.referrer
      : '';

  try {
    const res = await fetch('/api/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionToken, visitorId, pagePath, referrer }),
      credentials: 'include',
      // Don't wait more than 5s
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({})) as { trackingProof?: string };
      if (data.trackingProof) {
        try {
          sessionStorage.setItem(TRACK_PROOF_KEY, data.trackingProof);
        } catch {
          // ignore storage error
        }
      }
    }
  } catch {
    // Silently fail — analytics unavailable
  }
}

// Send a heartbeat (keep session alive in active_sessions)
export async function sendHeartbeat(): Promise<void> {
  const sessionToken = getSessionToken();
  let trackingProof = '';
  try {
    trackingProof = sessionStorage.getItem(TRACK_PROOF_KEY) || '';
  } catch {
    // ignore
  }
  try {
    await fetch('/api/heartbeat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(trackingProof ? { 'x-tracking-proof': trackingProof } : {}),
      },
      body: JSON.stringify({ sessionToken }),
      credentials: 'include',
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Silently fail
  }
}

// Fetch aggregate stats for the counter widget
export async function fetchStats(): Promise<StatsPayload> {
  try {
    const res = await fetch('/api/stats', {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return DISABLED_STATS;
    const data = await res.json() as StatsPayload;
    return data;
  } catch {
    return DISABLED_STATS;
  }
}

// Authenticate with Google ID token
export async function authenticateGoogle(credential: string): Promise<{
  ok: boolean;
  displayName?: string;
  visitNumber?: number;
  isNew?: boolean;
  error?: string;
}> {
  try {
    const res = await fetch('/api/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential }),
      credentials: 'include',
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json() as { ok?: boolean; displayName?: string; visitNumber?: number; isNew?: boolean; error?: string };
    if (data.ok) {
      return {
        ok: true,
        displayName: data.displayName,
        visitNumber: data.visitNumber,
        isNew: data.isNew,
      };
    }
    return { ok: false, error: data.error || 'Sign-in failed' };
  } catch {
    return { ok: false, error: 'Network error' };
  }
}

// Logout
export async function logout(): Promise<void> {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Ignore
  }
}

// Record explicit email greeting consent
export async function submitEmailConsent(consent: boolean): Promise<{ ok: boolean; sent?: boolean; reason?: string }> {
  try {
    const res = await fetch('/api/email/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ consent }),
      credentials: 'include',
      signal: AbortSignal.timeout(8000),
    });
    return await res.json() as { ok: boolean; sent?: boolean; reason?: string };
  } catch {
    return { ok: false };
  }
}

// Request deletion of account data (GDPR soft-delete)
export async function deleteAccount(): Promise<{ ok: boolean; message?: string }> {
  try {
    const res = await fetch('/api/admin/delete', {
      method: 'POST',
      credentials: 'include',
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json() as { ok?: boolean; message?: string };
    return { ok: Boolean(data.ok), message: data.message };
  } catch {
    return { ok: false, message: 'Network error' };
  }
}

export async function fetchSayHiStatus(): Promise<{ enabled: boolean; anonymousTrackingEnabled: boolean }> {
  try {
    const res = await fetch('/api/say-hi', { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { enabled: false, anonymousTrackingEnabled: true };
    const data = await res.json() as { enabled?: boolean; anonymousTrackingEnabled?: boolean };
    return {
      enabled: Boolean(data.enabled),
      anonymousTrackingEnabled: data.anonymousTrackingEnabled !== false,
    };
  } catch {
    return { enabled: false, anonymousTrackingEnabled: true };
  }
}

export async function submitSayHiName(name: string): Promise<{
  ok: boolean;
  duplicate?: boolean;
  message?: string;
  error?: string;
}> {
  try {
    const visitorId = getVisitorId();
    const res = await fetch('/api/say-hi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId, name }),
      credentials: 'include',
      signal: AbortSignal.timeout(6000),
    });
    const data = await res.json().catch(() => ({})) as {
      ok?: boolean;
      duplicate?: boolean;
      message?: string;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'Could not submit name' };
    }
    return { ok: true, duplicate: data.duplicate, message: data.message };
  } catch {
    return { ok: false, error: 'Network error' };
  }
}

export async function deleteSayHiName(): Promise<{ ok: boolean }> {
  try {
    const visitorId = getVisitorId();
    const res = await fetch('/api/say-hi', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId }),
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json().catch(() => ({})) as { ok?: boolean };
    return { ok: Boolean(res.ok && data.ok) };
  } catch {
    return { ok: false };
  }
}
