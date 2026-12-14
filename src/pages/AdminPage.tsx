import React, { useState, useEffect, useCallback } from 'react';
import { ArrowLeft, Shield, Users, Settings, RefreshCw, Lock, ChevronDown, ChevronUp } from 'lucide-react';
import './AdminPage.css';

type VisitorFilter = 'all' | 'anonymous' | 'say_hi' | 'google' | 'returning';

interface AdminSettings {
  sayHiEnabled: boolean;
  anonymousTrackingEnabled: boolean;
  googleSignInEnabled: boolean;
}

interface AdminVisitorRecord {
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

interface AdminPageProps {
  onBack: () => void;
}

const ADMIN_TOKEN_SESSION_KEY = 'pf_admin_token';

const FILTER_OPTIONS: Array<{ id: VisitorFilter; label: string }> = [
  { id: 'all', label: 'All Visitors' },
  { id: 'anonymous', label: 'Anonymous Visitors' },
  { id: 'say_hi', label: 'Say Hi Visitors' },
  { id: 'google', label: 'Google Login Visitors' },
  { id: 'returning', label: 'Returning Visitors' },
];

export const AdminPage: React.FC<AdminPageProps> = ({ onBack }) => {
  const [tokenInput, setTokenInput] = useState('');
  const [adminToken, setAdminToken] = useState(() => {
    try {
      return sessionStorage.getItem(ADMIN_TOKEN_SESSION_KEY) || '';
    } catch {
      return '';
    }
  });
  const [authStatus, setAuthStatus] = useState<'loading' | 'authorized' | 'unauthorized'>('loading');
  const [authError, setAuthError] = useState('');
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [savingSetting, setSavingSetting] = useState(false);
  const [filter, setFilter] = useState<VisitorFilter>('all');
  const [visitors, setVisitors] = useState<AdminVisitorRecord[]>([]);
  const [loadingVisitors, setLoadingVisitors] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');

  const buildHeaders = useCallback(
    (isJson = false): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (isJson) headers['Content-Type'] = 'application/json';
      if (adminToken) headers['Authorization'] = `Bearer ${adminToken}`;
      return headers;
    },
    [adminToken]
  );

  const loadSettings = useCallback(async () => {
    setAuthStatus('loading');
    setAuthError('');
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'GET',
        headers: buildHeaders(false),
        credentials: 'include',
        signal: AbortSignal.timeout(6000),
      });
      if (res.status === 401 || res.status === 403) {
        setAuthStatus('unauthorized');
        return;
      }
      const data = (await res.json()) as { ok?: boolean; settings?: AdminSettings; error?: string };
      if (!res.ok || !data.ok || !data.settings) {
        setAuthStatus('unauthorized');
        setAuthError(data.error || 'Could not verify admin session.');
        return;
      }
      setSettings(data.settings);
      setAuthStatus('authorized');
    } catch {
      setAuthStatus('unauthorized');
      setAuthError('Network error while checking admin authorization.');
    }
  }, [buildHeaders]);

  const loadVisitors = useCallback(
    async (activeFilter: VisitorFilter) => {
      setLoadingVisitors(true);
      try {
        const res = await fetch(`/api/admin/visitors?filter=${encodeURIComponent(activeFilter)}`, {
          method: 'GET',
          headers: buildHeaders(false),
          credentials: 'include',
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; visitors?: AdminVisitorRecord[] };
        if (data.ok && Array.isArray(data.visitors)) {
          setVisitors(data.visitors);
        }
      } finally {
        setLoadingVisitors(false);
      }
    },
    [buildHeaders]
  );

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    if (authStatus === 'authorized') {
      loadVisitors(filter);
    }
  }, [authStatus, filter, loadVisitors]);

  const handleToggleSetting = async (key: 'sayHiEnabled' | 'anonymousTrackingEnabled') => {
    if (!settings || savingSetting) return;
    setSavingSetting(true);
    setStatusMessage('');
    const nextValue = !settings[key];
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'POST',
        headers: buildHeaders(true),
        credentials: 'include',
        body: JSON.stringify({ [key]: nextValue }),
        signal: AbortSignal.timeout(6000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        settings?: AdminSettings;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.settings) {
        setStatusMessage(data.error || 'Failed to save setting.');
        return;
      }
      setSettings(data.settings);
      setStatusMessage('Settings saved and applied immediately.');
    } catch {
      setStatusMessage('Network error while saving setting.');
    } finally {
      setSavingSetting(false);
    }
  };

  const handleTokenLogin = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = tokenInput.trim();
    if (!trimmed) return;
    try {
      sessionStorage.setItem(ADMIN_TOKEN_SESSION_KEY, trimmed);
    } catch {
      // ignore
    }
    setAdminToken(trimmed);
    setTokenInput('');
  };

  const formatDate = (iso: string) => {
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return iso;
    }
  };

  return (
    <div className="admin-page">
      <div className="admin-container">
        <header className="admin-header">
          <button type="button" className="admin-back-btn" onClick={onBack}>
            <ArrowLeft size={16} />
            Back to Portfolio
          </button>
          <div className="admin-title-wrap">
            <Shield size={20} className="admin-icon" />
            <h1>Portfolio Admin Dashboard</h1>
          </div>
        </header>

        {authStatus === 'loading' && (
          <div className="admin-card">
            <p className="admin-muted">Verifying administrator session...</p>
          </div>
        )}

        {authStatus === 'unauthorized' && (
          <div className="admin-card admin-auth-card">
            <div className="admin-card-head">
              <Lock size={18} />
              <h2>Administrator Authentication Required</h2>
            </div>
            <p className="admin-muted">
              Sign in with your authorized Google account in the portfolio footer, or enter your Admin Secret token below.
            </p>
            {authError && <p className="admin-error">{authError}</p>}
            <form onSubmit={handleTokenLogin} className="admin-auth-form">
              <input
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Admin Secret Token"
                className="admin-input"
                aria-label="Admin Secret Token"
              />
              <button type="submit" className="admin-btn-primary">
                Unlock Dashboard
              </button>
            </form>
          </div>
        )}

        {authStatus === 'authorized' && settings && (
          <>
            <section className="admin-card" aria-labelledby="admin-settings-heading">
              <div className="admin-card-head">
                <Settings size={18} />
                <h2 id="admin-settings-heading">Say Hi &amp; Privacy Controls</h2>
              </div>

              {statusMessage && (
                <p className="admin-status-msg" role="status">
                  {statusMessage}
                </p>
              )}

              <div className="admin-settings-grid">
                <div className="admin-setting-row">
                  <div>
                    <div className="admin-setting-title">Enable / Disable Say Hi</div>
                    <div className="admin-setting-desc">
                      Shows the floating Say Hi button and accepts voluntary name introductions.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.sayHiEnabled}
                    className={`admin-toggle ${settings.sayHiEnabled ? 'on' : 'off'}`}
                    onClick={() => handleToggleSetting('sayHiEnabled')}
                    disabled={savingSetting}
                  >
                    {settings.sayHiEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>

                <div className="admin-setting-row">
                  <div>
                    <div className="admin-setting-title">Anonymous Tracking</div>
                    <div className="admin-setting-desc">
                      When OFF, new anonymous visit events are stopped without deleting existing visitor records.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.anonymousTrackingEnabled}
                    className={`admin-toggle ${settings.anonymousTrackingEnabled ? 'on' : 'off'}`}
                    onClick={() => handleToggleSetting('anonymousTrackingEnabled')}
                    disabled={savingSetting}
                  >
                    {settings.anonymousTrackingEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>

                <div className="admin-setting-row">
                  <div>
                    <div className="admin-setting-title">Google Login</div>
                    <div className="admin-setting-desc">
                      Optional Google Sign-In remains preserved for visitors and never mandatory.
                    </div>
                  </div>
                  <span className={`admin-badge ${settings.googleSignInEnabled ? 'on' : 'off'}`}>
                    {settings.googleSignInEnabled ? 'Configured (Optional)' : 'Disabled'}
                  </span>
                </div>
              </div>
            </section>

            <section className="admin-card" aria-labelledby="admin-visitors-heading">
              <div className="admin-visitors-top">
                <div className="admin-card-head">
                  <Users size={18} />
                  <h2 id="admin-visitors-heading">Visitor Management</h2>
                </div>
                <button
                  type="button"
                  className="admin-refresh-btn"
                  onClick={() => loadVisitors(filter)}
                  disabled={loadingVisitors}
                >
                  <RefreshCw size={14} />
                  Refresh
                </button>
              </div>

              <div className="admin-filters" role="tablist" aria-label="Visitor filters">
                {FILTER_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === opt.id}
                    className={`admin-filter-btn ${filter === opt.id ? 'active' : ''}`}
                    onClick={() => setFilter(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {loadingVisitors ? (
                <p className="admin-muted">Loading visitors...</p>
              ) : visitors.length === 0 ? (
                <p className="admin-muted">No visitor records match this filter.</p>
              ) : (
                <div className="admin-visitor-list">
                  {visitors.map((v) => {
                    const isExpanded = expandedId === v.visitorId;
                    return (
                      <div key={v.visitorId} className="admin-visitor-item">
                        <div className="admin-visitor-summary">
                          <div className="admin-visitor-main">
                            <span className="admin-visitor-name">
                              {v.visitorName || 'Anonymous Visitor'}
                            </span>
                            <span className={`admin-type-badge type-${v.visitorType.toLowerCase().replace(/\s+/g, '-')}`}>
                              {v.visitorType}
                            </span>
                            <code className="admin-vid">{v.visitorId}</code>
                          </div>
                          <div className="admin-visitor-meta">
                            <span>Visits: <strong>{v.totalVisits}</strong></span>
                            <span>First: {formatDate(v.firstVisit)}</span>
                            <span>Last: {formatDate(v.lastVisit)}</span>
                            <button
                              type="button"
                              className="admin-history-toggle"
                              onClick={() => setExpandedId(isExpanded ? null : v.visitorId)}
                              aria-expanded={isExpanded}
                            >
                              History ({v.visitHistory.length})
                              {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="admin-history-panel">
                            {v.visitHistory.length === 0 ? (
                              <p className="admin-muted">No recorded page events.</p>
                            ) : (
                              <ul className="admin-history-list">
                                {v.visitHistory.map((ev, idx) => (
                                  <li key={`${ev.visitedAt}-${idx}`}>
                                    <code>{ev.pagePath}</code>
                                    <span>{ev.deviceClass || 'Unknown'}</span>
                                    <span>{formatDate(ev.visitedAt)}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
};
