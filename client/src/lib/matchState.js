export const MAX_WICKETS_PER_INNINGS = 10;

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
  const inn1Wickets = Number.isInteger(inn1?.wickets) ? inn1.wickets : 0;
  const inn2Runs = Number.isInteger(inn2?.total_runs) ? inn2.total_runs : 0;
  const inn2Wickets = Number.isInteger(inn2?.wickets) ? inn2.wickets : 0;
  const inn2Deliveries = Number.isInteger(inn2?.total_deliveries)
    ? inn2.total_deliveries
    : 0;

  const isInningsBreak =
    currentInnings === 1 &&
    inn1Wickets >= MAX_WICKETS_PER_INNINGS &&
    inn2Deliveries === 0;

  const target =
    (inn1Wickets >= MAX_WICKETS_PER_INNINGS ||
      inn2Deliveries > 0 ||
      currentInnings === 2) &&
    inn1Runs !== null
      ? inn1Runs + 1
      : null;

  const targetReached =
    target !== null && inn2Deliveries > 0 && inn2Runs >= target;
  const inn2AllOut =
    inn2Deliveries > 0 && inn2Wickets >= MAX_WICKETS_PER_INNINGS;
  const isMatchComplete = targetReached || inn2AllOut;
  const completionReason = targetReached
    ? 'target_reached'
    : inn2AllOut
      ? 'all_out'
      : null;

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
  };
}

/**
 * Pure prediction eligibility helper matching backend `deriveMatchInningsState()`
 * and `predictionQueries.createPredictionTx()` exactly:
 * - No balls + connected + no score: `{ innings: 1, over: 0 }`.
 * - Innings 1 with < 10 wickets: `{ innings: 1, over: latestOver + 1 }`.
 * - Innings 1 with 10 wickets and no innings 2 deliveries: `{ innings: 2, over: 0 }` (innings break).
 * - Innings 2 with < 10 wickets and target not reached: `{ innings: 2, over: latestOver + 1 }`.
 * - Innings 2 with 10 wickets or target reached: `null`.
 */
export function getNextEligibleTarget({ status, score, balls }) {
  const latestBall = Array.isArray(balls) && balls.length > 0 ? balls[0] : null;

  if (latestBall) {
    const innings = latestBall.innings;
    if (innings !== 1 && innings !== 2) {
      return null;
    }

    const inn1 = score?.innings?.[1] ?? null;
    const inn2 = score?.innings?.[2] ?? null;
    const inn1Runs = Number.isInteger(inn1?.total_runs) ? inn1.total_runs : null;
    const inn1Wickets = Number.isInteger(inn1?.wickets) ? inn1.wickets : 0;
    const inn2Runs = Number.isInteger(inn2?.total_runs) ? inn2.total_runs : 0;
    const inn2Wickets = Number.isInteger(inn2?.wickets) ? inn2.wickets : 0;
    const inn2Deliveries = Number.isInteger(inn2?.total_deliveries)
      ? inn2.total_deliveries
      : 0;

    if (innings === 1) {
      if (inn1Wickets >= MAX_WICKETS_PER_INNINGS) {
        return inn2Deliveries === 0 ? { innings: 2, over: 0 } : null;
      }
      return {
        innings: 1,
        over: latestBall.over_number + 1,
      };
    }

    if (inn2Wickets >= MAX_WICKETS_PER_INNINGS) {
      return null;
    }
    if (inn1Runs !== null && inn2Runs >= inn1Runs + 1) {
      return null;
    }
    return {
      innings: 2,
      over: latestBall.over_number + 1,
    };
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
