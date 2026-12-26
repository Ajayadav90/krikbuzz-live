export const BALLS_PER_OVER = 6;
export const DEFAULT_INNINGS = 1;
export const MAX_WICKETS_PER_INNINGS = 10;
export const T20_OVERS = 20;

export const EVENT_TYPES = Object.freeze({
  DOT: 'DOT',
  RUN: 'RUN',
  FOUR: 'FOUR',
  SIX: 'SIX',
  WICKET: 'WICKET',
  WIDE: 'WIDE',
  NO_BALL: 'NO_BALL',
  BYE: 'BYE',
  LEG_BYE: 'LEG_BYE',
});

export const PREDICTABLE_EVENTS = Object.freeze([
  EVENT_TYPES.WICKET, EVENT_TYPES.WIDE, EVENT_TYPES.NO_BALL, EVENT_TYPES.FOUR, EVENT_TYPES.SIX,
]);

export const ALL_EVENT_TYPES = Object.freeze(Object.values(EVENT_TYPES));
const EVENT_TYPE_SET = new Set(ALL_EVENT_TYPES);
const ILLEGAL_EVENT_TYPE_SET = new Set([EVENT_TYPES.WIDE, EVENT_TYPES.NO_BALL]);
const VALID_INNINGS_SET = new Set([1, 2]);

export const PREDICTION_BUCKETS = Object.freeze({
  LOW: '0-5',
  MEDIUM: '6-10',
  HIGH: '11+',
});

function assertNonNegativeInteger(value, label) {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative integer`);
  }
}

function assertPositiveInteger(value, label) {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError(`${label} must be a positive integer`);
  }
}

function assertValidInnings(innings) {
  if (!VALID_INNINGS_SET.has(innings)) {
    throw new TypeError('innings must be 1 or 2');
  }
}

/**
 * Validates that an event type is one of the canonical EVENT_TYPES.
 */
export function assertValidEventType(eventType) {
  if (typeof eventType !== 'string' || !EVENT_TYPE_SET.has(eventType)) {
    throw new TypeError(`Invalid event_type: ${String(eventType)}`);
  }
  return eventType;
}

/**
 * Returns false for WIDE and NO_BALL, true for all other canonical event types.
 */
export function isLegalDelivery(eventType) {
  assertValidEventType(eventType);
  return !ILLEGAL_EVENT_TYPE_SET.has(eventType);
}

/**
 * Returns true if the canonical event type represents a wicket.
 */
export function isWicket(eventType) {
  assertValidEventType(eventType);
  return eventType === EVENT_TYPES.WICKET;
}

/**
 * Formats legal ball count into standard cricket overs notation (e.g., 14 -> "2.2").
 */
export function formatOvers(legalBalls) {
  assertNonNegativeInteger(legalBalls, 'legalBalls');
  const completedOvers = Math.floor(legalBalls / BALLS_PER_OVER);
  const ballsInOver = legalBalls % BALLS_PER_OVER;
  return `${completedOvers}.${ballsInOver}`;
}

/**
 * Calculates run rate (runs per over) rounded to 2 decimal places.
 * Returns 0 when legalBalls is 0 to avoid NaN or Infinity.
 */
export function calculateRunRate(totalRuns, legalBalls) {
  assertNonNegativeInteger(totalRuns, 'totalRuns');
  assertNonNegativeInteger(legalBalls, 'legalBalls');
  if (legalBalls === 0) {
    return 0;
  }
  return Number(((totalRuns * BALLS_PER_OVER) / legalBalls).toFixed(2));
}

/**
 * Maps an over's total runs to the canonical prediction bucket ('0-5', '6-10', '11+').
 */
export function getPredictionBucket(runsInOver) {
  assertNonNegativeInteger(runsInOver, 'runsInOver');
  if (runsInOver <= 5) {
    return PREDICTION_BUCKETS.LOW;
  }
  if (runsInOver <= 10) {
    return PREDICTION_BUCKETS.MEDIUM;
  }
  return PREDICTION_BUCKETS.HIGH;
}

/**
 * Computes the next delivery position from the latest persisted ball.
 * - First delivery (null/undefined): seq 1, innings 1, over_number 0, ball_number 1.
 * - Illegal deliveries (WIDE, NO_BALL) retain the same over_number and ball_number.
 * - Legal deliveries advance ball_number; after ball 6, over_number advances and ball_number resets to 1.
 * - Preserves innings (defaulting to 1 for the continuous demo innings).
 */
export function getNextPosition(lastBall = null) {
  if (lastBall === null || lastBall === undefined) {
    return {
      seq: 1,
      innings: DEFAULT_INNINGS,
      over_number: 0,
      ball_number: 1,
    };
  }

  if (typeof lastBall !== 'object') {
    throw new TypeError('lastBall must be an object or null');
  }

  const { seq, innings, over_number: overNumber, ball_number: ballNumber, event_type: eventType } = lastBall;
  assertPositiveInteger(seq, 'seq');
  assertValidInnings(innings);
  assertNonNegativeInteger(overNumber, 'over_number');
  if (!Number.isInteger(ballNumber) || ballNumber < 1 || ballNumber > BALLS_PER_OVER) {
    throw new TypeError(`ball_number must be an integer between 1 and ${BALLS_PER_OVER}`);
  }
  assertValidEventType(eventType);

  const nextSeq = seq + 1;

  if (!isLegalDelivery(eventType)) {
    return {
      seq: nextSeq,
      innings,
      over_number: overNumber,
      ball_number: ballNumber,
    };
  }

  if (ballNumber === BALLS_PER_OVER) {
    return {
      seq: nextSeq,
      innings,
      over_number: overNumber + 1,
      ball_number: 1,
    };
  }

  return {
    seq: nextSeq,
    innings,
    over_number: overNumber,
    ball_number: ballNumber + 1,
  };
}

function getBallTotalRuns(ball) {
  if (Number.isInteger(ball.total_runs) && ball.total_runs >= 0) {
    return ball.total_runs;
  }
  const runs = Number.isInteger(ball.runs) && ball.runs >= 0 ? ball.runs : 0;
  const extras = Number.isInteger(ball.extras) && ball.extras >= 0 ? ball.extras : 0;
  return runs + extras;
}

/**
 * Derives authoritative two-innings match phase, active innings, exact next
 * eligible prediction over, chase target, and completion state from persisted balls.
 * Keeps `ball_number` strictly 1-based by representing the pre-innings-2 break as
 * `isInningsBreak: true, activeInnings: 2, nextEligibleOver: 0` with zero fake rows.
 */
export function deriveMatchInningsState(balls = [], maxOvers = balls[0]?.max_overs ?? null) {
  const orderedBalls = sortBallsChronologically(balls);

  const inn1 = { runs: 0, wickets: 0, deliveries: 0, legalBalls: 0, maxOver: null };
  const inn2 = { runs: 0, wickets: 0, deliveries: 0, legalBalls: 0, maxOver: null };
  let lastBall = null;

  for (const ball of orderedBalls) {
    if (!ball || typeof ball !== 'object') {
      throw new TypeError('Each ball must be an object');
    }
    assertValidInnings(ball.innings);
    assertNonNegativeInteger(ball.over_number, 'over_number');
    const ballTotal = getBallTotalRuns(ball);
    const wicket = isWicket(ball.event_type);
    const summary = ball.innings === 1 ? inn1 : inn2;

    summary.runs += ballTotal;
    summary.deliveries += 1;
    if (isLegalDelivery(ball.event_type)) summary.legalBalls += 1;
    if (wicket) summary.wickets += 1;
    if (summary.maxOver === null || ball.over_number > summary.maxOver) {
      summary.maxOver = ball.over_number;
    }

    lastBall = ball;
  }

  if (lastBall === null) {
    return {
      phase: 'NOT_STARTED',
      activeInnings: 1,
      nextEligibleOver: 0,
      isInningsBreak: false,
      isMatchComplete: false,
      completionReason: null,
      target: null,
      inn1,
      inn2,
      lastBall: null,
    };
  }

  const inningsLimit = maxOvers === T20_OVERS ? maxOvers * BALLS_PER_OVER : Infinity;
  const nextEligibleOver = (summary) => summary.maxOver + 1 < inningsLimit / BALLS_PER_OVER
    ? summary.maxOver + 1 : null;

  if (inn2.deliveries === 0 && inn1.wickets < MAX_WICKETS_PER_INNINGS && inn1.legalBalls < inningsLimit) {
    return {
      phase: 'INNINGS_1',
      activeInnings: 1,
      nextEligibleOver: nextEligibleOver(inn1),
      isInningsBreak: false,
      isMatchComplete: false,
      completionReason: null,
      target: null,
      inn1,
      inn2,
      lastBall,
    };
  }

  const target = inn1.runs + 1;

  if (inn2.deliveries === 0) {
    return {
      phase: 'INNINGS_BREAK',
      activeInnings: 2,
      nextEligibleOver: 0,
      isInningsBreak: true,
      isMatchComplete: false,
      completionReason: null,
      target,
      inn1,
      inn2,
      lastBall,
    };
  }

  const targetReached = inn2.runs >= target;
  const allOut = inn2.wickets >= MAX_WICKETS_PER_INNINGS;

  const oversExhausted = inn2.legalBalls >= inningsLimit;

  if (targetReached || allOut || oversExhausted) {
    return {
      phase: 'COMPLETED',
      activeInnings: 2,
      nextEligibleOver: null,
      isInningsBreak: false,
      isMatchComplete: true,
      completionReason: targetReached ? 'target_reached' : allOut ? 'all_out' : 'overs_exhausted',
      target,
      inn1,
      inn2,
      lastBall,
    };
  }

  return {
    phase: 'INNINGS_2',
    activeInnings: 2,
    nextEligibleOver: nextEligibleOver(inn2),
    isInningsBreak: false,
    isMatchComplete: false,
    completionReason: null,
    target,
    inn1,
    inn2,
    lastBall,
  };
}

/**
 * Computes the next persisted delivery position across two innings while keeping
 * `getNextPosition()` strictly intact and `ball_number` 1-based.
 * Returns `null` when the match is already completed (all out or target reached).
 */
export function getNextDeliveryPosition(balls = [], maxOvers = balls[0]?.max_overs ?? null) {
  const state = deriveMatchInningsState(balls, maxOvers);

  if (state.isMatchComplete) {
    return null;
  }
  if (state.lastBall === null) {
    return getNextPosition(null);
  }
  if (state.isInningsBreak) {
    return {
      seq: state.lastBall.seq + 1,
      innings: 2,
      over_number: 0,
      ball_number: 1,
    };
  }
  return getNextPosition(state.lastBall);
}

function validateBallRecord(ball) {
  if (!ball || typeof ball !== 'object') {
    throw new TypeError('Each ball must be an object');
  }

  assertPositiveInteger(ball.seq, 'seq');
  assertValidInnings(ball.innings);
  assertNonNegativeInteger(ball.over_number, 'over_number');
  assertNonNegativeInteger(ball.runs, 'runs');
  assertNonNegativeInteger(ball.extras, 'extras');
  assertValidEventType(ball.event_type);

  const expectedTotal = ball.runs + ball.extras;
  if (ball.total_runs !== undefined && ball.total_runs !== expectedTotal) {
    throw new TypeError(
      `total_runs (${ball.total_runs}) must equal runs + extras (${expectedTotal})`
    );
  }

  return expectedTotal;
}

function createEmptyInningsSummary(inningsNumber) {
  return {
    innings: inningsNumber,
    runs: 0,
    extras: 0,
    total_runs: 0,
    wickets: 0,
    legal_balls: 0,
    total_deliveries: 0,
    overs: '0.0',
    run_rate: 0,
    overs_breakdown: [],
  };
}

function createScoreAccumulator(maxOvers = null) {
  const seenSeq = new Set();
  const inningsTotals = {
    1: createEmptyInningsSummary(1),
    2: createEmptyInningsSummary(2),
  };
  const overMap = new Map();

  let totalRuns = 0;
  let totalBatRuns = 0;
  let totalExtras = 0;
  let totalWickets = 0;
  let totalLegalBalls = 0;
  let totalDeliveries = 0;
  let lastBall = null;

  function addBall(ball) {
    const ballTotalRuns = validateBallRecord(ball);

    if (seenSeq.has(ball.seq)) {
      throw new TypeError(`Duplicate seq detected: ${ball.seq}`);
    }
    seenSeq.add(ball.seq);

    const legal = isLegalDelivery(ball.event_type);
    const wicket = isWicket(ball.event_type);

    totalBatRuns += ball.runs;
    totalExtras += ball.extras;
    totalRuns += ballTotalRuns;
    totalDeliveries += 1;
    if (wicket) totalWickets += 1;
    if (legal) totalLegalBalls += 1;

    const inningsSummary = inningsTotals[ball.innings];
    inningsSummary.runs += ball.runs;
    inningsSummary.extras += ball.extras;
    inningsSummary.total_runs += ballTotalRuns;
    inningsSummary.total_deliveries += 1;
    if (wicket) inningsSummary.wickets += 1;
    if (legal) inningsSummary.legal_balls += 1;

    const overKey = `${ball.innings}:${ball.over_number}`;
    let overEntry = overMap.get(overKey);
    if (!overEntry) {
      overEntry = {
        innings: ball.innings,
        over_number: ball.over_number,
        runs: 0,
        extras: 0,
        total_runs: 0,
        wickets: 0,
        legal_balls: 0,
        total_deliveries: 0,
        is_complete: false,
        bucket: PREDICTION_BUCKETS.LOW,
      };
      overMap.set(overKey, overEntry);
    }

    overEntry.runs += ball.runs;
    overEntry.extras += ball.extras;
    overEntry.total_runs += ballTotalRuns;
    overEntry.total_deliveries += 1;
    if (wicket) overEntry.wickets += 1;
    if (legal) overEntry.legal_balls += 1;

    lastBall = ball;
  }

  function snapshot(orderedBalls = null) {
    const inningsSnapshot = {
      1: { ...inningsTotals[1], overs_breakdown: [] },
      2: { ...inningsTotals[2], overs_breakdown: [] },
    };

    const overTotals = [...overMap.values()]
      .sort((a, b) => a.innings - b.innings || a.over_number - b.over_number)
      .map((over) => {
        const completed = {
          ...over,
          is_complete: over.legal_balls >= BALLS_PER_OVER,
          bucket: getPredictionBucket(over.total_runs),
        };
        inningsSnapshot[over.innings].overs_breakdown.push(completed);
        return completed;
      });

    for (const inningsNumber of [1, 2]) {
      const summary = inningsSnapshot[inningsNumber];
      summary.overs = formatOvers(summary.legal_balls);
      summary.run_rate = calculateRunRate(summary.total_runs, summary.legal_balls);
    }

    const nextPosition = getNextPosition(lastBall);

    const result = {
      runs: totalBatRuns,
      extras: totalExtras,
      total_runs: totalRuns,
      wickets: totalWickets,
      legal_balls: totalLegalBalls,
      total_deliveries: totalDeliveries,
      overs: formatOvers(totalLegalBalls),
      run_rate: calculateRunRate(totalRuns, totalLegalBalls),
      last_seq: lastBall ? lastBall.seq : 0,
      current_innings: lastBall ? lastBall.innings : DEFAULT_INNINGS,
      current_over: nextPosition.over_number,
      current_ball: nextPosition.ball_number,
      innings: inningsSnapshot,
      over_totals: overTotals,
      ...(maxOvers === T20_OVERS ? { max_overs: T20_OVERS } : {}),
    };

    if (orderedBalls !== null) {
      result.ordered_balls = orderedBalls;
    }

    return result;
  }

  return { addBall, snapshot };
}

function sortBallsChronologically(balls) {
  if (!Array.isArray(balls)) {
    throw new TypeError('balls must be an array');
  }
  return [...balls].sort((a, b) => {
    if (!a || !b) return 0;
    return a.seq - b.seq;
  });
}

/**
 * Pure score calculator deriving match totals, innings breakdowns, over totals,
 * prediction buckets, and next delivery coordinates from persisted ball records.
 * Sorts a shallow copy chronologically by `seq` without mutating the input array.
 */
export function computeScore(balls = [], maxOvers = balls[0]?.max_overs ?? null) {
  const orderedBalls = sortBallsChronologically(balls);
  const accumulator = createScoreAccumulator(maxOvers);

  for (const ball of orderedBalls) {
    accumulator.addBall(ball);
  }

  return accumulator.snapshot(orderedBalls);
}

/**
 * Computes cumulative score snapshots for every ball with `seq > sinceSeq` in a
 * single chronological pass, reusing the exact same accumulator as computeScore().
 * Omits `ordered_balls` inside each snapshot to prevent O(N^2) payload growth on replay.
 */
export function computeScoreSnapshots(balls = [], sinceSeq = 0) {
  if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) {
    throw new TypeError('sinceSeq must be a non-negative safe integer');
  }

  const orderedBalls = sortBallsChronologically(balls);
  const accumulator = createScoreAccumulator(orderedBalls[0]?.max_overs);
  const snapshots = [];

  for (const ball of orderedBalls) {
    accumulator.addBall(ball);
    if (ball.seq > sinceSeq) {
      snapshots.push({
        ball,
        score: accumulator.snapshot(null),
      });
    }
  }

  return snapshots;
}
