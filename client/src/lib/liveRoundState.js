// Keep result receipt separate from the ball cursor. A result is durable until
// the next completed match replaces it; reconnect and live paths share this rule.
export function selectLatestResult(current, candidate) {
  if (!candidate || !Number.isSafeInteger(candidate.roundNumber) || candidate.roundNumber < 1 ||
      !Number.isSafeInteger(candidate.lastSeq) || candidate.lastSeq < 1 ||
      typeof candidate.text !== 'string' || !candidate.text ||
      !Array.isArray(candidate.teams) || candidate.teams.length !== 2 ||
      !candidate.teams.every(team => typeof team?.name === 'string' && typeof team.short === 'string' &&
        Number.isInteger(team.runs) && team.runs >= 0 && Number.isInteger(team.wickets) &&
        team.wickets >= 0 && team.wickets <= 10 && /^\d+\.[0-5]$/.test(team.overs))) return current ?? null;
  if (current && (candidate.roundNumber < current.roundNumber ||
    (candidate.roundNumber === current.roundNumber && candidate.lastSeq <= current.lastSeq))) return current;
  return candidate;
}

export function acceptRoundTransition(state, message) {
  if (!Number.isSafeInteger(message.roundNumber) ||
      message.roundNumber <= (state.roundNumber ?? state.balls[0]?.round_number ?? 1) ||
      message.lastSeq !== state.lastSeq) return state;
  const latestResult = selectLatestResult(state.latestResult, state.score?.result);
  const previous = message.previousResult?.roundNumber < message.roundNumber
    ? message.previousResult : null;
  return {
    ...state, score: null, balls: [], roundNumber: message.roundNumber,
    fixture: message.fixture ?? null,
    latestResult: selectLatestResult(latestResult, previous),
  };
}
