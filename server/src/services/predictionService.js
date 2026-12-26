import { AppError } from '../utils/errors.js';
import {
  PREDICTION_BUCKETS,
  getPredictionBucket,
} from '../domain/cricketRules.js';
import { createMatchQueries } from '../db/queries/matchQueries.js';
import { createPredictionQueries } from '../db/queries/predictionQueries.js';

export const PREDICTION_BUCKET_ORDER = Object.freeze([
  PREDICTION_BUCKETS.LOW,
  PREDICTION_BUCKETS.MEDIUM,
  PREDICTION_BUCKETS.HIGH,
]);

/**
 * Pure prediction scoring rule:
 * - Exact bucket match: 10 points
 * - Adjacent bucket match: 3 points
 * - Opposite bucket (non-adjacent): 0 points
 */
export function scorePrediction(predictedBucket, actualBucket) {
  const predictedIdx = PREDICTION_BUCKET_ORDER.indexOf(predictedBucket);
  const actualIdx = PREDICTION_BUCKET_ORDER.indexOf(actualBucket);

  if (predictedIdx === -1) {
    throw new TypeError(`Invalid predicted bucket: ${String(predictedBucket)}`);
  }
  if (actualIdx === -1) {
    throw new TypeError(`Invalid actual bucket: ${String(actualBucket)}`);
  }

  const distance = Math.abs(predictedIdx - actualIdx);
  if (distance === 0) return 10;
  if (distance === 1) return 3;
  return 0;
}

function validateMatchId(matchId) {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw AppError.badRequest('Match ID must be a non-empty string');
  }
  return matchId.trim();
}

async function runQuerySafely(operation, fallbackMessage) {
  try {
    return await operation();
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(500, 'INTERNAL_ERROR', fallbackMessage);
  }
}

/**
 * Creates the prediction & leaderboard service reusing cricketRules and
 * race-safe prediction queries. Independent of Express/HTTP concerns.
 */
export function createPredictionService({
  db,
  predictionQueries = null,
  matchQueries = null,
} = {}) {
  const predQueries = predictionQueries ?? createPredictionQueries({ db });
  const mQueries = matchQueries ?? createMatchQueries({ db });

  async function ensureMatchExists(matchId) {
    const id = validateMatchId(matchId);
    const match = await runQuerySafely(
      () => mQueries.findMatchById(id),
      'Unable to load match'
    );
    if (!match) {
      throw AppError.notFound(`Match not found: ${id}`);
    }
    return match;
  }

  async function submitPrediction({ matchId, userId, innings, over, bucket }) {
    return runQuerySafely(
      () =>
        predQueries.createPredictionTx({
          matchId,
          userId,
          innings,
          over,
          bucket,
        }),
      'Unable to save prediction'
    );
  }

  async function getUserPredictions({ matchId, userId }) {
    const match = await ensureMatchExists(matchId);
    const predictions = await runQuerySafely(
      () => predQueries.getUserPredictionsForMatch(match.id, userId),
      'Unable to load predictions'
    );
    return {
      matchId: match.id,
      predictions,
    };
  }

  async function submitEventPrediction(input) {
    return runQuerySafely(() => predQueries.createEventPredictionTx(input), 'Unable to save event prediction');
  }

  async function getUserEventPredictions({ matchId, userId }) {
    const match = await ensureMatchExists(matchId);
    const predictions = await runQuerySafely(
      () => predQueries.getUserEventPredictionsForMatch(match.id, userId),
      'Unable to load event predictions'
    );
    return { matchId: match.id, predictions };
  }

  async function settleCompletedEventOver(input) {
    return runQuerySafely(() => predQueries.settleEventPredictions(input), 'Unable to settle event predictions');
  }

  async function submitCombinedPrediction(input) {
    return runQuerySafely(() => predQueries.createCombinedPredictionTx(input), 'Unable to save combined prediction');
  }

  async function getUserCombinedPredictions({ matchId, userId }) {
    const match = await ensureMatchExists(matchId);
    const history = await runQuerySafely(
      () => predQueries.getUserCombinedPredictionsForMatch(match.id, userId),
      'Unable to load combined predictions'
    );
    return { matchId: match.id, roundNumber: history.round_number, predictions: history.predictions, eventPredictions: history.event_predictions };
  }

  async function getCombinedLeaderboard(matchId) {
    const match = await ensureMatchExists(matchId);
    const leaderboard = await runQuerySafely(
      () => predQueries.getCombinedLeaderboardForMatch(match.id),
      'Unable to load combined leaderboard'
    );
    return { matchId: match.id, leaderboard };
  }

  async function getLeaderboard(matchId) {
    const match = await ensureMatchExists(matchId);
    const leaderboard = await runQuerySafely(
      () => predQueries.getLeaderboardForMatch(match.id),
      'Unable to load leaderboard'
    );
    return {
      matchId: match.id,
      leaderboard,
    };
  }

  /**
   * Idempotently scores all unscored predictions (scored_at IS NULL) for a completed over.
   * Reuses cricketRules.getPredictionBucket() so bucket boundaries stay single-sourced.
   */
  async function settleCompletedOver({ matchId, innings, over_number: overNumber, total_runs: totalRuns }) {
    const id = validateMatchId(matchId);
    let actualBucket;
    try {
      actualBucket = getPredictionBucket(totalRuns);
    } catch (err) {
      throw AppError.badRequest(err.message);
    }

    const scored = await runQuerySafely(
      () =>
        predQueries.settleOverPredictions({
          matchId: id,
          innings,
          overNumber,
          actualBucket,
          actualRuns: totalRuns,
        }),
      'Unable to settle predictions'
    );

    return {
      matchId: id,
      innings,
      over: overNumber,
      actual_runs: totalRuns,
      actual_bucket: actualBucket,
      scored,
    };
  }

  return {
    submitPrediction,
    submitEventPrediction,
    submitCombinedPrediction,
    getUserCombinedPredictions,
    getCombinedLeaderboard,
    getUserEventPredictions,
    settleCompletedEventOver,
    getUserPredictions,
    getLeaderboard,
    settleCompletedOver,
  };
}
