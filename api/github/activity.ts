// api/github/activity.ts
// GET /api/github/activity
// Fetches and caches real GitHub public repository and activity data for sridharvpr7.
// Never fabricates repositories, stars, descriptions, or dates on failure.

import type { ApiRequest, ApiResponse } from '../lib/response.js';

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

interface CachedData {
  user: GitHubUser;
  repos: GitHubRepo[];
  languages: Record<string, number>;
  timestamp: number;
}

// In-memory cache to prevent hitting GitHub public API rate limits (15 min cache)
let cache: CachedData | null = null;
let lastFailureAt: number | null = null;
const CACHE_TTL_MS = 15 * 60 * 1000;
const FAILURE_COOLDOWN_MS = 60 * 1000;

export function clearGitHubActivityCache(): void {
  cache = null;
  lastFailureAt = null;
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const now = Date.now();

  // Return cached result if valid
  if (cache && now - cache.timestamp < CACHE_TTL_MS) {
    return res.status(200).json({
      user: cache.user,
      repos: cache.repos,
      languages: cache.languages,
      cached: true,
      lastUpdated: new Date(cache.timestamp).toISOString(),
    });
  }

  // Negative cache cooldown: avoid hammering upstream GitHub API during an outage
  if (lastFailureAt !== null && now - lastFailureAt < FAILURE_COOLDOWN_MS) {
    if (cache) {
      return res.status(200).json({
        user: cache.user,
        repos: cache.repos,
        languages: cache.languages,
        cached: true,
        stale: true,
        lastUpdated: new Date(cache.timestamp).toISOString(),
      });
    }
    return res.status(503).json({
      ok: false,
      available: false,
      error: 'GitHub activity is temporarily unavailable.',
    });
  }

  const token = process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = {
    'User-Agent': 'Sridhar-Portfolio-App',
    Accept: 'application/vnd.github.v3+json',
  };
  if (token) {
    headers.Authorization = `token ${token}`;
  }

  try {
    const [userRes, reposRes] = await Promise.all([
      fetch('https://api.github.com/users/sridharvpr7', {
        headers,
        signal: AbortSignal.timeout(3500),
      }),
      fetch('https://api.github.com/users/sridharvpr7/repos?sort=updated&per_page=8', {
        headers,
        signal: AbortSignal.timeout(3500),
      }),
    ]);

    if (!userRes.ok || !reposRes.ok) {
      lastFailureAt = now;
      if (cache) {
        return res.status(200).json({
          user: cache.user,
          repos: cache.repos,
          languages: cache.languages,
          cached: true,
          stale: true,
          lastUpdated: new Date(cache.timestamp).toISOString(),
        });
      }
      return res.status(503).json({
        ok: false,
        available: false,
        error: 'GitHub activity is temporarily unavailable.',
      });
    }

    const user = (await userRes.json()) as GitHubUser;
    const rawRepos = (await reposRes.json()) as GitHubRepo[];

    const repos = rawRepos.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      html_url: r.html_url,
      stargazers_count: r.stargazers_count,
      forks_count: r.forks_count,
      language: r.language,
      updated_at: r.updated_at,
    }));

    // Calculate language frequencies from real repos
    const languageCounts: Record<string, number> = {};
    repos.forEach((r) => {
      if (r.language) {
        languageCounts[r.language] = (languageCounts[r.language] || 0) + 1;
      }
    });

    const totalLang = Object.values(languageCounts).reduce((a, b) => a + b, 0) || 1;
    const languages: Record<string, number> = {};
    for (const [lang, count] of Object.entries(languageCounts)) {
      languages[lang] = Math.round((count / totalLang) * 100);
    }

    lastFailureAt = null;
    cache = {
      user: {
        login: user.login || 'sridharvpr7',
        name: user.name || user.login || 'sridharvpr7',
        avatar_url: user.avatar_url || '',
        html_url: user.html_url || 'https://github.com/sridharvpr7',
        public_repos: user.public_repos ?? repos.length,
        followers: user.followers ?? 0,
        following: user.following ?? 0,
        bio: user.bio ?? null,
      },
      repos,
      languages,
      timestamp: now,
    };

    return res.status(200).json({
      user: cache.user,
      repos: cache.repos,
      languages: cache.languages,
      cached: false,
      lastUpdated: new Date(now).toISOString(),
    });
  } catch {
    lastFailureAt = now;
    if (cache) {
      return res.status(200).json({
        user: cache.user,
        repos: cache.repos,
        languages: cache.languages,
        cached: true,
        stale: true,
        lastUpdated: new Date(cache.timestamp).toISOString(),
      });
    }
    return res.status(503).json({
      ok: false,
      available: false,
      error: 'GitHub activity is temporarily unavailable.',
    });
  }
}
