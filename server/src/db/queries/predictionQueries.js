import { AppError } from '../../utils/errors.js';
import {
  MAX_WICKETS_PER_INNINGS,
  PREDICTION_BUCKETS,
  PREDICTABLE_EVENTS,
  deriveMatchInningsState,
} from '../../domain/cricketRules.js';

const VALID_INNINGS_SET = new Set([1, 2]);
const VALID_BUCKET_SET = new Set(Object.values(PREDICTION_BUCKETS));
const TERMINAL_MATCH_STATUS_SET = new Set(['completed', 'abandoned']);
const MAX_SMALLINT = 32767;

const PREDICTION_COLUMNS =
  'id, match_id, user_id, innings, over_number, bucket, points, scored_at, actual_runs, actual_bucket, created_at, round_number';

const LOCK_MATCH_FOR_UPDATE_SQL = `
  SELECT id, status, round_number, max_overs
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

const INSERT_EVENT_PREDICTION_SQL = `
  INSERT INTO event_predictions (user_id, match_id, innings, over_number, event_type, round_number)
  VALUES ($1, $2, $3, $4, $5, (SELECT round_number FROM matches WHERE id = $2))
  RETURNING *
`;

const GET_USER_EVENT_PREDICTIONS_SQL = `
  SELECT * FROM event_predictions
  WHERE match_id = $1 AND user_id = $2 AND round_number = (SELECT round_number FROM matches WHERE id = $1)
  ORDER BY innings ASC, over_number ASC
`;

const SETTLE_EVENT_PREDICTIONS_SQL = `
  UPDATE event_predictions ep
  SET points = CASE WHEN EXISTS (
    SELECT 1 FROM balls b
    WHERE b.match_id = ep.match_id AND b.round_number = ep.round_number
      AND b.innings = ep.innings AND b.over_number = ep.over_number
      AND b.event_type = ep.event_type
  ) THEN 5 ELSE 0 END, scored_at = NOW()
  WHERE ep.match_id = $1 AND ep.innings = $2 AND ep.over_number = $3
    AND ep.round_number = $4 AND ep.scored_at IS NULL
  RETURNING ep.id
`;

const GET_USER_PREDICTIONS_SQL = `
  SELECT ${PREDICTION_COLUMNS}
  FROM predictions
  WHERE match_id = $1 AND user_id = $2 AND round_number = (SELECT round_number FROM matches WHERE id = $1)
  ORDER BY innings ASC, over_number ASC, created_at ASC
`;

// One statement reads both personal histories from the same current-round snapshot.
const GET_COMBINED_HISTORY_SQL = `
  SELECT m.round_number,
    COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.innings, p.over_number)
      FROM predictions p WHERE p.match_id = m.id AND p.round_number = m.round_number AND p.user_id = $2), '[]'::jsonb) AS predictions,
    COALESCE((SELECT jsonb_agg(to_jsonb(ep) ORDER BY ep.innings, ep.over_number)
      FROM event_predictions ep WHERE ep.match_id = m.id AND ep.round_number = m.round_number AND ep.user_id = $2), '[]'::jsonb) AS event_predictions
  FROM matches m WHERE m.id = $1
`;

// Aggregate both sources independently before joining users; never multiply points
// by joining multiple prediction rows directly. Like the official board, all demo
// rounds contribute. Users with older event-only picks are also included.
const GET_COMBINED_LEADERBOARD_SQL = `
  WITH totals AS (
    SELECT user_id, SUM(run_points)::int AS run_points,
      SUM(event_points)::int AS event_points
    FROM (
      SELECT user_id, points AS run_points, 0 AS event_points
      FROM predictions WHERE match_id = $1
      UNION ALL
      SELECT user_id, 0 AS run_points, points AS event_points
      FROM event_predictions WHERE match_id = $1
    ) entries GROUP BY user_id
  )
  SELECT u.id AS user_id, u.name, t.run_points, t.event_points,
    t.run_points + t.event_points AS total_points,
    DENSE_RANK() OVER (ORDER BY t.run_points + t.event_points DESC)::int AS rank
  FROM totals t JOIN users u ON u.id = t.user_id
  ORDER BY total_points DESC, u.name ASC, u.id ASC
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

  async function createPredictionTx(input) {
    return createOverPredictionTx(input, 'runs');
  }

  async function createEventPredictionTx(input) {
    return createOverPredictionTx(input, 'event');
  }

  async function createCombinedPredictionTx(input) {
    return createOverPredictionTx(input, 'combined');
  }

  async function createOverPredictionTx({ matchId, userId, innings, over, bucket, event, roundNumber }, mode) {
    const isEvent = mode === 'event';
    const isCombined = mode === 'combined';
    const validMatchId = validateNonEmptyString(matchId, 'matchId');
    const validUserId = validateNonEmptyString(userId, 'userId');
    const validInnings = validateInnings(innings);
    const validOver = validateOverNumber(over);
    if ((isEvent || isCombined) && (!Number.isSafeInteger(roundNumber) || roundNumber < 1 ||
        ((isEvent || event != null) && !PREDICTABLE_EVENTS.includes(event)))) {
      throw AppError.badRequest('Invalid event or round number');
    }
    const validChoice = isEvent ? event : validateBucket(bucket);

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

      if ((isEvent || isCombined) && match.round_number !== roundNumber) {
        throw AppError.conflict('This fixture has ended. Choose a prediction for the current match.');
      }

      if (TERMINAL_MATCH_STATUS_SET.has(match.status)) {
        throw AppError.conflict(`Predictions are closed for ${match.status} match`);
      }

      const ballsResult = await client.query(GET_BALL_STATE_ROWS_SQL, [validMatchId]);
      const matchBalls = ballsResult?.rows || [];
      const inningsState = deriveMatchInningsState(matchBalls, match.max_overs ?? null);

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

      if (inningsState.nextEligibleOver === null) {
        throw AppError.conflict('No further overs are available in this innings');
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

      const insertResult = await client.query(isEvent ? INSERT_EVENT_PREDICTION_SQL : INSERT_PREDICTION_SQL, [
        validUserId,
        validMatchId,
        validInnings,
        validOver,
        validChoice,
      ]);

      const prediction = insertResult?.rows?.[0];
      if (!prediction) {
        throw new AppError(500, 'INTERNAL_ERROR', 'Unable to save prediction');
      }

      // Both picks commit or roll back together under the same match lock.
      let eventPrediction = null;
      if (isCombined && event != null) {
        const eventResult = await client.query(INSERT_EVENT_PREDICTION_SQL, [
          validUserId, validMatchId, validInnings, validOver, event,
        ]);
        eventPrediction = eventResult?.rows?.[0];
        if (!eventPrediction) {
          throw new AppError(500, 'INTERNAL_ERROR', 'Unable to save event prediction');
        }
      }

      await client.query('COMMIT');
      inTransaction = false;
      return isCombined ? { prediction, eventPrediction } : prediction;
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

  async function getUserEventPredictionsForMatch(matchId, userId) {
    const result = await db.query(GET_USER_EVENT_PREDICTIONS_SQL, [
      validateNonEmptyString(matchId, 'matchId'), validateNonEmptyString(userId, 'userId'),
    ]);
    return result?.rows || [];
  }

  async function settleEventPredictions({ matchId, innings, overNumber, roundNumber }) {
    if (!Number.isSafeInteger(roundNumber) || roundNumber < 1) {
      throw AppError.badRequest('Invalid round number');
    }
    const result = await db.query(SETTLE_EVENT_PREDICTIONS_SQL, [
      validateNonEmptyString(matchId, 'matchId'), validateInnings(innings),
      validateOverNumber(overNumber), roundNumber,
    ]);
    return result?.rows || [];
  }

  async function getUserCombinedPredictionsForMatch(matchId, userId) {
    const result = await db.query(GET_COMBINED_HISTORY_SQL, [
      validateNonEmptyString(matchId, 'matchId'), validateNonEmptyString(userId, 'userId'),
    ]);
    return result?.rows?.[0] ?? { predictions: [], event_predictions: [] };
  }

  async function getCombinedLeaderboardForMatch(matchId) {
    const result = await db.query(GET_COMBINED_LEADERBOARD_SQL, [validateNonEmptyString(matchId, 'matchId')]);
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
    createEventPredictionTx,
    createCombinedPredictionTx,
    getUserCombinedPredictionsForMatch,
    getCombinedLeaderboardForMatch,
    getUserEventPredictionsForMatch,
    settleEventPredictions,
    getUserPredictionsForMatch,
    getLeaderboardForMatch,
    settleOverPredictions,
  };
}
