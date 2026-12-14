import React, { useState, useEffect, useCallback } from 'react';
import { Star, GitFork, ExternalLink, Code2, BookOpen, Users, Activity, AlertCircle, RotateCcw } from 'lucide-react';
import { GithubIcon } from '../components/BrandIcons';
import { useReveal } from '../hooks/useReveal';
import './GitHubSection.css';

interface GitHubRepo {
  id: number;
  name: string;
  description: string | null;
  html_url: string;
  stargazers_count: number;
  forks_count: number;
  language: string | null;
  updated_at: string;
}

interface GitHubUser {
  login: string;
  name: string;
  avatar_url: string;
  html_url: string;
  public_repos: number;
  followers: number;
  following: number;
  bio: string | null;
}

interface ActivityData {
  user: GitHubUser;
  repos: GitHubRepo[];
  languages: Record<string, number>;
  cached?: boolean;
  available?: boolean;
}

const LANGUAGE_COLORS: Record<string, string> = {
  TypeScript: '#3178C6',
  JavaScript: '#F7DF1E',
  Verilog: '#8874FF',
  'C++': '#F34B7D',
  HTML: '#E34F26',
  CSS: '#563D7C',
  Python: '#3572A5',
};

export const GitHubSection: React.FC = () => {
  const { ref: sectionRef, isVisible } = useReveal<HTMLElement>({ threshold: 0.05 });
  const [data, setData] = useState<ActivityData | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  const loadGitHubActivity = useCallback(() => {
    setLoading(true);
    setUnavailable(false);

    fetch('/api/github/activity', { signal: AbortSignal.timeout(4500) })
      .then((res) => {
        if (!res.ok) throw new Error('GitHub activity unavailable');
        return res.json();
      })
      .then((json: ActivityData) => {
        if (!json || json.available === false || !json.user || !Array.isArray(json.repos)) {
          throw new Error('GitHub activity unavailable');
        }
        setData(json);
        setUnavailable(false);
        setLoading(false);
      })
      .catch(() => {
        setData(null);
        setUnavailable(true);
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    loadGitHubActivity();
  }, [loadGitHubActivity]);

  return (
    <section id="github" className="github-section" ref={sectionRef} aria-label="GitHub Activity">
      <div className="container">
        {/* Section Header */}
        <div className={`section-header ${isVisible ? 'revealed' : ''}`}>
          <div className="section-eyebrow">
            <span className="eyebrow-dot" />
            <span className="font-mono">Open Source & Repositories</span>
          </div>
          <h2 className="section-title">
            GitHub Live <span className="text-gradient">Activity</span>
          </h2>
          <p className="section-subtitle">
            Exploring hardware RTL descriptions, digital electronics simulators, and full-stack web applications.
          </p>
        </div>

        {/* Profile Stats Overview */}
        {data && (
          <div className={`github-profile-card ${isVisible ? 'revealed' : ''}`}>
            <div className="github-profile-left">
              <div className="github-avatar-wrap">
                <img
                  src={data.user.avatar_url}
                  alt={data.user.name}
                  className="github-avatar-img"
                  onError={(e) => {
                    // Fallback to github icon if avatar fails
                    (e.target as HTMLElement).style.display = 'none';
                  }}
                />
                <GithubIcon className="github-avatar-fallback" size={32} />
              </div>
              <div className="github-meta">
                <div className="github-name-row">
                  <h3 className="github-name">{data.user.name}</h3>
                  <a
                    href={data.user.html_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="github-handle"
                  >
                    @{data.user.login}
                    <ExternalLink size={12} />
                  </a>
                </div>
                <p className="github-bio">{data.user.bio}</p>
              </div>
            </div>

            <div className="github-stats-bar">
              <div className="github-stat-pill">
                <BookOpen size={16} className="stat-icon-blue" />
                <span className="stat-num">{data.user.public_repos}</span>
                <span className="stat-label">Repositories</span>
              </div>
              <div className="github-stat-pill">
                <Users size={16} className="stat-icon-violet" />
                <span className="stat-num">{data.user.followers}</span>
                <span className="stat-label">Followers</span>
              </div>
              <div className="github-stat-pill">
                <Activity size={16} className="stat-icon-green" />
                <span className="stat-num">Active</span>
                <span className="stat-label">Status</span>
              </div>
            </div>
          </div>
        )}

        {/* Primary Language Breakdown Bar */}
        {data?.languages && Object.keys(data.languages).length > 0 && (
          <div className={`github-languages-wrap ${isVisible ? 'revealed' : ''}`}>
            <div className="languages-header">
              <Code2 size={16} className="lang-icon" />
              <span className="languages-title">Primary Code & Hardware Languages</span>
            </div>
            <div className="languages-bar-track">
              {Object.entries(data.languages).map(([lang, pct]) => (
                <div
                  key={lang}
                  className="lang-segment"
                  style={{
                    width: `${pct}%`,
                    backgroundColor: LANGUAGE_COLORS[lang] || '#438EFF',
                  }}
                  title={`${lang}: ${pct}%`}
                />
              ))}
            </div>
            <div className="languages-legend">
              {Object.entries(data.languages).map(([lang, pct]) => (
                <div key={lang} className="lang-legend-item">
                  <span
                    className="lang-dot"
                    style={{ backgroundColor: LANGUAGE_COLORS[lang] || '#438EFF' }}
                  />
                  <span className="lang-name">{lang}</span>
                  <span className="lang-pct">{pct}%</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Unavailable State */}
        {!loading && unavailable && (
          <div className="github-profile-card revealed" role="status" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', color: 'var(--text-muted)' }}>
              <AlertCircle size={18} />
              <span>Live GitHub activity is temporarily unavailable. You can still browse repositories directly on GitHub.</span>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={loadGitHubActivity}
            >
              <RotateCcw size={14} />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Repository Cards Grid */}
        {(!unavailable || loading) && (
          <div className={`github-repos-grid ${isVisible ? 'revealed' : ''}`}>
            {loading ? (
              Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="github-repo-card skeleton">
                  <div className="skeleton-title" />
                  <div className="skeleton-desc" />
                  <div className="skeleton-meta" />
                </div>
              ))
            ) : (
              data?.repos.slice(0, 6).map((repo) => (
                <a
                  key={repo.id}
                  href={repo.html_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="github-repo-card"
                >
                  <div className="repo-card-top">
                    <div className="repo-name-wrap">
                      <BookOpen size={16} className="repo-book-icon" />
                      <h4 className="repo-title">{repo.name}</h4>
                    </div>
                    <ExternalLink size={14} className="repo-external-icon" />
                  </div>

                  <p className="repo-desc">
                    {repo.description || 'Hardware and software development repository.'}
                  </p>

                  <div className="repo-footer">
                    {repo.language && (
                      <div className="repo-lang">
                        <span
                          className="repo-lang-dot"
                          style={{ backgroundColor: LANGUAGE_COLORS[repo.language] || '#438EFF' }}
                        />
                        <span>{repo.language}</span>
                      </div>
                    )}

                    <div className="repo-counts">
                      {repo.stargazers_count > 0 && (
                        <span className="repo-count">
                          <Star size={13} />
                          {repo.stargazers_count}
                        </span>
                      )}
                      {repo.forks_count > 0 && (
                        <span className="repo-count">
                          <GitFork size={13} />
                          {repo.forks_count}
                        </span>
                      )}
                    </div>
                  </div>
                </a>
              ))
            )}
          </div>
        )}

        {/* GitHub Explore CTA */}
        <div className={`github-cta-wrap ${isVisible ? 'revealed' : ''}`}>
          <a
            href="https://github.com/sridharvpr7"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary github-explore-btn"
          >
            <GithubIcon size={16} />
            <span>Explore all repositories on GitHub (@sridharvpr7)</span>
            <ExternalLink size={14} />
          </a>
        </div>
      </div>
    </section>
  );
};

