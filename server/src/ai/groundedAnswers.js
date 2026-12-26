import { playerLeaderAnswer } from '../domain/playerScorecard.js';
import { toDisplayOverNumber } from './overPresentation.js';
import { createMockAssistantProvider } from './mockAssistantProvider.js';
import { answerMetadataIntent } from './matchMetadataAnswers.js';

// The LLM chooses intents, never the facts or numbers returned to the fan.
export const GROUNDED_INTENTS = Object.freeze({
  SCORE: 'current score', WICKETS: 'wickets', BOUNDARIES: 'boundaries',
  EXTRAS: 'extras', RUN_RATE: 'run rate', HIGHEST_OVER: 'highest over',
  LOWEST_OVER: 'lowest completed over', TARGET: 'target', LAST_OVER: 'last over',
  LAST_BALL: 'last ball', FORMAT: 'match format or number of overs per innings',
  BALLS_REMAINING: 'legal balls or overs remaining in the current innings',
  REQUIRED_RATE: 'required run rate in the chase',
  TEAMS: 'which two fictional teams are playing in the current match',
  TOP_SCORER: 'the leading run scorer across both innings of this simulated match',
  TOP_BOWLER: 'the bowler with the most wickets across this simulated match', UNKNOWN: null,
});
const fallback = createMockAssistantProvider();
const MAX_INTENTS = 4;

// Accept only a bounded comma-separated list of exact allowlisted IDs.
// A prose response, invented intent or overlong list fails closed.
export function parseGroundedIntents(raw) {
  if (typeof raw !== 'string') return ['UNKNOWN'];
  const parts = raw.trim().split(',').map(part => part.trim());
  if (!parts.length || parts.length > MAX_INTENTS || parts.some(part => !Object.hasOwn(GROUNDED_INTENTS, part))) {
    return ['UNKNOWN'];
  }
  return [...new Set(parts)];
}

export async function buildGroundedAnswers(context, rawIntents) {
  const intents = parseGroundedIntents(rawIntents);
  const answers = await Promise.all(intents.map(intent => buildGroundedAnswer(context, intent)));
  return answers.join(' ');
}
export async function buildGroundedAnswer(context, intent) {
  if (!Object.hasOwn(GROUNDED_INTENTS, intent) || intent === 'UNKNOWN') {
    return 'That information is not recorded in the available match data. I can answer questions about the current teams, match format, scores, wickets, overs, extras, boundaries and recorded deliveries.';
  }
  if (intent === 'TOP_SCORER' || intent === 'TOP_BOWLER') return playerLeaderAnswer(context, intent);
  const metadata = answerMetadataIntent(context, intent);
  if (metadata !== null) return metadata;
  if (intent === 'BALLS_REMAINING') {
    const state = context.match_state;
    if (state?.is_match_complete) return 'The match has ended.';
    return Number.isInteger(state?.balls_remaining)
      ? `${state.balls_remaining} legal balls remain in innings ${state.active_innings}.`
      : 'There is no recorded overs limit for this round.';
  }
  if (intent === 'REQUIRED_RATE') {
    const rate = context.match_state?.required_run_rate;
    return Number.isFinite(rate) ? `The required run rate is ${rate.toFixed(2)} runs per over.`
      : 'A required run rate is not available for this match state.';
  }
  if (intent === 'LAST_OVER') {
    const over = (context.over_totals ?? []).at(-1);
    return over ? `Innings ${over.innings}, over ${toDisplayOverNumber(over.over_number)}: ${over.total_runs} runs and ${over.wickets} wicket${over.wickets === 1 ? '' : 's'} recorded so far.` : 'No overs have started yet.';
  }
  if (intent === 'LAST_BALL') {
    const ball = (context.recent_balls ?? []).at(-1);
    return ball ? `The last delivery was ${ball.event_type}: ${ball.runs} bat runs and ${ball.extras} extras.` : 'No deliveries have been recorded yet.';
  }
  if (intent === 'TARGET') {
    const state = context.match_state;
    return Number.isInteger(state?.target)
      ? `The chase target is ${state.target} runs.${Number.isInteger(state.runs_needed) ? ` ${state.runs_needed} runs needed.` : ''}`
      : 'The chase target is not set yet.';
  }
  return fallback.answerQuestion({ context, question: GROUNDED_INTENTS[intent] });
}
