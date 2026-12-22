import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createOverSettlementHandler } from '../../src/services/overSettlementHandler.js';
import { buildLeaderboardMessage } from '../../src/ws/wsProtocol.js';
import { getPredictionBucket } from '../../src/domain/cricketRules.js';

function createSilentLogger() {
  const errors = [];
  return {
    errors,
    error(msg) {
      errors.push(msg);
    },
  };
}

function makeEvent({
  matchId = 'demo',
  innings = 1,
  overNumber = 0,
  eventType = 'RUN',
  legalBalls = 6,
  totalRuns = 8,
  isComplete = legalBalls >= 6,
} = {}) {
  return {
    matchId,
    ball: {
      seq: legalBalls,
      innings,
      over_number: overNumber,
      ball_number: Math.min(legalBalls, 6),
      event_type: eventType,
    },
    score: {
      over_totals: [
        {
          innings,
          over_number: overNumber,
          total_runs: totalRuns,
          legal_balls: legalBalls,
          is_complete: isComplete,
        },
      ],
    },
  };
}

describe('buildLeaderboardMessage', () => {
  it('constructs exact approved leaderboard event envelope and validates fields', () => {
    const msg = buildLeaderboardMessage({
      matchId: 'demo',
      innings: 1,
      over: 0,
      actualRuns: 8,
      actualBucket: '6-10',
      scoredCount: 3,
      leaderboard: [{ rank: 1, user_id: 'u1', name: 'Virat', total_points: 10 }],
    });

    assert.deepEqual(msg, {
      type: 'leaderboard',
      matchId: 'demo',
      innings: 1,
      over: 0,
      actualRuns: 8,
      actualBucket: '6-10',
      scoredCount: 3,
      leaderboard: [{ rank: 1, user_id: 'u1', name: 'Virat', total_points: 10 }],
    });

    assert.throws(
      () =>
        buildLeaderboardMessage({
          matchId: '',
          innings: 1,
          over: 0,
          actualRuns: 8,
          actualBucket: '6-10',
          scoredCount: 1,
          leaderboard: [],
        }),
      /matchId/
    );
    assert.throws(
      () =>
        buildLeaderboardMessage({
          matchId: 'demo',
          innings: 3,
          over: 0,
          actualRuns: 8,
          actualBucket: '6-10',
          scoredCount: 1,
          leaderboard: [],
        }),
      /innings/
    );
  });
});

describe('createOverSettlementHandler', () => {
  it('validates factory dependencies', () => {
    assert.throws(() => createOverSettlementHandler({}), /settleCompletedOver and getLeaderboard/);
    assert.throws(
      () =>
        createOverSettlementHandler({
          predictionService: { settleCompletedOver() {}, getLeaderboard() {} },
          broadcastEvent: 'nope',
        }),
      /broadcastEvent must be a function/
    );
  });

  it('ignores incomplete overs (< 6 legal balls) and illegal deliveries (WIDE/NO_BALL)', async () => {
    let settleCalls = 0;
    let broadcastCalls = 0;
    const handler = createOverSettlementHandler({
      predictionService: {
        async settleCompletedOver() {
          settleCalls += 1;
          return { scored: [] };
        },
        async getLeaderboard() {
          return { matchId: 'demo', leaderboard: [] };
        },
      },
      broadcastEvent() {
        broadcastCalls += 1;
      },
      logger: createSilentLogger(),
    });

    // 5 legal balls -> no settlement.
    const r5 = await handler(makeEvent({ legalBalls: 5, isComplete: false }));
    assert.equal(r5.settled, false);
    assert.equal(r5.reason, 'over_incomplete');

    // WIDE / NO_BALL even if over_totals says complete -> ignored.
    const rWide = await handler(makeEvent({ eventType: 'WIDE', legalBalls: 6, isComplete: true }));
    assert.equal(rWide.settled, false);
    assert.equal(rWide.reason, 'illegal_delivery');

    const rNoBall = await handler(makeEvent({ eventType: 'NO_BALL', legalBalls: 6, isComplete: true }));
    assert.equal(rNoBall.settled, false);
    assert.equal(rNoBall.reason, 'illegal_delivery');

    assert.equal(settleCalls, 0);
    assert.equal(broadcastCalls, 0);
  });

  it('settles exact (innings, over_number) once on 6th legal ball, skips later overs, and broadcasts leaderboard once', async () => {
    const settledKeys = new Set();
    const settleCalls = [];
    const broadcasts = [];

    const handler = createOverSettlementHandler({
      predictionService: {
        async settleCompletedOver(args) {
          settleCalls.push(args);
          const key = `${args.matchId}:${args.innings}:${args.over_number}`;
          if (settledKeys.has(key)) {
            return {
              matchId: args.matchId,
              innings: args.innings,
              over: args.over_number,
              actual_runs: args.total_runs,
              actual_bucket: getPredictionBucket(args.total_runs),
              scored: [],
            };
          }
          settledKeys.add(key);
          return {
            matchId: args.matchId,
            innings: args.innings,
            over: args.over_number,
            actual_runs: args.total_runs,
            actual_bucket: getPredictionBucket(args.total_runs),
            scored: [{ id: 'p1', points: 10 }, { id: 'p2', points: 3 }],
          };
        },
        async getLeaderboard(matchId) {
          return {
            matchId,
            leaderboard: [
              { user_id: 'u1', name: 'Virat', total_points: 10, rank: 1 },
              { user_id: 'u2', name: 'Smriti', total_points: 3, rank: 2 },
            ],
          };
        },
      },
      broadcastEvent(matchId, msg) {
        broadcasts.push({ matchId, msg });
      },
      logger: createSilentLogger(),
    });

    // 6th legal ball of innings 1, over 0 (total_runs=8 -> '6-10').
    const first = await handler(
      makeEvent({ innings: 1, overNumber: 0, legalBalls: 6, totalRuns: 8 })
    );
    assert.equal(first.settled, true);
    assert.equal(first.scoredCount, 2);
    assert.equal(first.broadcast, true);
    assert.equal(settleCalls.length, 1);
    assert.deepEqual(settleCalls[0], {
      matchId: 'demo',
      innings: 1,
      over_number: 0,
      total_runs: 8,
    });
    assert.equal(broadcasts.length, 1);
    assert.deepEqual(broadcasts[0].msg, {
      type: 'leaderboard',
      matchId: 'demo',
      innings: 1,
      over: 0,
      actualRuns: 8,
      actualBucket: '6-10',
      scoredCount: 2,
      leaderboard: [
        { user_id: 'u1', name: 'Virat', total_points: 10, rank: 1 },
        { user_id: 'u2', name: 'Smriti', total_points: 3, rank: 2 },
      ],
    });

    // Repeated invocation for same completed over settles 0 rows -> NO duplicate broadcast.
    const dup = await handler(
      makeEvent({ innings: 1, overNumber: 0, legalBalls: 6, totalRuns: 8 })
    );
    assert.equal(dup.settled, false);
    assert.equal(dup.reason, 'no_predictions_settled');
    assert.equal(broadcasts.length, 1);

    // Ball 1 of over 1 with over 0 still marked complete in over_totals must NOT re-settle over 0.
    const nextOverBall1 = await handler({
      matchId: 'demo',
      ball: { seq: 7, innings: 1, over_number: 1, ball_number: 1, event_type: 'FOUR' },
      score: {
        over_totals: [
          { innings: 1, over_number: 0, total_runs: 8, legal_balls: 6, is_complete: true },
          { innings: 1, over_number: 1, total_runs: 4, legal_balls: 1, is_complete: false },
        ],
      },
    });
    assert.equal(nextOverBall1.settled, false);
    assert.equal(nextOverBall1.reason, 'over_incomplete');
    assert.equal(settleCalls.length, 2); // only initial + retry of over 0; never over 0 from over 1
    assert.equal(broadcasts.length, 1);
  });

  it('does not fetch or broadcast leaderboard when zero predictions are settled', async () => {
    let lbCalls = 0;
    let broadcastCalls = 0;

    const handler = createOverSettlementHandler({
      predictionService: {
        async settleCompletedOver() {
          return {
            matchId: 'demo',
            innings: 1,
            over: 0,
            actual_runs: 12,
            actual_bucket: '11+',
            scored: [],
          };
        },
        async getLeaderboard() {
          lbCalls += 1;
          return { matchId: 'demo', leaderboard: [] };
        },
      },
      broadcastEvent() {
        broadcastCalls += 1;
      },
      logger: createSilentLogger(),
    });

    const result = await handler(makeEvent({ totalRuns: 12 }));
    assert.equal(result.settled, false);
    assert.equal(result.reason, 'no_predictions_settled');
    assert.equal(lbCalls, 0);
    assert.equal(broadcastCalls, 0);
  });

  it('isolates settlement, leaderboard, and broadcast errors without throwing or leaking secrets', async () => {
    const logger = createSilentLogger();

    const failSettle = createOverSettlementHandler({
      predictionService: {
        async settleCompletedOver() {
          const err = new Error('secret db credential failure');
          err.code = 'DB_SETTLE_FAIL';
          throw err;
        },
        async getLeaderboard() {
          return { matchId: 'demo', leaderboard: [] };
        },
      },
      logger,
    });
    const r1 = await failSettle(makeEvent());
    assert.equal(r1.settled, false);
    assert.equal(r1.reason, 'settlement_error');
    assert.ok(logger.errors[0].includes('DB_SETTLE_FAIL'));
    assert.equal(logger.errors[0].includes('secret db credential'), false);

    const failLb = createOverSettlementHandler({
      predictionService: {
        async settleCompletedOver() {
          return {
            matchId: 'demo',
            innings: 1,
            over: 0,
            actual_runs: 5,
            actual_bucket: '0-5',
            scored: [{ id: 'p1', points: 10 }],
          };
        },
        async getLeaderboard() {
          throw new Error('lb secret error');
        },
      },
      logger,
    });
    const r2 = await failLb(makeEvent({ totalRuns: 5 }));
    assert.equal(r2.settled, true);
    assert.equal(r2.broadcast, false);
    assert.equal(r2.reason, 'leaderboard_error');

    const failBroadcast = createOverSettlementHandler({
      predictionService: {
        async settleCompletedOver() {
          return {
            matchId: 'demo',
            innings: 1,
            over: 0,
            actual_runs: 5,
            actual_bucket: '0-5',
            scored: [{ id: 'p1', points: 10 }],
          };
        },
        async getLeaderboard() {
          return { matchId: 'demo', leaderboard: [] };
        },
      },
      broadcastEvent() {
        throw new Error('ws send crash');
      },
      logger,
    });
    const r3 = await failBroadcast(makeEvent({ totalRuns: 5 }));
    assert.equal(r3.settled, true);
    assert.equal(r3.broadcast, false);
    assert.equal(r3.reason, 'broadcast_error');
  });
});
