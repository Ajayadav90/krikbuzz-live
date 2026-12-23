import { normalizeAnswerText } from './assistantPolicy.js';
import { buildNotStartedSummary } from './inningsSummaryPolicy.js';

const UNAVAILABLE_DETAIL_PATTERN =
  /\b(player|batsman|batter|bowler|captain|umpire|team|squad|venue|stadium|pitch|toss|weather|speed|mph|km\/h|kph|injury)\b/i;

/**
 * Deterministic, dependency-free assistant provider for tests and offline
 * local development when AI_PROVIDER=mock. Answers strictly from supplied match
 * context without network calls or invented details.
 */
export function createMockAssistantProvider() {
  async function answerQuestion({ context, question } = {}) {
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

    let rawAnswer;

    if (UNAVAILABLE_DETAIL_PATTERN.test(q)) {
      rawAnswer =
        'That information is not recorded in the available match data. Only match metadata, scores, overs, extras, wickets, and delivery events are tracked.';
    } else if (score.total_deliveries === 0) {
      rawAnswer = `${match.title} is currently ${match.status}, and no deliveries have been bowled yet. The score is 0/0 in 0.0 overs.`;
    } else if (/\b(wicket|wickets|out)\b/.test(q)) {
      const wicketOvers = notable.wicket_overs ?? [];
      if (wicketOvers.length === 0) {
        rawAnswer = `No wickets have fallen yet in ${match.title} (${score.total_runs}/${score.wickets} in ${score.overs} overs).`;
      } else {
        const list = wicketOvers
          .map((over) => `innings ${over.innings} over ${over.over_number} (${over.wickets})`)
          .join(', ');
        rawAnswer = `${score.wickets} wicket${score.wickets === 1 ? '' : 's'} have fallen in ${match.title}, in ${list}.`;
      }
    } else if (/\b(four|fours|six|sixes|boundar(y|ies))\b/.test(q)) {
      const fours = counts.FOUR ?? 0;
      const sixes = counts.SIX ?? 0;
      rawAnswer = `So far in ${match.title}, there have been ${fours} four${fours === 1 ? '' : 's'} and ${sixes} six${sixes === 1 ? '' : 'es'}.`;
    } else if (/\b(extra|extras|wide|wides|no[\s-]?ball|bye|leg[\s-]?bye)\b/.test(q)) {
      rawAnswer = `There have been ${score.extras} extra run${score.extras === 1 ? '' : 's'} (${counts.WIDE ?? 0} wide${(counts.WIDE ?? 0) === 1 ? '' : 's'}, ${counts.NO_BALL ?? 0} no-ball${(counts.NO_BALL ?? 0) === 1 ? '' : 's'}, ${counts.BYE ?? 0} bye${(counts.BYE ?? 0) === 1 ? '' : 's'}, ${counts.LEG_BYE ?? 0} leg-bye${(counts.LEG_BYE ?? 0) === 1 ? '' : 's'}).`;
    } else if (/\b(run[\s-]?rate|rr)\b/.test(q)) {
      rawAnswer = `The current run rate in ${match.title} is ${score.run_rate} runs per over (${score.total_runs}/${score.wickets} in ${score.overs} overs).`;
    } else if (/\b(highest|best|most expensive)\b/.test(q) && notable.highest_scoring_over) {
      const high = notable.highest_scoring_over;
      rawAnswer = `The highest-scoring over is innings ${high.innings} over ${high.over_number} with ${high.total_runs} runs.`;
    } else if (/\b(lowest|cheapest|tightest)\b/.test(q)) {
      const low = notable.lowest_scoring_completed_over;
      rawAnswer = low
        ? `The lowest-scoring completed over is innings ${low.innings} over ${low.over_number} with ${low.total_runs} runs.`
        : 'No overs have been completed yet.';
    } else {
      rawAnswer = `${match.title} (${match.status}) is at ${score.total_runs}/${score.wickets} in ${score.overs} overs (bat runs: ${score.runs}, extras: ${score.extras}, run rate: ${score.run_rate}).`;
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

    const boundaries = [];
    if ((counts.FOUR ?? 0) > 0) boundaries.push(`${counts.FOUR} four${counts.FOUR === 1 ? '' : 's'}`);
    if ((counts.SIX ?? 0) > 0) boundaries.push(`${counts.SIX} six${counts.SIX === 1 ? '' : 'es'}`);
    if (boundaries.length > 0) {
      parts.push(`Boundary count stands at ${boundaries.join(' and ')}.`);
    }

    if (notable.highest_scoring_over) {
      parts.push(
        `The highest-scoring over is over ${notable.highest_scoring_over.over_number} (${notable.highest_scoring_over.total_runs} runs).`
      );
    }
    if (notable.lowest_scoring_completed_over) {
      parts.push(
        `The lowest-scoring completed over is over ${notable.lowest_scoring_completed_over.over_number} (${notable.lowest_scoring_completed_over.total_runs} runs).`
      );
    }

    const clusters = notable.wicket_clusters ?? [];
    if (clusters.length > 0) {
      const clusterDesc = clusters
        .map((c) => `over ${c.over_number} (${c.wickets} wickets)`)
        .join(', ');
      parts.push(`Notable wicket clusters occurred in ${clusterDesc}.`);
    } else if (innings.wickets > 0 && (notable.wicket_overs?.length ?? 0) > 0) {
      const overs = notable.wicket_overs.map((o) => o.over_number).join(', ');
      parts.push(`Wickets fell in over${notable.wicket_overs.length === 1 ? '' : 's'} ${overs}.`);
    }

    return normalizeAnswerText(parts.join(' '));
  }

  return {
    providerName: 'mock',
    answerQuestion,
    summarizeInnings,
  };
}
