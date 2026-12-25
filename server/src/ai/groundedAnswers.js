import { createMockAssistantProvider } from './mockAssistantProvider.js';

// The LLM chooses an intent, never the facts or numbers returned to the fan.
export const GROUNDED_INTENTS = Object.freeze({
  SCORE: 'current score', WICKETS: 'wickets', BOUNDARIES: 'boundaries',
  EXTRAS: 'extras', RUN_RATE: 'run rate', HIGHEST_OVER: 'highest over',
  LOWEST_OVER: 'lowest completed over', TARGET: 'target', LAST_OVER: 'last over',
  LAST_BALL: 'last ball', UNKNOWN: null,
});
const fallback = createMockAssistantProvider();
export async function buildGroundedAnswer(context, intent) {
  if (!Object.hasOwn(GROUNDED_INTENTS, intent) || intent === 'UNKNOWN') {
    return 'That information is not recorded in the available match data. I can answer questions about scores, wickets, overs, extras, boundaries and recorded deliveries.';
  }
  if (intent === 'LAST_OVER') {
    const over = (context.over_totals ?? []).at(-1);
    return over ? `Innings ${over.innings}, over ${over.over_number + 1}: ${over.total_runs} runs and ${over.wickets} wickets recorded so far.` : 'No overs have started yet.';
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
