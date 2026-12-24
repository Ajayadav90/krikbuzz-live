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
 * Projects a score snapshot for WebSocket wire transmission without mutating input.
 * - Always omits `ordered_balls` and duplicate `innings[1/2].overs_breakdown`.
 * - Preserves all scalar score and innings fields.
 * - Includes `over_totals` only when `includeOverTotals` is true (final replay and live frames).
 */
export function formatScoreForWire(score, { includeOverTotals = true } = {}) {
  if (!score || typeof score !== 'object' || Array.isArray(score)) {
    return {};
  }

  const wireScore = {};
  for (const [key, value] of Object.entries(score)) {
    if (key === 'ordered_balls') {
      continue;
    }
    if (key === 'over_totals') {
      if (includeOverTotals) {
        wireScore.over_totals = value;
      }
      continue;
    }
    if (key === 'innings') {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const nextInnings = {};
        for (const [inningsKey, inningsValue] of Object.entries(value)) {
          if (
            inningsValue &&
            typeof inningsValue === 'object' &&
            !Array.isArray(inningsValue)
          ) {
            const { overs_breakdown: _omitted, ...inningsScalars } = inningsValue;
            nextInnings[inningsKey] = inningsScalars;
          } else {
            nextInnings[inningsKey] = inningsValue;
          }
        }
        wireScore.innings = nextInnings;
      }
      continue;
    }
    wireScore[key] = value;
  }

  return wireScore;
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

/**
 * Constructs the approved WebSocket leaderboard update event envelope.
 * Never includes private user fields such as email or password_hash.
 */
export function buildLeaderboardMessage({
  matchId,
  innings,
  over,
  actualRuns,
  actualBucket,
  scoredCount,
  leaderboard,
}) {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw new TypeError('matchId must be a non-empty string');
  }
  if (innings !== 1 && innings !== 2) {
    throw new TypeError('innings must be 1 or 2');
  }
  if (!Number.isInteger(over) || over < 0) {
    throw new TypeError('over must be a non-negative integer');
  }
  if (!Number.isInteger(actualRuns) || actualRuns < 0) {
    throw new TypeError('actualRuns must be a non-negative integer');
  }
  if (typeof actualBucket !== 'string' || actualBucket.trim().length === 0) {
    throw new TypeError('actualBucket must be a non-empty string');
  }
  if (!Number.isInteger(scoredCount) || scoredCount < 0) {
    throw new TypeError('scoredCount must be a non-negative integer');
  }
  if (!Array.isArray(leaderboard)) {
    throw new TypeError('leaderboard must be an array');
  }

  return {
    type: 'leaderboard',
    matchId: matchId.trim(),
    innings,
    over,
    actualRuns,
    actualBucket: actualBucket.trim(),
    scoredCount,
    leaderboard,
  };
}

/**
 * Constructs the approved WebSocket chat event envelope containing only safe
 * public message fields (no email, password_hash, or tokens).
 */
export function buildChatMessage({ matchId, message }) {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw new TypeError('matchId must be a non-empty string');
  }
  if (!message || typeof message !== 'object') {
    throw new TypeError('message object is required');
  }

  return {
    type: 'chat',
    matchId: matchId.trim(),
    message: {
      id: message.id,
      match_id: message.match_id,
      user_id: message.user_id,
      author_name: message.author_name,
      text: message.text,
      created_at: message.created_at,
    },
  };
}
