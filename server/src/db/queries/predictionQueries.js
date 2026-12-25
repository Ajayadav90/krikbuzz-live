import { AppError } from '../../utils/errors.js';
import {
  MAX_WICKETS_PER_INNINGS,
  PREDICTION_BUCKETS,
  deriveMatchInningsState,
} from '../../domain/cricketRules.js';

const VALID_INNINGS_SET = new Set([1, 2]);
const VALID_BUCKET_SET = new Set(Object.values(PREDICTION_BUCKETS));
const TERMINAL_MATCH_STATUS_SET = new Set(['completed', 'abandoned']);
const MAX_SMALLINT = 32767;

const PREDICTION_COLUMNS =
  'id, match_id, user_id, innings, over_number, bucket, points, scored_at, actual_runs, actual_bucket, created_at, round_number';

const LOCK_MATCH_FOR_UPDATE_SQL = `
  SELECT id, status, round_number
  FROM matches
  WHERE id = $1
  FOR UPDATE
`;

const GET_BALL_STATE_ROWS_SQL = `
  SELECT seq, innings, over_number, ball_number, runs, extras, total_runs, event_type
  FROM balls
  WHERE match_id = $1 AND round_number = (SELECT round_number FROM matches WHERE id = $1)
  ORDER BY seq ASC
`;

const INSERT_PREDICTION_SQL = `
  INSERT INTO predictions (user_id, match_id, innings, over_number, bucket, round_number)
  VALUES ($1, $2, $3, $4, $5, (SELECT round_number FROM matches WHERE id = $2))
  RETURNING ${PREDICTION_COLUMNS}
`;

const GET_USER_PREDICTIONS_SQL = `
  SELECT ${PREDICTION_COLUMNS}
  FROM predictions
  WHERE match_id = $1 AND user_id = $2 AND round_number = (SELECT round_number FROM matches WHERE id = $1)
  ORDER BY innings ASC, over_number ASC, created_at ASC
`;

const GET_LEADERBOARD_SQL = `
  SELECT
    u.id AS user_id,
    u.name,
    COALESCE(SUM(p.points), 0)::int AS total_points,
    COUNT(p.id)::int AS predictions_count,
    COUNT(p.id) FILTER (WHERE p.scored_at IS NOT NULL)::int AS scored_count,
    COUNT(p.id) FILTER (WHERE p.points = 10)::int AS exact_hits,
    DENSE_RANK() OVER (
      ORDER BY COALESCE(SUM(p.points), 0) DESC
    )::int AS rank
  FROM predictions p
  JOIN users u ON u.id = p.user_id
  WHERE p.match_id = $1
  GROUP BY u.id, u.name
  ORDER BY total_points DESC, exact_hits DESC, u.name ASC, u.id ASC
`;

const SETTLE_OVER_PREDICTIONS_SQL = `
  UPDATE predictions
  SET points = CASE
        WHEN bucket = $4 THEN 10
        WHEN (bucket = '0-5' AND $4 = '6-10')
          OR (bucket = '6-10' AND $4 IN ('0-5', '11+'))
          OR (bucket = '11+' AND $4 = '6-10') THEN 3
        ELSE 0
      END,
      actual_runs = $5,
      actual_bucket = $4,
      scored_at = NOW()
  WHERE match_id = $1
    AND innings = $2
    AND over_number = $3
    AND round_number = (SELECT round_number FROM matches WHERE id = $1)
    AND scored_at IS NULL
  RETURNING ${PREDICTION_COLUMNS}
`;

function validateNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw AppError.badRequest(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function validateInnings(innings) {
  if (!VALID_INNINGS_SET.has(innings)) {
    throw AppError.badRequest('innings must be 1 or 2');
  }
  return innings;
}

function validateOverNumber(overNumber) {
  if (!Number.isInteger(overNumber) || overNumber < 0 || overNumber > MAX_SMALLINT) {
    throw AppError.badRequest(`over must be an integer between 0 and ${MAX_SMALLINT}`);
  }
  return overNumber;
}

function validateBucket(bucket) {
  if (typeof bucket !== 'string' || !VALID_BUCKET_SET.has(bucket)) {
    throw AppError.badRequest("bucket must be one of '0-5', '6-10', '11+'");
  }
  return bucket;
}

/**
 * Creates parameterized PostgreSQL query functions for predictions and leaderboards.
 * createPredictionTx locks the exact same parent matches row (FOR UPDATE) as
 * matchQueries.insertBallTx, guaranteeing race-free prediction locking per match.
 */
export function createPredictionQueries({ db } = {}) {
  if (!db || typeof db.query !== 'function' || typeof db.connect !== 'function') {
    throw new TypeError('Database pool with query and connect methods is required');
  }

  async function createPredictionTx({ matchId, userId, innings, over, bucket }) {
    const validMatchId = validateNonEmptyString(matchId, 'matchId');
    const validUserId = validateNonEmptyString(userId, 'userId');
    const validInnings = validateInnings(innings);
    const validOver = validateOverNumber(over);
    const validBucket = validateBucket(bucket);

    const client = await db.connect();
    let inTransaction = false;

    try {
      await client.query('BEGIN');
      inTransaction = true;

      // Lock order matches matchQueries.insertBallTx(): parent matches row FOR UPDATE first.
      const matchResult = await client.query(LOCK_MATCH_FOR_UPDATE_SQL, [validMatchId]);
      const match = matchResult?.rows?.[0];
      if (!match) {
        throw AppError.notFound(`Match not found: ${validMatchId}`);
      }

      if (TERMINAL_MATCH_STATUS_SET.has(match.status)) {
        throw AppError.conflict(`Predictions are closed for ${match.status} match`);
      }

      const ballsResult = await client.query(GET_BALL_STATE_ROWS_SQL, [validMatchId]);
      const matchBalls = ballsResult?.rows || [];
      const inningsState = deriveMatchInningsState(matchBalls);

      if (inningsState.isMatchComplete) {
        throw AppError.conflict('Predictions are closed because this match is completed');
      }

      if (validInnings !== inningsState.activeInnings) {
        if (validInnings === 2 && inningsState.activeInnings === 1) {
          throw AppError.conflict(
            'Predictions for innings 2 are not open until innings 1 ends'
          );
        }
        throw AppError.conflict(
          'Predictions are closed because innings 1 has ended'
        );
      }

      const targetInningsSummary = validInnings === 1 ? inningsState.inn1 : inningsState.inn2;
      if (targetInningsSummary.wickets >= MAX_WICKETS_PER_INNINGS) {
        throw AppError.conflict('Predictions are closed because this innings is all out');
      }

      const overAlreadyStarted = matchBalls.some(
        (b) => b.innings === validInnings && b.over_number === validOver
      );
      if (overAlreadyStarted || validOver < inningsState.nextEligibleOver) {
        throw AppError.conflict(
          'Predictions are locked because this over has already started or passed'
        );
      }

      if (validOver > inningsState.nextEligibleOver) {
        throw AppError.conflict(
          'Predictions are only allowed for the next eligible over'
        );
      }

      const insertResult = await client.query(INSERT_PREDICTION_SQL, [
        validUserId,
        validMatchId,
        validInnings,
        validOver,
        validBucket,
      ]);

      const prediction = insertResult?.rows?.[0];
      if (!prediction) {
        throw new AppError(500, 'INTERNAL_ERROR', 'Unable to save prediction');
      }

      await client.query('COMMIT');
      inTransaction = false;
      return prediction;
    } catch (err) {
      if (inTransaction) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve original error rather than masking it with rollback failure.
        }
      }

      if (err instanceof AppError) {
        throw err;
      }
      if (err?.code === '23505') {
        throw AppError.conflict('Prediction already submitted for this over');
      }
      if (err?.code === '23503') {
        throw AppError.notFound(`Match not found: ${validMatchId}`);
      }
      if (err?.code === '23514') {
        throw AppError.badRequest('Prediction violates a database constraint');
      }
      throw new AppError(500, 'INTERNAL_ERROR', 'Unable to save prediction');
    } finally {
      client.release();
    }
  }

  async function getUserPredictionsForMatch(matchId, userId) {
    const validMatchId = validateNonEmptyString(matchId, 'matchId');
    const validUserId = validateNonEmptyString(userId, 'userId');
    const result = await db.query(GET_USER_PREDICTIONS_SQL, [validMatchId, validUserId]);
    return result?.rows || [];
  }

  async function getLeaderboardForMatch(matchId) {
    const validMatchId = validateNonEmptyString(matchId, 'matchId');
    const result = await db.query(GET_LEADERBOARD_SQL, [validMatchId]);
    return result?.rows || [];
  }

  async function settleOverPredictions({ matchId, innings, overNumber, actualBucket, actualRuns }) {
    const validMatchId = validateNonEmptyString(matchId, 'matchId');
    const validInnings = validateInnings(innings);
    const validOver = validateOverNumber(overNumber);
    const validBucket = validateBucket(actualBucket);
    if (!Number.isInteger(actualRuns) || actualRuns < 0 || actualRuns > MAX_SMALLINT) {
      throw AppError.badRequest(`actualRuns must be an integer between 0 and ${MAX_SMALLINT}`);
    }

    const result = await db.query(SETTLE_OVER_PREDICTIONS_SQL, [
      validMatchId,
      validInnings,
      validOver,
      validBucket,
      actualRuns,
    ]);
    return result?.rows || [];
  }

  return {
    createPredictionTx,
    getUserPredictionsForMatch,
    getLeaderboardForMatch,
    settleOverPredictions,
  };
}
