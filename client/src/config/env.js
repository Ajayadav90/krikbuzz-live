export const DEFAULT_MATCH_ID = 'demo';

function stripTrailingSlashes(url) {
  return String(url ?? '').trim().replace(/\/+$/, '');
}

function getDefaultWsBaseUrl() {
  if (typeof window === 'undefined' || !window.location) {
    return 'ws://localhost:5000';
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}`;
}

const rawApiBaseUrl = import.meta.env?.VITE_API_BASE_URL ?? '';
const rawWsBaseUrl = import.meta.env?.VITE_WS_URL ?? '';

/**
 * Centralized frontend runtime configuration.
 * - In development without env vars, API requests use relative paths (via Vite /api proxy)
 *   and WebSocket connections target the current host's /ws path (via Vite /ws proxy).
 * - In production, set VITE_API_BASE_URL (https://...) and VITE_WS_URL (wss://...).
 */
export const env = Object.freeze({
  apiBaseUrl: stripTrailingSlashes(rawApiBaseUrl),
  wsBaseUrl: stripTrailingSlashes(rawWsBaseUrl) || getDefaultWsBaseUrl(),
  defaultMatchId: DEFAULT_MATCH_ID,
  isDev: Boolean(import.meta.env?.DEV),
  isProd: Boolean(import.meta.env?.PROD),
});

/**
 * Resolves an API path (e.g. "/api/health") against the configured API base URL.
 */
export function buildApiUrl(path) {
  const normalizedPath = String(path ?? '').startsWith('/')
    ? String(path)
    : `/${String(path ?? '')}`;
  return env.apiBaseUrl ? `${env.apiBaseUrl}${normalizedPath}` : normalizedPath;
}

/**
 * Builds the WebSocket endpoint URL for a match stream and optional replay cursor.
 */
export function buildWsUrl({ matchId = DEFAULT_MATCH_ID, since = 0 } = {}) {
  const params = new URLSearchParams();
  params.set('matchId', String(matchId).trim());

  const safeSince = Number.isSafeInteger(since) && since >= 0 ? since : 0;
  if (safeSince > 0) {
    params.set('since', String(safeSince));
  }

  return `${env.wsBaseUrl}/ws?${params.toString()}`;
}
