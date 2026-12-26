// Only public match data, never session tokens, chats, predictions or AI questions.
const PREFIX = 'krikbuzz-public-score-v1:';
const MAX_CACHE_CHARS = 200_000;

function localStore() { try { return globalThis.localStorage; } catch { return null; } }

function validScore(data) {
  return data && Number.isSafeInteger(data.lastSeq) && data.lastSeq > 0 &&
    Number.isInteger(data.roundNumber) && data.roundNumber > 0 &&
    Number.isFinite(data.savedAt) && Number.isInteger(data.score?.total_runs) &&
    Number.isInteger(data.score?.wickets) && typeof data.score?.overs === 'string' &&
    Array.isArray(data.balls);
}

export function readPublicScore(matchId, storage = localStore()) {
  try {
    const raw = storage?.getItem(PREFIX + matchId);
    if (!raw || raw.length > MAX_CACHE_CHARS) return null;
    const value = JSON.parse(raw);
    return validScore(value) && value.matchId === matchId ? value : null;
  } catch { return null; }
}

export function savePublicScore(matchId, state, storage = localStore(), now = Date.now()) {
  if (!state?.score || !Array.isArray(state.balls)) return null;
  const item = { matchId, lastSeq:state.lastSeq, roundNumber:state.roundNumber, score:state.score,
    balls:state.balls.slice(0,60), fixture:state.fixture ?? null, latestResult:state.latestResult ?? null, savedAt:now };
  if (!validScore(item)) return null;
  try {
    const serialized = JSON.stringify(item);
    if (serialized.length <= MAX_CACHE_CHARS) storage?.setItem(PREFIX + matchId,serialized);
  } catch { /* storage denied or quota exceeded; current match still works */ }
  return item;
}

export function readPlayerCard(matchId, storage = localStore()) {
  try {
    const raw = storage?.getItem(PREFIX+'players:'+matchId);
    if (!raw || raw.length > MAX_CACHE_CHARS) return null;
    const value = JSON.parse(raw);
    return value?.card?.matchId === matchId && Number.isInteger(value.card.roundNumber) &&
      Number.isFinite(value.savedAt) && Array.isArray(value.card.innings) &&
      value.card.innings.every(row=>Array.isArray(row.batting)&&Array.isArray(row.bowling)) ? value : null;
  } catch { return null; }
}
export function savePlayerCard(matchId, card, storage = localStore(), now = Date.now()) {
  const item={card,savedAt:now};
  if(card?.matchId !== matchId || !Array.isArray(card.innings)) return null;
  try {
    const wire=JSON.stringify(item);
    if(wire.length<=MAX_CACHE_CHARS) storage?.setItem(PREFIX+'players:'+matchId,wire);
  } catch { /* optional cache */ }
  return item;
}
