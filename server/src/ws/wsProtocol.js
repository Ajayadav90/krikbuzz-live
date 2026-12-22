export const WS_PATH = '/ws';
export const MAX_MATCH_ID_LENGTH = 100;
export const MAX_BUFFER_SIZE = 500;
export const WS_CLOSE_GOING_AWAY = 1001;
export const WS_CLOSE_TRY_AGAIN_LATER = 1013;

const NON_NEGATIVE_INT_PATTERN = /^\d+$/;

/**
 * Validates the WebSocket upgrade URL and query parameters:
 * - Path must be exactly /ws.
 * - matchId is required, non-empty after trim, max 100 chars, not duplicated.
 * - since is optional; defaults to 0; must be a non-negative safe integer string.
 */
export function parseUpgradeRequest(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl || '', 'http://localhost');
  } catch {
    return { ok: false, status: 400, message: 'Invalid WebSocket URL' };
  }

  if (url.pathname !== WS_PATH) {
    return { ok: false, status: 404, message: 'WebSocket endpoint not found' };
  }

  const matchIdValues = url.searchParams.getAll('matchId');
  if (matchIdValues.length !== 1) {
    return { ok: false, status: 400, message: 'matchId query parameter is required' };
  }

  const matchId = matchIdValues[0].trim();
  if (matchId.length === 0 || matchId.length > MAX_MATCH_ID_LENGTH) {
    return {
      ok: false,
      status: 400,
      message: `matchId must be between 1 and ${MAX_MATCH_ID_LENGTH} characters`,
    };
  }

  const sinceValues = url.searchParams.getAll('since');
  let since = 0;

  if (sinceValues.length > 1) {
    return { ok: false, status: 400, message: 'Duplicate since query parameter' };
  }

  if (sinceValues.length === 1) {
    const rawSince = sinceValues[0];
    if (!NON_NEGATIVE_INT_PATTERN.test(rawSince)) {
      return { ok: false, status: 400, message: 'since must be a non-negative integer' };
    }
    const parsedSince = Number(rawSince);
    if (!Number.isSafeInteger(parsedSince) || parsedSince < 0) {
      return { ok: false, status: 400, message: 'since must be a non-negative safe integer' };
    }
    since = parsedSince;
  }

  return { ok: true, matchId, since };
}

/**
 * Enforces the configured CORS origin allowlist when an Origin header is present.
 * Requests without an Origin header are permitted for automated/CLI clients.
 */
export function isAllowedOrigin(originHeader, allowedOrigins = []) {
  if (!originHeader) {
    return true;
  }
  return Array.isArray(allowedOrigins) && allowedOrigins.includes(originHeader);
}

/**
 * Constructs the approved WebSocket ball message envelope.
 */
export function buildBallMessage({ matchId, ball, score = {} }) {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw new TypeError('matchId must be a non-empty string');
  }
  if (!ball || typeof ball !== 'object' || !Number.isSafeInteger(ball.seq)) {
    throw new TypeError('ball with a safe integer seq is required');
  }

  return {
    type: 'ball',
    matchId: matchId.trim(),
    seq: ball.seq,
    ball,
    score: score && typeof score === 'object' ? score : {},
  };
}
