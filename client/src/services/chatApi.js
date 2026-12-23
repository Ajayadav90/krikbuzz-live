import { apiGet, apiPost } from '../lib/apiClient.js';

export const DEFAULT_CHAT_HISTORY_LIMIT = 50;
export const MAX_CHAT_MESSAGE_LENGTH = 1000;

function encodeMatchId(matchId) {
  return encodeURIComponent(String(matchId ?? '').trim());
}

/**
 * Loads recent public chat messages (oldest-to-newest) via GET /api/matches/:id/chat.
 * Never attaches an Authorization header. Returns `{ matchId, messages }`.
 */
export function getChatHistoryRequest(
  matchId,
  { limit = DEFAULT_CHAT_HISTORY_LIMIT, signal, ...options } = {}
) {
  const params = new URLSearchParams({ limit: String(limit) });
  return apiGet(`/api/matches/${encodeMatchId(matchId)}/chat?${params.toString()}`, {
    ...options,
    auth: false,
    signal,
  });
}

/**
 * Sends a moderated chat message via POST /api/matches/:id/chat.
 * Requires Bearer JWT (injected automatically via apiClient auth bridge).
 * Returns `{ message }`.
 */
export function sendChatMessageRequest(matchId, { text }, options = {}) {
  return apiPost(
    `/api/matches/${encodeMatchId(matchId)}/chat`,
    { text },
    { ...options, auth: true }
  );
}
