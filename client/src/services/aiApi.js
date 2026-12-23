import { apiGet, apiPost } from '../lib/apiClient.js';

export const MAX_ASK_QUESTION_LENGTH = 500;
export const SUPPORTED_SUMMARY_INNINGS = Object.freeze([1, 2]);

function encodeMatchId(matchId) {
  return encodeURIComponent(String(matchId ?? '').trim());
}

/**
 * Asks the public AI cricket assistant a match-grounded question via POST /api/matches/:id/ask.
 * Explicitly sets `auth: false` (never attaches a Bearer token).
 * Returns `{ answer }`.
 */
export function askMatchQuestionRequest(matchId, { question }, options = {}) {
  return apiPost(
    `/api/matches/${encodeMatchId(matchId)}/ask`,
    { question },
    { ...options, auth: false }
  );
}

/**
 * Fetches the public AI innings summary via GET /api/matches/:id/summary?innings=1|2.
 * Explicitly sets `auth: false` (never attaches a Bearer token).
 * Returns `{ innings, summary }`.
 */
export function getInningsSummaryRequest(
  matchId,
  { innings = 1, signal, ...options } = {}
) {
  if (innings !== 1 && innings !== 2) {
    throw new TypeError('innings must be 1 or 2');
  }
  const params = new URLSearchParams({ innings: String(innings) });
  return apiGet(`/api/matches/${encodeMatchId(matchId)}/summary?${params.toString()}`, {
    ...options,
    auth: false,
    signal,
  });
}
