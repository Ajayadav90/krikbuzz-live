import { ALL_EVENT_TYPES, computeScore } from '../domain/cricketRules.js';

export const RECENT_BALLS_LIMIT = 24;

function createEmptyEventCounts() {
  const counts = {};
  for (const eventType of ALL_EVENT_TYPES) {
    counts[eventType] = 0;
  }
  return counts;
}

function projectCompactInnings(inningsSummary) {
  return {
    innings: inningsSummary.innings,
    runs: inningsSummary.runs,
    extras: inningsSummary.extras,
    total_runs: inningsSummary.total_runs,
    wickets: inningsSummary.wickets,
    legal_balls: inningsSummary.legal_balls,
    total_deliveries: inningsSummary.total_deliveries,
    overs: inningsSummary.overs,
    run_rate: inningsSummary.run_rate,
  };
}

function projectCompactOver(over) {
  return {
    innings: over.innings,
    over_number: over.over_number,
    runs: over.runs,
    extras: over.extras,
    total_runs: over.total_runs,
    wickets: over.wickets,
    legal_balls: over.legal_balls,
    total_deliveries: over.total_deliveries,
    is_complete: Boolean(over.is_complete),
    bucket: over.bucket,
  };
}

function projectCompactBall(ball) {
  return {
    seq: ball.seq,
    innings: ball.innings,
    over_number: ball.over_number,
    ball_number: ball.ball_number,
    runs: ball.runs,
    extras: ball.extras,
    total_runs: ball.total_runs,
    event_type: ball.event_type,
    commentary: ball.commentary ?? null,
  };
}

function compareOverChronologically(a, b) {
  return a.innings - b.innings || a.over_number - b.over_number;
}

function deriveNotableOvers(overTotals) {
  if (overTotals.length === 0) {
    return {
      highest_scoring_over: null,
      lowest_scoring_completed_over: null,
      wicket_overs: [],
    };
  }

  let highest = overTotals[0];
  let lowestCompleted = null;
  const wicketOvers = [];

  for (const over of overTotals) {
    if (
      over.total_runs > highest.total_runs ||
      (over.total_runs === highest.total_runs && compareOverChronologically(over, highest) < 0)
    ) {
      highest = over;
    }

    if (over.is_complete) {
      if (
        !lowestCompleted ||
        over.total_runs < lowestCompleted.total_runs ||
        (over.total_runs === lowestCompleted.total_runs &&
          compareOverChronologically(over, lowestCompleted) < 0)
      ) {
        lowestCompleted = over;
      }
    }

    if (over.wickets > 0) {
      wicketOvers.push({
        innings: over.innings,
        over_number: over.over_number,
        wickets: over.wickets,
        total_runs: over.total_runs,
        legal_balls: over.legal_balls,
        is_complete: Boolean(over.is_complete),
      });
    }
  }

  return {
    highest_scoring_over: projectCompactOver(highest),
    lowest_scoring_completed_over: lowestCompleted ? projectCompactOver(lowestCompleted) : null,
    wicket_overs: wicketOvers,
  };
}

function sortBallsBySeq(balls) {
  return [...balls].sort((a, b) => a.seq - b.seq);
}

/**
 * Builds a deterministic, compact, JSON-serializable match context from
 * matchService.getMatchState() suitable for grounded AI prompts.
 *
 * - Computes exact event_counts across the complete persisted ball history.
 * - Includes only the latest `recentBallsLimit` deliveries (default 24).
 * - Never includes the full `ordered_balls` array.
 */
export function buildMatchContext(
  matchState,
  { recentBallsLimit = RECENT_BALLS_LIMIT } = {}
) {
  if (!matchState || typeof matchState !== 'object' || !matchState.match) {
    throw new TypeError('matchState with match metadata is required');
  }
  if (!Number.isInteger(recentBallsLimit) || recentBallsLimit < 0) {
    throw new TypeError('recentBallsLimit must be a non-negative integer');
  }

  const { match } = matchState;
  const rawBalls = Array.isArray(matchState.balls)
    ? matchState.balls
    : Array.isArray(matchState.score?.ordered_balls)
      ? matchState.score.ordered_balls
      : [];

  const orderedBalls = sortBallsBySeq(rawBalls);
  const score = matchState.score ?? computeScore(orderedBalls);

  const eventCounts = createEmptyEventCounts();
  for (const ball of orderedBalls) {
    if (Object.hasOwn(eventCounts, ball.event_type)) {
      eventCounts[ball.event_type] += 1;
    }
  }

  const overTotals = [...(score.over_totals ?? [])]
    .sort(compareOverChronologically)
    .map(projectCompactOver);

  const recentBalls =
    recentBallsLimit === 0
      ? []
      : orderedBalls.slice(-recentBallsLimit).map(projectCompactBall);

  return {
    match: {
      id: match.id,
      title: match.title,
      status: match.status,
    },
    score: {
      runs: score.runs,
      extras: score.extras,
      total_runs: score.total_runs,
      wickets: score.wickets,
      legal_balls: score.legal_balls,
      total_deliveries: score.total_deliveries,
      overs: score.overs,
      run_rate: score.run_rate,
      last_seq: score.last_seq,
      current_innings: score.current_innings,
      current_over: score.current_over,
      current_ball: score.current_ball,
    },
    innings: {
      1: projectCompactInnings(score.innings[1]),
      2: projectCompactInnings(score.innings[2]),
    },
    over_totals: overTotals,
    event_counts: eventCounts,
    notable_overs: deriveNotableOvers(overTotals),
    recent_balls: recentBalls,
  };
}
