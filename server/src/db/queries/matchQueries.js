import { AppError } from '../../utils/errors.js';
import { DEMO_FIXTURE_COUNT } from '../../domain/demoLeague.js';
import {
  assertValidEventType,
  deriveMatchInningsState,
  getNextDeliveryPosition,
  T20_OVERS,
} from '../../domain/cricketRules.js';

export const ALLOWED_MATCH_STATUSES = Object.freeze([
  'scheduled',
  'live',
  'completed',
  'abandoned',
]);

const ALLOWED_MATCH_STATUS_SET = new Set(ALLOWED_MATCH_STATUSES);
const TERMINAL_MATCH_STATUS_SET = new Set(['completed', 'abandoned']);
const MAX_SMALLINT = 32767;
const MAX_COMMENTARY_LENGTH = 500;

const MATCH_COLUMNS = 'id, title, status, created_at, round_number, max_overs, fixture_index';
const BALL_COLUMNS =
  'id, match_id, seq, innings, over_number, ball_number, runs, extras, total_runs, event_type, commentary, created_at, round_number, commentary_source, max_overs, fixture_index';

const FIND_MATCH_BY_ID_SQL = `
  SELECT ${MATCH_COLUMNS}
  FROM matches
  WHERE id = $1
  LIMIT 1
`;

const LIST_MATCHES_SQL = `
  SELECT ${MATCH_COLUMNS}
  FROM matches
  ORDER BY created_at DESC, id ASC
`;

const UPDATE_MATCH_STATUS_SQL = `
  UPDATE matches
  SET status = $2
  WHERE id = $1
  RETURNING ${MATCH_COLUMNS}
`;

const LOCK_MATCH_FOR_UPDATE_SQL = `
  SELECT id, status, round_number, max_overs, fixture_index
  FROM matches
  WHERE id = $1
  FOR UPDATE
`;

const GET_LATEST_BALL_SQL = `
  SELECT ${BALL_COLUMNS}
  FROM balls
  WHERE match_id = $1
  ORDER BY seq DESC
  LIMIT 1
`;

const GET_BALLS_FOR_MATCH_SQL = `
  SELECT ${BALL_COLUMNS}
  FROM balls
  WHERE match_id = $1
  ORDER BY seq ASC
`;

const GET_BALLS_AFTER_SEQ_SQL = `
  SELECT ${BALL_COLUMNS}
  FROM balls
  WHERE match_id = $1 AND seq > $2
  ORDER BY seq ASC
`;

const GET_BALL_STATE_ROWS_SQL = `
  SELECT seq, innings, over_number, ball_number, runs, extras, total_runs, event_type
  FROM balls
  WHERE match_id = $1
  ORDER BY seq ASC
`;

const GET_ROUND_BALLS_SQL = `
  SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND round_number = $2 ORDER BY seq ASC
`;
const GET_ROUND_STATE_SQL = `
  SELECT seq, innings, over_number, ball_number, runs, extras, total_runs, event_type
  FROM balls WHERE match_id = $1 AND round_number = $2 ORDER BY seq ASC
`;
const GET_REPLAY_WINDOW_SQL = `
  SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1
  AND round_number >= COALESCE(
    (SELECT round_number FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT 1),
    (SELECT round_number FROM matches WHERE id = $1)
  ) ORDER BY seq ASC
`;

const INSERT_BALL_SQL = `
  INSERT INTO balls (
    match_id,
    seq,
    innings,
    over_number,
    ball_number,
    runs,
    extras,
    total_runs,
    event_type,
    commentary, round_number, max_overs, fixture_index
  )
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
  RETURNING ${BALL_COLUMNS}
`;

function validateMatchId(matchId) {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw AppError.badRequest('Match ID must be a non-empty string');
  }
  return matchId.trim();
}

function validateSinceSeq(sinceSeq) {
  if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) {
    throw AppError.badRequest('since must be a non-negative safe integer');
  }
  return sinceSeq;
}

function validateMatchStatus(status) {
  if (typeof status !== 'string' || !ALLOWED_MATCH_STATUS_SET.has(status)) {
    throw AppError.badRequest(`Invalid match status: ${String(status)}`);
  }
  return status;
}

function validateNonNegativeSmallInt(value, fieldName) {
  const resolved = value === undefined ? 0 : value;
  if (!Number.isInteger(resolved) || resolved < 0 || resolved > MAX_SMALLINT) {
    throw AppError.badRequest(`${fieldName} must be an integer between 0 and ${MAX_SMALLINT}`);
  }
  return resolved;
}

function validateCommentary(commentary) {
  if (commentary === undefined || commentary === null) {
    return null;
  }
  if (typeof commentary !== 'string') {
    throw AppError.badRequest('commentary must be a string or null');
  }
  const trimmed = commentary.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > MAX_COMMENTARY_LENGTH) {
    throw AppError.badRequest(`commentary must be at most ${MAX_COMMENTARY_LENGTH} characters`);
  }
  return trimmed;
}

/**
 * Validates only the allowed delivery attributes and ignores any caller-supplied
 * seq, innings, over_number, ball_number, match_id, or total_runs.
 */
function validateDeliveryInput(delivery) {
  if (!delivery || typeof delivery !== 'object' || Array.isArray(delivery)) {
    throw AppError.badRequest('Delivery input must be an object');
  }

  let eventType;
  try {
    eventType = assertValidEventType(delivery.event_type);
  } catch (err) {
    throw AppError.badRequest(err.message);
  }

  const runs = validateNonNegativeSmallInt(delivery.runs, 'runs');
  const extras = validateNonNegativeSmallInt(delivery.extras, 'extras');
  const totalRuns = runs + extras;

  if (totalRuns > MAX_SMALLINT) {
    throw AppError.badRequest(`total_runs must not exceed ${MAX_SMALLINT}`);
  }

  const commentary = validateCommentary(delivery.commentary);

  return {
    event_type: eventType,
    runs,
    extras,
    total_runs: totalRuns,
    commentary,
  };
}

/**
 * Creates parameterized PostgreSQL query functions for matches and balls.
 * Never publishes realtime events — callers emit after transaction commit.
 */
export function createMatchQueries({ db } = {}) {
  if (!db || typeof db.query !== 'function' || typeof db.connect !== 'function') {
    throw new TypeError('Database pool with query and connect methods is required');
  }

  async function findMatchById(matchId) {
    const id = validateMatchId(matchId);
    const result = await db.query(FIND_MATCH_BY_ID_SQL, [id]);
    return result?.rows?.[0] || null;
  }

  async function listMatches() {
    const result = await db.query(LIST_MATCHES_SQL, []);
    return result?.rows || [];
  }

  async function updateMatchStatus(matchId, status) {
    const id = validateMatchId(matchId);
    const validStatus = validateMatchStatus(status);
    const result = await db.query(UPDATE_MATCH_STATUS_SQL, [id, validStatus]);
    return result?.rows?.[0] || null;
  }

  async function getLatestBallForMatch(matchId) {
    const id = validateMatchId(matchId);
    const result = await db.query(GET_LATEST_BALL_SQL, [id]);
    return result?.rows?.[0] || null;
  }

  async function getBallsForMatch(matchId) {
    const id = validateMatchId(matchId);
    const result = await db.query(GET_BALLS_FOR_MATCH_SQL, [id]);
    return result?.rows || [];
  }

  async function getBallsAfterSeq(matchId, sinceSeq = 0) {
    const id = validateMatchId(matchId);
    const seq = validateSinceSeq(sinceSeq);
    const result = await db.query(GET_BALLS_AFTER_SEQ_SQL, [id, seq]);
    return result?.rows || [];
  }

  async function getRoundBalls(matchId, roundNumber) {
    const result = await db.query(GET_ROUND_BALLS_SQL, [validateMatchId(matchId), roundNumber]);
    return result?.rows || [];
  }

  async function getLastSeqBeforeRound(matchId, roundNumber) {
    const result = await db.query('SELECT seq FROM balls WHERE match_id = $1 AND round_number < $2 ORDER BY seq DESC LIMIT 1', [validateMatchId(matchId), roundNumber]);
    return result.rows[0]?.seq ?? 0;
  }

  async function getReplayWindow(matchId, sinceSeq) {
    const result = await db.query(GET_REPLAY_WINDOW_SQL, [validateMatchId(matchId), validateSinceSeq(sinceSeq)]);
    return result?.rows || [];
  }

  // Only the perpetual demo can reopen after a natural completion.
  // Parent-row UPDATE serializes against ball insertion and prediction submission.
  async function restartDemoRound() {
    const result = await db.query(`
      UPDATE matches SET status = 'live', round_number = round_number + 1, max_overs = ${T20_OVERS},
        fixture_index = (fixture_index + 1) % ${DEMO_FIXTURE_COUNT}
      WHERE id = 'demo' AND status = 'completed' RETURNING ${MATCH_COLUMNS}
    `);
    return result?.rows?.[0] || null;
  }

  async function updateBallCommentary(matchId, seq, commentary, source) {
    const result = await db.query(`
      UPDATE balls SET commentary = $3, commentary_source = $4
      WHERE match_id = $1 AND seq = $2 AND commentary_source = 'fallback'
      RETURNING ${BALL_COLUMNS}
    `, [validateMatchId(matchId), validateSinceSeq(seq), validateCommentary(commentary), source]);
    return result?.rows?.[0] || null;
  }

  /**
   * Inserts a ball inside a PostgreSQL transaction serialized per match via
   * SELECT ... FROM matches WHERE id = $1 FOR UPDATE.
   * Always computes seq, innings, over_number, ball_number, and total_runs server-side.
   */
  async function insertBallTx(matchId, delivery) {
    const id = validateMatchId(matchId);
    const validated = validateDeliveryInput(delivery);

    const client = await db.connect();
    let inTransaction = false;

    try {
      await client.query('BEGIN');
      inTransaction = true;

      const matchResult = await client.query(LOCK_MATCH_FOR_UPDATE_SQL, [id]);
      const match = matchResult?.rows?.[0];
      if (!match) {
        throw AppError.notFound(`Match not found: ${id}`);
      }

      if (TERMINAL_MATCH_STATUS_SET.has(match.status)) {
        throw AppError.conflict(`Cannot record ball because match is ${match.status}`);
      }

      const round = match.round_number ?? 1;
      const ballsResult = match.round_number === undefined
        ? await client.query(GET_BALL_STATE_ROWS_SQL, [id])
        : await client.query(GET_ROUND_STATE_SQL, [id, round]);
      const existingBalls = ballsResult?.rows || [];
      const nextPosition = getNextDeliveryPosition(existingBalls, match.max_overs ?? null);

      if (!nextPosition) {
        throw AppError.conflict('Cannot record ball because match is already completed');
      }

      // Sequence is global for the public match ID, including across round boundaries.
      // The first delivery of a new round must not restart seq at 1.
      if (existingBalls.length === 0 && round > 1) {
        const latest = await client.query(GET_LATEST_BALL_SQL, [id]);
        nextPosition.seq = (latest.rows[0]?.seq ?? 0) + 1;
      }
      const insertResult = await client.query(INSERT_BALL_SQL, [
        id,
        nextPosition.seq,
        nextPosition.innings,
        nextPosition.over_number,
        nextPosition.ball_number,
        validated.runs,
        validated.extras,
        validated.total_runs,
        validated.event_type,
        validated.commentary,
        round,
        match.max_overs ?? null,
        match.fixture_index ?? 0,
      ]);

      const insertedBall = insertResult?.rows?.[0];
      if (!insertedBall) {
        throw new AppError(500, 'INTERNAL_ERROR', 'Unable to persist ball');
      }

      const postInsertState = deriveMatchInningsState([...existingBalls, insertedBall], match.max_overs ?? null);
      if (postInsertState.isMatchComplete && match.status !== 'completed') {
        await client.query(UPDATE_MATCH_STATUS_SQL, [id, 'completed']);
      }

      await client.query('COMMIT');
      inTransaction = false;
      return insertedBall;
    } catch (err) {
      if (inTransaction) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the original failure rather than masking it with a rollback error.
        }
      }

      if (err instanceof AppError) {
        throw err;
      }
      if (err?.code === '23505') {
        throw AppError.conflict('Ball sequence conflict for match');
      }
      if (err?.code === '23503') {
        throw AppError.notFound(`Match not found: ${id}`);
      }
      if (err?.code === '23514') {
        throw AppError.badRequest('Ball data violates a database constraint');
      }
      throw new AppError(500, 'INTERNAL_ERROR', 'Unable to persist ball');
    } finally {
      client.release();
    }
  }

  return {
    findMatchById,
    listMatches,
    updateMatchStatus,
    getLatestBallForMatch,
    getBallsForMatch,
    getBallsAfterSeq,
    insertBallTx,
    getRoundBalls,
    getLastSeqBeforeRound,
    getReplayWindow,
    restartDemoRound,
    updateBallCommentary,
  };
}
