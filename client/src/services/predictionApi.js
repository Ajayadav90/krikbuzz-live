import { apiGet, apiPost } from '../lib/apiClient.js';

function encodeMatchId(matchId) {
  return encodeURIComponent(String(matchId ?? '').trim());
}

/**
 * Submits a prediction for an upcoming zero-based over via POST /api/matches/:id/predictions.
 * Requires Bearer JWT (injected automatically via apiClient auth bridge).
 * Returns `{ prediction }`.
 */
export function submitPredictionRequest(
  matchId,
  { innings, over, bucket },
  options = {}
) {
  return apiPost(
    `/api/matches/${encodeMatchId(matchId)}/predictions`,
    { innings, over, bucket },
    { ...options, auth: true }
  );
}

/**
 * Fetches the authenticated user's predictions for a match via GET /api/matches/:id/predictions/me.
 * Requires Bearer JWT. Returns `{ matchId, predictions }`.
 */
export function getMyPredictionsRequest(matchId, options = {}) {
  return apiGet(`/api/matches/${encodeMatchId(matchId)}/predictions/me`, {
    ...options,
    auth: true,
  });
}

/**
 * Fetches the public match leaderboard via GET /api/matches/:id/leaderboard.
 * Never attaches an Authorization header. Returns `{ matchId, leaderboard }`.
 */
export function getLeaderboardRequest(matchId, options = {}) {
  return apiGet(`/api/matches/${encodeMatchId(matchId)}/leaderboard`, {
    ...options,
    auth: false,
  });
}
