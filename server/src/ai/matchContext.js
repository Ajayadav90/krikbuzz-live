import { buildPlayerScorecard } from '../domain/playerScorecard.js';
import {
  ALL_EVENT_TYPES,
  T20_OVERS, BALLS_PER_OVER,
  computeScore,
  deriveMatchInningsState,
} from '../domain/cricketRules.js';

export const RECENT_BALLS_LIMIT = 24;
export const RECENT_OVERS_LIMIT = 50;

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

function deriveWicketClusters(overTotals) {
  const clusters = [];
  for (const over of overTotals) {
    if (over.wickets >= 2) {
      clusters.push({
        innings: over.innings,
        over_number: over.over_number,
        wickets: over.wickets,
        total_runs: over.total_runs,
      });
    }
  }
  return clusters;
}

function deriveInningsStatus({
  matchStatus,
  inningsNumber,
  inningsSummary,
  otherInningsSummary,
  isMatchComplete = false,
  inningsLimit = Infinity,
}) {
  if (inningsSummary.total_deliveries === 0) {
    return 'not_started';
  }
  if (
    inningsSummary.wickets >= 10 || inningsSummary.legal_balls >= inningsLimit ||
    matchStatus === 'completed' ||
    isMatchComplete ||
    (inningsNumber === 1 && (otherInningsSummary?.total_deliveries ?? 0) > 0)
  ) {
    return 'completed';
  }
  if (matchStatus === 'abandoned') {
    return 'abandoned';
  }
  return 'in_progress';
}

function buildMatchStateMeta(inningsState, matchStatus, maxOvers) {
  const isMatchComplete = Boolean(
    inningsState.isMatchComplete || matchStatus === 'completed'
  );
  let runsNeeded = null;
  if (inningsState.target !== null) {
    if (inningsState.phase === 'INNINGS_BREAK') {
      runsNeeded = inningsState.target;
    } else if (inningsState.phase === 'INNINGS_2') {
      runsNeeded = Math.max(0, inningsState.target - inningsState.inn2.runs);
    } else if (inningsState.completionReason === 'target_reached') {
      runsNeeded = 0;
    }
  }

  const active = inningsState.activeInnings === 2 ? inningsState.inn2 : inningsState.inn1;
  const ballsRemaining = maxOvers === T20_OVERS ? Math.max(0, maxOvers * BALLS_PER_OVER - active.legalBalls) : null;
  return {
    ...(maxOvers === T20_OVERS ? {
      max_overs: maxOvers,
      balls_remaining: ballsRemaining,
      required_run_rate: !isMatchComplete && runsNeeded !== null && ballsRemaining > 0
        ? Math.round(runsNeeded * BALLS_PER_OVER / ballsRemaining * 100) / 100 : null,
    } : {}),
    phase: isMatchComplete ? 'COMPLETED' : inningsState.phase,
    active_innings: inningsState.activeInnings,
    is_innings_break: isMatchComplete ? false : inningsState.isInningsBreak,
    target: inningsState.target,
    runs_needed: runsNeeded,
    is_match_complete: isMatchComplete,
    // Never invent a completion reason if persisted state does not establish one.
    completion_reason: inningsState.completionReason,
  };
}

function countEvents(balls) {
  const eventCounts = createEmptyEventCounts();
  for (const ball of balls) {
    if (Object.hasOwn(eventCounts, ball.event_type)) {
      eventCounts[ball.event_type] += 1;
    }
  }
  return eventCounts;
}

function sortBallsBySeq(balls) {
  return [...balls].sort((a, b) => a.seq - b.seq);
}

/**
 * Builds a deterministic, compact, JSON-serializable match context from
 * matchService.getMatchState() suitable for grounded AI prompts.
 *
 * - Computes exact event_counts and notable_overs across the complete persisted history.
 * - Includes only the latest `recentOversLimit` over summaries (default 50).
 * - Includes only the latest `recentBallsLimit` deliveries (default 24).
 * - Never includes the full `ordered_balls` array.
 */
export function buildMatchContext(
  matchState,
  { recentBallsLimit = RECENT_BALLS_LIMIT, recentOversLimit = RECENT_OVERS_LIMIT } = {}
) {
  if (!matchState || typeof matchState !== 'object' || !matchState.match) {
    throw new TypeError('matchState with match metadata is required');
  }
  if (!Number.isInteger(recentBallsLimit) || recentBallsLimit < 0) {
    throw new TypeError('recentBallsLimit must be a non-negative integer');
  }
  if (!Number.isInteger(recentOversLimit) || recentOversLimit < 0) {
    throw new TypeError('recentOversLimit must be a non-negative integer');
  }

  const { match } = matchState;
  const rawBalls = Array.isArray(matchState.balls)
    ? matchState.balls
    : Array.isArray(matchState.score?.ordered_balls)
      ? matchState.score.ordered_balls
      : [];

  const orderedBalls = sortBallsBySeq(rawBalls);
  const maxOvers = match.max_overs ?? orderedBalls[0]?.max_overs ?? null;
  const score = matchState.score ?? computeScore(orderedBalls, maxOvers);
  const inningsState = deriveMatchInningsState(orderedBalls, maxOvers);
  const matchStateMeta = buildMatchStateMeta(inningsState, match.status, maxOvers);
  const eventCounts = countEvents(orderedBalls);

  const allOverTotals = [...(score.over_totals ?? [])]
    .sort(compareOverChronologically)
    .map(projectCompactOver);

  const boundedOverTotals =
    recentOversLimit === 0 ? [] : allOverTotals.slice(-recentOversLimit);

  const recentBalls =
    recentBallsLimit === 0
      ? []
      : orderedBalls.slice(-recentBallsLimit).map(projectCompactBall);

  return {
    match: {
      id: match.id,
      title: match.title,
      status: match.status,
      ...(Array.isArray(score.fixture) ? { teams: score.fixture.map(team => team.name) } : {}),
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
    match_state: matchStateMeta,
    over_totals: boundedOverTotals,
    event_counts: eventCounts,
    notable_overs: deriveNotableOvers(allOverTotals),
    recent_balls: recentBalls,
    ...(match.id === 'demo' && match.max_overs === 20 && Number.isInteger(match.fixture_index) ? { player_scorecard: buildPlayerScorecard({ match, balls: orderedBalls, lastSeq: matchState.lastSeq }) } : {}),
  };
}

/**
 * Builds a compact, strictly innings-scoped context from matchService.getMatchState()
 * for grounded AI innings summaries.
 *
 * - Keeps exact full-innings aggregates, event_counts, and notable_overs.
 * - Includes only the latest `recentOversLimit` over summaries (default 50).
 * - Includes only the latest `recentBallsLimit` deliveries (default 24).
 * - Never includes the full `ordered_balls` array.
 */
export function buildInningsSummaryContext(
  matchState,
  inningsNumber,
  { recentBallsLimit = RECENT_BALLS_LIMIT, recentOversLimit = RECENT_OVERS_LIMIT } = {}
) {
  if (!matchState || typeof matchState !== 'object' || !matchState.match) {
    throw new TypeError('matchState with match metadata is required');
  }
  if (inningsNumber !== 1 && inningsNumber !== 2) {
    throw new TypeError('inningsNumber must be 1 or 2');
  }
  if (!Number.isInteger(recentBallsLimit) || recentBallsLimit < 0) {
    throw new TypeError('recentBallsLimit must be a non-negative integer');
  }
  if (!Number.isInteger(recentOversLimit) || recentOversLimit < 0) {
    throw new TypeError('recentOversLimit must be a non-negative integer');
  }

  const { match } = matchState;
  const rawBalls = Array.isArray(matchState.balls)
    ? matchState.balls
    : Array.isArray(matchState.score?.ordered_balls)
      ? matchState.score.ordered_balls
      : [];

  const orderedBalls = sortBallsBySeq(rawBalls);
  const maxOvers = match.max_overs ?? orderedBalls[0]?.max_overs ?? null;
  const score = matchState.score ?? computeScore(orderedBalls, maxOvers);
  const inningsState = deriveMatchInningsState(orderedBalls, maxOvers);
  const matchStateMeta = buildMatchStateMeta(inningsState, match.status, maxOvers);
  const inningsBalls = orderedBalls.filter((ball) => ball.innings === inningsNumber);
  const inningsSummary = score.innings[inningsNumber];
  const otherInningsSummary = score.innings[inningsNumber === 1 ? 2 : 1];

  const allInningsOvers = [...(score.over_totals ?? [])]
    .filter((over) => over.innings === inningsNumber)
    .sort(compareOverChronologically)
    .map(projectCompactOver);

  const boundedOvers =
    recentOversLimit === 0 ? [] : allInningsOvers.slice(-recentOversLimit);

  const recentBalls =
    recentBallsLimit === 0
      ? []
      : inningsBalls.slice(-recentBallsLimit).map(projectCompactBall);

  const notableOvers = deriveNotableOvers(allInningsOvers);
  const inningsStatus = deriveInningsStatus({
    matchStatus: match.status,
    inningsNumber,
    inningsSummary,
    otherInningsSummary,
    isMatchComplete: inningsState.isMatchComplete,
    inningsLimit: maxOvers === T20_OVERS ? maxOvers * BALLS_PER_OVER : Infinity,
  });

  const chaseMeta =
    inningsNumber === 2
      ? {
          first_innings_total:
            inningsState.inn1.deliveries > 0 || inningsState.target !== null
              ? inningsState.inn1.runs
              : null,
          target: matchStateMeta.target,
          runs_needed: matchStateMeta.runs_needed,
          is_innings_break: matchStateMeta.is_innings_break,
          is_match_complete: matchStateMeta.is_match_complete,
          completion_reason: matchStateMeta.completion_reason,
        }
      : null;

  return {
    match: {
      id: match.id,
      title: match.title,
      status: match.status,
      ...(Array.isArray(score.fixture) ? { teams: score.fixture.map(team => team.name) } : {}),
    },
    innings_status: inningsStatus,
    innings: projectCompactInnings(inningsSummary),
    chase: chaseMeta,
    event_counts: countEvents(inningsBalls),
    notable_overs: {
      ...notableOvers,
      wicket_clusters: deriveWicketClusters(allInningsOvers),
    },
    total_overs_recorded: allInningsOvers.length,
    overs_truncated: allInningsOvers.length > boundedOvers.length,
    over_totals: boundedOvers,
    recent_balls: recentBalls,
    last_seq: inningsBalls.length > 0 ? inningsBalls[inningsBalls.length - 1].seq : 0,
  };
}
