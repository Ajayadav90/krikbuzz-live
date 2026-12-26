import { explicitPlayerIntent, playerLeaderAnswer } from '../domain/playerScorecard.js';
import { toDisplayOverNumber } from './overPresentation.js';
import { normalizeAnswerText } from './assistantPolicy.js';
import { answerExplicitMetadataQuestion, answerMetadataIntent } from './matchMetadataAnswers.js';
import { buildNotStartedSummary } from './inningsSummaryPolicy.js';

const UNAVAILABLE_DETAIL_PATTERN =
  /\b(top scorer|highest scorer|leading scorer|player|batsman|batter|bowler|captain|umpire|team|squad|venue|stadium|pitch|toss|weather|speed|mph|km\/h|kph|injury)\b/i;

/**
 * Deterministic, dependency-free assistant provider for tests and offline
 * local development when AI_PROVIDER=mock. Answers strictly from supplied match
 * context without network calls or invented details.
 */
export function createMockAssistantProvider() {
  async function answerQuestion({ context, question } = {}) {
    const playerIntent = explicitPlayerIntent(question);
    if (playerIntent) return playerLeaderAnswer(context, playerIntent);
    const metadataAnswer = answerExplicitMetadataQuestion(context, question);
    if (metadataAnswer !== null) return metadataAnswer;
    const q = String(question ?? '').trim().toLowerCase();
    const match = context?.match ?? { title: 'this match', status: 'unknown' };
    const score = context?.score ?? {
      runs: 0,
      extras: 0,
      total_runs: 0,
      wickets: 0,
      overs: '0.0',
      run_rate: 0,
      total_deliveries: 0,
    };
    const counts = context?.event_counts ?? {};
    const notable = context?.notable_overs ?? {};

    const matchState = context?.match_state ?? null;
    const isInningsBreak = Boolean(matchState?.is_innings_break);
    const activeInnings = isInningsBreak
      ? 1
      : matchState?.active_innings === 2 || score.current_innings === 2
        ? 2
        : 1;
    const activeScore =
      context?.innings?.[activeInnings] &&
      Number.isInteger(context.innings[activeInnings].total_runs)
        ? context.innings[activeInnings]
        : score;
    const target = Number.isInteger(matchState?.target) ? matchState.target : null;
    const runsNeeded = Number.isInteger(matchState?.runs_needed)
      ? matchState.runs_needed
      : null;
    const completionReason = matchState?.completion_reason ?? null;
    const isMatchComplete = Boolean(matchState?.is_match_complete);

    let chaseSuffix = '';
    if (isInningsBreak && target !== null) {
      chaseSuffix = ` Innings 1 has ended; the target for innings 2 is ${target} runs.`;
    } else if (activeInnings === 2 && target !== null) {
      if (completionReason === 'target_reached') {
        chaseSuffix = ` Target ${target} reached — match completed.`;
      } else if (completionReason === 'overs_exhausted') {
        chaseSuffix = ` All 20 overs completed chasing target ${target} — match completed.`;
      } else if (completionReason === 'all_out') {
        chaseSuffix = ` All out chasing target ${target} — match completed.`;
      } else if (!isMatchComplete && runsNeeded !== null) {
        chaseSuffix = ` Target is ${target} (${runsNeeded} run${runsNeeded === 1 ? '' : 's'} needed).`;
      } else {
        chaseSuffix = ` Target was ${target}.`;
      }
    }

    let rawAnswer;

    if (/\b(format|type of match|t20|overs per (?:side|team|innings))\b/.test(q)) {
      rawAnswer = answerMetadataIntent(context, 'FORMAT');
    } else if (/\b(?:balls|overs) (?:are )?(?:left|remaining)\b/.test(q)) {
      rawAnswer = matchState?.is_match_complete ? 'The match has ended.'
        : Number.isInteger(matchState?.balls_remaining) ? `${matchState.balls_remaining} legal balls remain in innings ${matchState.active_innings}.`
        : 'There is no recorded overs limit for this round.';
    } else if (/\brequired (?:run[ -]?rate|rate)\b/.test(q)) {
      rawAnswer = Number.isFinite(matchState?.required_run_rate)
        ? `The required run rate is ${matchState.required_run_rate.toFixed(2)} runs per over.`
        : 'A required run rate is not available for this match state.';
    } else if (UNAVAILABLE_DETAIL_PATTERN.test(q)) {
      rawAnswer =
        'That information is not recorded in the available match data. Only match metadata, scores, overs, extras, wickets, and delivery events are tracked.';
    } else if (score.total_deliveries === 0) {
      rawAnswer = `${match.title} is currently ${match.status}, and no deliveries have been bowled yet. The score is 0/0 in 0.0 overs.`;
    } else if (/\b(wicket|wickets|out)\b/.test(q)) {
      const wicketOvers = (notable.wicket_overs ?? []).filter(
        (over) => over.innings === activeInnings
      );
      if (wicketOvers.length === 0) {
        rawAnswer = `No wickets have fallen yet in innings ${activeInnings} of ${match.title} (${activeScore.total_runs}/${activeScore.wickets} in ${activeScore.overs} overs).${chaseSuffix}`;
      } else {
        const list = wicketOvers
          .map((over) => `innings ${over.innings} over ${toDisplayOverNumber(over.over_number)} (${over.wickets})`)
          .join(', ');
        rawAnswer = `${activeScore.wickets} wicket${activeScore.wickets === 1 ? ' has' : 's have'} fallen in innings ${activeInnings} of ${match.title}, in ${list}.${chaseSuffix}`;
      }
    } else if (/\b(four|fours|six|sixes|boundar(y|ies))\b/.test(q)) {
      const fours = counts.FOUR ?? 0;
      const sixes = counts.SIX ?? 0;
      rawAnswer = `So far in ${match.title}, there have been ${fours} four${fours === 1 ? '' : 's'} and ${sixes} six${sixes === 1 ? '' : 'es'}.`;
    } else if (/\b(extra|extras|wide|wides|no[\s-]?ball|bye|leg[\s-]?bye)\b/.test(q)) {
      rawAnswer = `In innings ${activeInnings}, there have been ${activeScore.extras} extra run${activeScore.extras === 1 ? '' : 's'} (match totals: ${counts.WIDE ?? 0} wide${(counts.WIDE ?? 0) === 1 ? '' : 's'}, ${counts.NO_BALL ?? 0} no-ball${(counts.NO_BALL ?? 0) === 1 ? '' : 's'}, ${counts.BYE ?? 0} bye${(counts.BYE ?? 0) === 1 ? '' : 's'}, ${counts.LEG_BYE ?? 0} leg-bye${(counts.LEG_BYE ?? 0) === 1 ? '' : 's'}).`;
    } else if (/\b(run[\s-]?rate|rr)\b/.test(q)) {
      rawAnswer = `The innings ${activeInnings} run rate in ${match.title} is ${activeScore.run_rate} runs per over (${activeScore.total_runs}/${activeScore.wickets} in ${activeScore.overs} overs).${chaseSuffix}`;
    } else if (/\b(highest|best|most expensive)\b/.test(q)) {
      const high = notable.highest_scoring_over;
      rawAnswer = high
        ? `The highest-scoring over is innings ${high.innings} over ${toDisplayOverNumber(high.over_number)} with ${high.total_runs} runs.`
        : 'No overs have started yet.';
    } else if (/\b(lowest|cheapest|tightest)\b/.test(q)) {
      const low = notable.lowest_scoring_completed_over;
      rawAnswer = low
        ? `The lowest-scoring completed over is innings ${low.innings} over ${toDisplayOverNumber(low.over_number)} with ${low.total_runs} runs.`
        : 'No overs have been completed yet.';
    } else {
      const inningsLabel = isInningsBreak
        ? 'innings 1 (innings break)'
        : `innings ${activeInnings}`;
      rawAnswer = `${match.title} (${match.status}) — ${inningsLabel} is at ${activeScore.total_runs}/${activeScore.wickets} in ${activeScore.overs} overs (bat runs: ${activeScore.runs}, extras: ${activeScore.extras}, run rate: ${activeScore.run_rate}).${chaseSuffix}`;
    }

    return normalizeAnswerText(rawAnswer);
  }

  async function summarizeInnings({ context } = {}) {
    const innings = context?.innings;
    if (!innings || innings.total_deliveries === 0) {
      return buildNotStartedSummary(context);
    }

    const match = context?.match ?? { title: 'this match', status: 'unknown' };
    const statusLabel =
      context.innings_status === 'completed'
        ? 'completed'
        : context.innings_status === 'abandoned'
          ? 'abandoned'
          : 'in progress';

    const counts = context?.event_counts ?? {};
    const notable = context?.notable_overs ?? {};
    const parts = [
      `Innings ${innings.innings} of ${match.title} is ${statusLabel} at ${innings.total_runs}/${innings.wickets} in ${innings.overs} overs (run rate ${innings.run_rate}, ${innings.runs} bat runs, ${innings.extras} extras).`,
    ];

    const chase = context?.chase;
    if (innings.innings === 2 && Number.isInteger(chase?.target)) {
      if (chase.completion_reason === 'target_reached') {
        parts.push(`Target ${chase.target} was reached to complete the chase.`);
      } else if (chase.completion_reason === 'all_out') {
        parts.push(`They were bowled out chasing a target of ${chase.target}.`);
      } else if (context.innings_status === 'in_progress' && Number.isInteger(chase.runs_needed)) {
        parts.push(
          `Chasing a target of ${chase.target}, with ${chase.runs_needed} run${chase.runs_needed === 1 ? '' : 's'} needed.`
        );
      } else {
        parts.push(`The chase target was ${chase.target}.`);
      }
    }

    const boundaries = [];
    if ((counts.FOUR ?? 0) > 0) boundaries.push(`${counts.FOUR} four${counts.FOUR === 1 ? '' : 's'}`);
    if ((counts.SIX ?? 0) > 0) boundaries.push(`${counts.SIX} six${counts.SIX === 1 ? '' : 'es'}`);
    if (boundaries.length > 0) {
      parts.push(`Boundary count stands at ${boundaries.join(' and ')}.`);
    }

    if (notable.highest_scoring_over) {
      parts.push(
        `The highest-scoring over is over ${toDisplayOverNumber(notable.highest_scoring_over.over_number)} (${notable.highest_scoring_over.total_runs} runs).`
      );
    }
    if (notable.lowest_scoring_completed_over) {
      parts.push(
        `The lowest-scoring completed over is over ${toDisplayOverNumber(notable.lowest_scoring_completed_over.over_number)} (${notable.lowest_scoring_completed_over.total_runs} runs).`
      );
    }

    const clusters = notable.wicket_clusters ?? [];
    if (clusters.length > 0) {
      const clusterDesc = clusters
        .map((c) => `over ${toDisplayOverNumber(c.over_number)} (${c.wickets} wickets)`)
        .join(', ');
      parts.push(`Notable wicket clusters occurred in ${clusterDesc}.`);
    } else if (innings.wickets > 0 && (notable.wicket_overs?.length ?? 0) > 0) {
      const overs = notable.wicket_overs.map((o) => toDisplayOverNumber(o.over_number)).join(', ');
      parts.push(`Wickets fell in over${notable.wicket_overs.length === 1 ? '' : 's'} ${overs}.`);
    }

    return normalizeAnswerText(parts.join(' '));
  }

  return {
    providerName: 'mock',
    answerQuestion,
    commentOnBall: async ({ event_type, runs, extras }) => `${event_type.replaceAll('_', ' ')} — ${runs} bat runs and ${extras} extras.`,
    summarizeInnings,
  };
}
