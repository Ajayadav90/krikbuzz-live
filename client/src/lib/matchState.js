export const MAX_WICKETS_PER_INNINGS = 10;

function inningsEnded(innings, maxOvers) {
  return innings?.wickets >= MAX_WICKETS_PER_INNINGS ||
    (maxOvers === 20 && Number.isInteger(innings?.legal_balls) && innings.legal_balls >= maxOvers * 6);
}

/**
 * Derives the active-innings display model from the authoritative backend
 * `score` snapshot without altering cumulative backend response fields.
 */
export function getInningsViewModel(score) {
  if (!score || typeof score !== 'object') {
    return null;
  }

  const currentInnings = score.current_innings === 2 ? 2 : 1;
  const inn1 = score.innings?.[1] ?? null;
  const inn2 = score.innings?.[2] ?? null;

  const inn1Runs = Number.isInteger(inn1?.total_runs) ? inn1.total_runs : null;
  const maxOvers = score.max_overs === 20 ? 20 : null;
  const inn1Ended = inningsEnded(inn1, maxOvers);
  const inn2Runs = Number.isInteger(inn2?.total_runs) ? inn2.total_runs : 0;
  const inn2Wickets = Number.isInteger(inn2?.wickets) ? inn2.wickets : 0;
  const inn2Deliveries = Number.isInteger(inn2?.total_deliveries)
    ? inn2.total_deliveries
    : 0;

  const isInningsBreak =
    currentInnings === 1 &&
    inn1Ended &&
    inn2Deliveries === 0;

  const target =
    (inn1Ended ||
      inn2Deliveries > 0 ||
      currentInnings === 2) &&
    inn1Runs !== null
      ? inn1Runs + 1
      : null;

  const targetReached =
    target !== null && inn2Deliveries > 0 && inn2Runs >= target;
  const inn2AllOut =
    inn2Deliveries > 0 && inn2Wickets >= MAX_WICKETS_PER_INNINGS;
  const inn2OversExhausted = maxOvers !== null && inn2Deliveries > 0 && inn2?.legal_balls >= maxOvers * 6;
  const isMatchComplete = targetReached || inn2AllOut || inn2OversExhausted;
  const completionReason = targetReached
    ? 'target_reached'
    : inn2AllOut
      ? 'all_out'
      : inn2OversExhausted ? 'overs_exhausted' : null;

  const inningsSlice = score.innings?.[currentInnings];
  const activeScore =
    inningsSlice &&
    Number.isInteger(inningsSlice.total_runs) &&
    Number.isInteger(inningsSlice.wickets) &&
    typeof inningsSlice.overs === 'string'
      ? {
          total_runs: inningsSlice.total_runs,
          wickets: inningsSlice.wickets,
          overs: inningsSlice.overs,
          run_rate: inningsSlice.run_rate ?? 0,
          extras: Number.isInteger(inningsSlice.extras)
            ? inningsSlice.extras
            : null,
        }
      : {
          total_runs: score.total_runs,
          wickets: score.wickets,
          overs: score.overs,
          run_rate: score.run_rate ?? 0,
          extras: Number.isInteger(score.extras) ? score.extras : null,
        };

  return {
    currentInnings,
    activeScore,
    isInningsBreak,
    isMatchComplete,
    completionReason,
    target,
    inn1,
    inn2,
    maxOvers,
  };
}

/**
 * Pure prediction eligibility helper matching backend `deriveMatchInningsState()`
 * and `predictionQueries.createPredictionTx()` exactly:
 * - No balls + connected + no score: `{ innings: 1, over: 0 }`.
 * - First-innings completion: innings 2, over 0.
 * - During either innings: the next unstarted over, unless the T20 limit is reached.
 * - Match completion: null.
 */
export function getNextEligibleTarget({ status, score, balls }) {
  const latestBall = Array.isArray(balls) && balls.length > 0 ? balls[0] : null;

  if (latestBall) {
    const innings = latestBall.innings;
    if (innings !== 1 && innings !== 2) {
      return null;
    }

    const model = getInningsViewModel(score);
    if (model?.isMatchComplete) return null;
    if (innings === 1 && model?.isInningsBreak) return { innings: 2, over: 0 };
    const nextOver = latestBall.over_number + 1;
    if (model?.maxOvers === 20 && nextOver >= model.maxOvers) {
      return null;
    }
    return { innings, over: nextOver };
  }

  // Only treat innings 1, over 0 as eligible once connected and confirmed 0 deliveries exist.
  if (status === 'connected' && !score) {
    return {
      innings: 1,
      over: 0,
    };
  }

  return null;
}
