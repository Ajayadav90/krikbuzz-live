import { AppError } from '../utils/errors.js';
import { addDemoPresentation } from '../domain/demoLeague.js';
import { computeScore, computeScoreSnapshots } from '../domain/cricketRules.js';
import {
  ALLOWED_MATCH_STATUSES,
  createMatchQueries,
} from '../db/queries/matchQueries.js';

const ALLOWED_MATCH_STATUS_SET = new Set(ALLOWED_MATCH_STATUSES);

export const ALLOWED_STATUS_TRANSITIONS = Object.freeze({
  scheduled: Object.freeze(['live', 'abandoned']),
  live: Object.freeze(['live', 'completed', 'abandoned']),
  completed: Object.freeze([]),
  abandoned: Object.freeze([]),
});

function validateMatchId(matchId) {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw AppError.badRequest('Match ID must be a non-empty string');
  }
  return matchId.trim();
}

function validateStatus(status) {
  if (typeof status !== 'string' || !ALLOWED_MATCH_STATUS_SET.has(status)) {
    throw AppError.badRequest(`Invalid match status: ${String(status)}`);
  }
  return status;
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
 * Creates the match service orchestrating match lookup, lifecycle transitions,
 * transactional ball persistence, score computation, and post-commit events.
 * Keeps HTTP/Express concerns completely out of this layer.
 */
export function createMatchService({
  db,
  onBallPersisted = () => {},
  matchQueries = null,
  computeScoreFn = computeScore,
  computeScoreSnapshotsFn = computeScoreSnapshots,
  logger = console,
} = {}) {
  if (typeof onBallPersisted !== 'function') {
    throw new TypeError('onBallPersisted must be a function');
  }
  if (typeof computeScoreFn !== 'function') {
    throw new TypeError('computeScoreFn must be a function');
  }
  if (typeof computeScoreSnapshotsFn !== 'function') {
    throw new TypeError('computeScoreSnapshotsFn must be a function');
  }

  const queries = matchQueries ?? createMatchQueries({ db });

  /**
   * Returns a single match by ID or throws 404 NOT_FOUND.
   */
  async function getMatch(matchId) {
    const id = validateMatchId(matchId);
    const match = await runQuerySafely(
      () => queries.findMatchById(id),
      'Unable to load match'
    );

    if (!match) {
      throw AppError.notFound(`Match not found: ${id}`);
    }
    return match;
  }

  /**
   * Lists all available matches.
   */
  async function listMatches() {
    return runQuerySafely(
      () => queries.listMatches(),
      'Unable to list matches'
    );
  }

  /**
   * Returns persisted balls for a match with seq strictly greater than sinceSeq,
   * ordered in ascending sequence order.
   */
  async function getBallsAfterSeq(matchId, sinceSeq = 0) {
    const id = validateMatchId(matchId);
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) {
      throw AppError.badRequest('since must be a non-negative safe integer');
    }
    return runQuerySafely(
      () => queries.getBallsAfterSeq(id, sinceSeq),
      'Unable to load match balls'
    );
  }

  /**
   * Loads committed match history once (single SELECT ... ORDER BY seq ASC snapshot)
   * and returns [{ ball, score }] for all deliveries with seq > sinceSeq, with each
   * score snapshot reflecting the cumulative match state through that ball.
   */
  async function getReplayBallsAfterSeq(matchId, sinceSeq = 0) {
    const id = validateMatchId(matchId);
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) {
      throw AppError.badRequest('since must be a non-negative safe integer');
    }
    const allBalls = await runQuerySafely(
      () => queries.getReplayWindow ? queries.getReplayWindow(id, sinceSeq) : queries.getBallsForMatch(id),
      'Unable to load match balls'
    );
    // Each round is independent for cricket scoring; seq is continuous for replay.
    const results = [];
    function appendGroup(group) {
      if (!group.length) return;
      const first = group[0];
      for (const entry of computeScoreSnapshotsFn(group, sinceSeq)) {
        results.push({ ...entry, score: addDemoPresentation(entry.score, {
          matchId: id, roundNumber: first.round_number ?? 1, fixtureIndex: first.fixture_index,
        }) });
      }
    }
    let group = [];
    for (const ball of allBalls) {
      if (group.length && (group[0].round_number ?? 1) !== (ball.round_number ?? 1)) {
        appendGroup(group);
        group = [];
      }
      group.push(ball);
    }
    appendGroup(group);
    return results;
  }

  /**
   * Loads match metadata and persisted balls, computing the authoritative score
   * via cricketRules.computeScore().
   */
  async function getMatchState(matchId, { includePreviousResult = false } = {}) {
    const match = await getMatch(matchId);
    const balls = await runQuerySafely(
      () => match.round_number !== undefined && queries.getRoundBalls
        ? queries.getRoundBalls(match.id, match.round_number) : queries.getBallsForMatch(match.id),
      'Unable to load match balls'
    );
    const score = addDemoPresentation(computeScoreFn(balls, match.max_overs ?? null), {
      matchId: match.id, roundNumber: match.round_number ?? 1, fixtureIndex: match.fixture_index,
    });
    let previousResult = null;
    // Only the public bootstrap requests the previous round. Normal AI/simulator
    // reads avoid the extra query. New viewers can recover the result after reload.
    if (includePreviousResult && match.id === 'demo' && match.round_number > 1 && queries.getRoundBalls) {
      const previousRound = match.round_number - 1;
      const previousBalls = await runQuerySafely(
        () => queries.getRoundBalls(match.id, previousRound), 'Unable to load previous result'
      );
      if (previousBalls.length) {
        previousResult = addDemoPresentation(computeScoreFn(previousBalls), {
          matchId: match.id, roundNumber: previousRound, fixtureIndex: previousBalls[0].fixture_index ?? 0,
        }).result ?? null;
      }
    }

    return {
      match,
      score,
      balls: score.ordered_balls,
      ...(includePreviousResult ? { previousResult } : {}),
      lastSeq: score.last_seq || (match.round_number > 1 ? await queries.getLastSeqBeforeRound(match.id, match.round_number) : 0),
    };
  }

  /**
   * Transitions a match status according to ALLOWED_STATUS_TRANSITIONS.
   * completed and abandoned are terminal states; live -> live is idempotent.
   */
  async function setMatchStatus(matchId, status) {
    const id = validateMatchId(matchId);
    const nextStatus = validateStatus(status);
    const match = await getMatch(id);

    const allowedNext = ALLOWED_STATUS_TRANSITIONS[match.status] || [];
    if (!allowedNext.includes(nextStatus)) {
      throw AppError.conflict(
        `Cannot transition match status from ${match.status} to ${nextStatus}`
      );
    }

    if (match.status === nextStatus) {
      return match;
    }

    const updated = await runQuerySafely(
      () => queries.updateMatchStatus(match.id, nextStatus),
      'Unable to update match status'
    );

    if (!updated) {
      throw AppError.notFound(`Match not found: ${id}`);
    }
    return updated;
  }

  /**
   * Persists a delivery transactionally via insertBallTx, recomputes score from
   * persisted history, and emits { matchId, ball, score } strictly after commit.
   * Callback failures are caught/logged and never invalidate committed DB writes.
   */
  async function recordBall(matchId, deliveryInput) {
    const id = validateMatchId(matchId);
    const ball = await runQuerySafely(
      () => queries.insertBallTx(id, deliveryInput),
      'Unable to persist ball'
    );

    const balls = await runQuerySafely(
      () => ball.round_number !== undefined && queries.getRoundBalls
        ? queries.getRoundBalls(ball.match_id, ball.round_number) : queries.getBallsForMatch(ball.match_id),
      'Unable to load match balls'
    );
    const score = addDemoPresentation(computeScoreFn(balls), {
      matchId: id, roundNumber: ball.round_number ?? 1, fixtureIndex: ball.fixture_index,
    });
    const event = {
      matchId: ball.match_id,
      ball,
      score,
    };

    try {
      await onBallPersisted(event);
    } catch {
      logger.error(
        `[matchService] onBallPersisted callback failed for match ${ball.match_id} seq ${ball.seq}`
      );
    }

    return { ball, score };
  }

  return {
    getMatch,
    listMatches,
    getBallsAfterSeq,
    getReplayBallsAfterSeq,
    getMatchState,
    setMatchStatus,
    recordBall,
    restartDemoRound: async () => runQuerySafely(() => queries.restartDemoRound(), 'Unable to restart demo'),
  };
}
