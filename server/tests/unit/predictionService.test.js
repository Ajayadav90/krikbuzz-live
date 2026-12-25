import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PREDICTION_BUCKET_ORDER,
  createPredictionService,
  scorePrediction,
} from '../../src/services/predictionService.js';
import { createPredictionQueries } from '../../src/db/queries/predictionQueries.js';
import { createMatchQueries } from '../../src/db/queries/matchQueries.js';
import { createPredictionSchema } from '../../src/validators/matchFeatureSchemas.js';
import { AppError } from '../../src/utils/errors.js';

/**
 * Shared in-memory transactional DB with per-match FOR UPDATE row mutex so tests
 * can verify real serialization between predictionQueries.createPredictionTx()
 * and matchQueries.insertBallTx().
 */
function createSharedMockDb({
  matches = [{ id: 'demo', title: 'Krikbuzz Demo Match', status: 'live' }],
  users = [
    { id: 'u1', name: 'Virat', email: 'v@example.com', password_hash: 'hash1' },
    { id: 'u2', name: 'Smriti', email: 's@example.com', password_hash: 'hash2' },
    { id: 'u3', name: 'Rohit', email: 'r@example.com', password_hash: 'hash3' },
  ],
  balls = [],
  predictions = [],
  failOnPredictionInsert = null,
  predictionDelayMs = 0,
  ballInsertDelayMs = 0,
} = {}) {
  const matchMap = new Map(matches.map((m) => [m.id, { ...m }]));
  const userMap = new Map(users.map((u) => [u.id, { ...u }]));
  const ballRows = balls.map((b) => ({ ...b }));
  const predictionRows = predictions.map((p) => ({ ...p }));
  const matchLocks = new Map();
  const clientLogs = [];
  const lockEvents = [];
  let nextBallId = 1;
  let nextPredId = 1;

  async function acquireLock(matchId, owner) {
    const previous = matchLocks.get(matchId) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    matchLocks.set(matchId, previous.then(() => current));
    await previous;
    lockEvents.push(`LOCK:${owner}:${matchId}`);
    return () => {
      lockEvents.push(`UNLOCK:${owner}:${matchId}`);
      release();
    };
  }

  function computeDenseLeaderboard(matchId) {
    const grouped = new Map();
    for (const p of predictionRows.filter((row) => row.match_id === matchId)) {
      const user = userMap.get(p.user_id);
      if (!user) continue;
      let entry = grouped.get(user.id);
      if (!entry) {
        entry = {
          user_id: user.id,
          name: user.name,
          total_points: 0,
          predictions_count: 0,
          scored_count: 0,
          exact_hits: 0,
        };
        grouped.set(user.id, entry);
      }
      entry.total_points += p.points;
      entry.predictions_count += 1;
      if (p.scored_at !== null && p.scored_at !== undefined) entry.scored_count += 1;
      if (p.points === 10) entry.exact_hits += 1;
    }

    const sorted = [...grouped.values()].sort(
      (a, b) =>
        b.total_points - a.total_points ||
        b.exact_hits - a.exact_hits ||
        a.name.localeCompare(b.name) ||
        a.user_id.localeCompare(b.user_id)
    );

    let rank = 0;
    let prevPoints = null;
    return sorted.map((entry) => {
      if (prevPoints === null || entry.total_points !== prevPoints) {
        rank += 1;
        prevPoints = entry.total_points;
      }
      return { ...entry, rank };
    });
  }

  const db = {
    async query(sql, params = []) {
      const normalized = sql.trim().replace(/\s+/g, ' ');

      if (normalized.includes('FROM matches WHERE id = $1') && !normalized.includes('(SELECT round_number FROM matches')) {
        const match = matchMap.get(params[0]);
        return { rows: match ? [{ ...match }] : [] };
      }

      if (normalized.includes('FROM predictions WHERE match_id = $1 AND user_id = $2')) {
        return {
          rows: predictionRows
            .filter((p) => p.match_id === params[0] && p.user_id === params[1])
            .sort((a, b) => a.innings - b.innings || a.over_number - b.over_number)
            .map((p) => ({ ...p })),
        };
      }

      if (normalized.includes('DENSE_RANK() OVER')) {
        return { rows: computeDenseLeaderboard(params[0]) };
      }

      if (normalized.startsWith('UPDATE predictions SET points = CASE')) {
        const [matchId, innings, overNumber, actualBucket, actualRuns] = params;
        const updated = [];
        for (const p of predictionRows) {
          if (
            p.match_id === matchId &&
            p.innings === innings &&
            p.over_number === overNumber &&
            (p.scored_at === null || p.scored_at === undefined)
          ) {
            p.points = scorePrediction(p.bucket, actualBucket);
            p.actual_runs = actualRuns;
            p.actual_bucket = actualBucket;
            p.scored_at = new Date().toISOString();
            updated.push({ ...p });
          }
        }
        return { rows: updated };
      }

      return { rows: [] };
    },

    async connect() {
      const trace = [];
      const log = { trace, released: false };
      clientLogs.push(log);
      const heldReleases = [];

      function releaseLocks() {
        while (heldReleases.length > 0) {
          heldReleases.pop()();
        }
      }

      return {
        async query(sql, params = []) {
          const normalized = sql.trim().replace(/\s+/g, ' ');
          trace.push({ sql: normalized, params });

          if (normalized === 'BEGIN') return { rows: [] };

          if (normalized.includes('FROM matches WHERE id = $1 FOR UPDATE')) {
            const matchId = params[0];
            const release = await acquireLock(matchId, `client-${clientLogs.indexOf(log)}`);
            heldReleases.push(release);
            const match = matchMap.get(matchId);
            return { rows: match ? [{ id: match.id, status: match.status }] : [] };
          }

          if (normalized.includes('SELECT 1 FROM balls WHERE match_id = $1 AND innings = $2 AND over_number = $3')) {
            const found = ballRows.some(
              (b) => b.match_id === params[0] && b.innings === params[1] && b.over_number === params[2]
            );
            return { rows: found ? [{ '?column?': 1 }] : [] };
          }

          if (normalized.includes('SELECT innings, over_number FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1')) {
            const latest = ballRows
              .filter((b) => b.match_id === params[0])
              .sort((a, b) => b.seq - a.seq)[0];
            return { rows: latest ? [{ innings: latest.innings, over_number: latest.over_number }] : [] };
          }

          if ((normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC') || normalized.includes('FROM balls WHERE match_id = $1 AND round_number ='))) {
            return {
              rows: ballRows
                .filter((b) => b.match_id === params[0])
                .sort((a, b) => a.seq - b.seq)
                .map((b) => ({ ...b })),
            };
          }

          if (normalized.startsWith('UPDATE matches SET status = $2')) {
            const match = matchMap.get(params[0]);
            if (!match) return { rows: [] };
            match.status = params[1];
            return { rows: [{ ...match }] };
          }

          if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1')) {
            const latest = ballRows
              .filter((b) => b.match_id === params[0])
              .sort((a, b) => b.seq - a.seq)[0];
            return { rows: latest ? [{ ...latest }] : [] };
          }

          if (normalized.startsWith('INSERT INTO predictions')) {
            if (predictionDelayMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, predictionDelayMs));
            }
            if (failOnPredictionInsert) throw failOnPredictionInsert;
            const [user_id, match_id, innings, over_number, bucket] = params;
            const duplicate = predictionRows.some(
              (p) =>
                p.user_id === user_id &&
                p.match_id === match_id &&
                p.innings === innings &&
                p.over_number === over_number
            );
            if (duplicate) {
              const dupErr = new Error('duplicate key uq_predictions_user_match_innings_over');
              dupErr.code = '23505';
              throw dupErr;
            }
            const row = {
              id: `pred-${nextPredId++}`,
              match_id,
              user_id,
              innings,
              over_number,
              bucket,
              points: 0,
              scored_at: null,
              actual_runs: null,
              actual_bucket: null,
              created_at: new Date().toISOString(),
            };
            predictionRows.push(row);
            return { rows: [{ ...row }] };
          }

          if (normalized.startsWith('INSERT INTO balls')) {
            if (ballInsertDelayMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, ballInsertDelayMs));
            }
            const [
              match_id,
              seq,
              innings,
              over_number,
              ball_number,
              runs,
              extras,
              total_runs,
              event_type,
              commentary,
            ] = params;
            const row = {
              id: `ball-${nextBallId++}`,
              match_id,
              seq,
              innings,
              over_number,
              ball_number,
              runs,
              extras,
              total_runs,
              event_type,
              commentary,
              created_at: new Date().toISOString(),
            };
            ballRows.push(row);
            return { rows: [{ ...row }] };
          }

          if (normalized === 'COMMIT' || normalized === 'ROLLBACK') {
            releaseLocks();
            return { rows: [] };
          }

          return { rows: [] };
        },

        release() {
          releaseLocks();
          log.released = true;
        },
      };
    },
  };

  return { db, ballRows, predictionRows, clientLogs, lockEvents };
}

describe('createPredictionSchema validation', () => {
  it('accepts valid strict prediction bodies including over 0', () => {
    const parsed = createPredictionSchema.parse({ innings: 1, over: 0, bucket: '0-5' });
    assert.deepEqual(parsed, { innings: 1, over: 0, bucket: '0-5' });

    const parsed2 = createPredictionSchema.parse({ innings: 2, over: 19, bucket: '11+' });
    assert.deepEqual(parsed2, { innings: 2, over: 19, bucket: '11+' });
  });

  it('rejects spoofed user_id, extra properties, invalid innings/over/bucket', () => {
    for (const invalid of [
      { innings: 1, over: 0, bucket: '0-5', user_id: 'other-user' },
      { innings: 1, over: 0, bucket: '0-5', points: 10 },
      { innings: 1, over: 0, bucket: '0-5', extra: true },
      { innings: 3, over: 0, bucket: '0-5' },
      { innings: 1, over: -1, bucket: '0-5' },
      { innings: 1, over: 1.5, bucket: '0-5' },
      { innings: 1, over: 0, bucket: '12+' },
      {},
    ]) {
      const result = createPredictionSchema.safeParse(invalid);
      assert.equal(result.success, false, `Expected failure for ${JSON.stringify(invalid)}`);
    }
  });
});

describe('scorePrediction (all 9 combinations)', () => {
  it('scores exact=10, adjacent=3, opposite=0 across every bucket pair', () => {
    const expectedMatrix = {
      '0-5': { '0-5': 10, '6-10': 3, '11+': 0 },
      '6-10': { '0-5': 3, '6-10': 10, '11+': 3 },
      '11+': { '0-5': 0, '6-10': 3, '11+': 10 },
    };

    for (const predicted of PREDICTION_BUCKET_ORDER) {
      for (const actual of PREDICTION_BUCKET_ORDER) {
        assert.equal(
          scorePrediction(predicted, actual),
          expectedMatrix[predicted][actual],
          `Mismatch for predicted=${predicted}, actual=${actual}`
        );
      }
    }

    assert.throws(() => scorePrediction('bad', '0-5'), /Invalid predicted bucket/);
    assert.throws(() => scorePrediction('0-5', 'bad'), /Invalid actual bucket/);
  });
});

describe('predictionQueries & predictionService', () => {
  it('follows exact transaction locking order, enforces started/passed/terminal/duplicate rules, and releases client', async () => {
    const mock = createSharedMockDb({
      matches: [
        { id: 'demo', title: 'Demo', status: 'live' },
        { id: 'done', title: 'Done', status: 'completed' },
        { id: 'abnd', title: 'Abandoned', status: 'abandoned' },
      ],
      balls: [
        { id: 'b1', match_id: 'demo', seq: 1, innings: 1, over_number: 1, ball_number: 1, runs: 1, extras: 0, total_runs: 1, event_type: 'RUN' },
      ],
    });
    const service = createPredictionService({ db: mock.db });

    // Future over 2 allowed.
    const created = await service.submitPrediction({
      matchId: 'demo',
      userId: 'u1',
      innings: 1,
      over: 2,
      bucket: '6-10',
    });
    assert.equal(created.over_number, 2);
    assert.equal(created.points, 0);
    assert.equal(created.scored_at, null);

    const trace = mock.clientLogs[0].trace.map((t) => t.sql);
    assert.equal(trace[0], 'BEGIN');
    assert.match(trace[1], /FROM matches WHERE id = \$1 FOR UPDATE/i);
    assert.ok(mock.clientLogs[0].released);

    // Duplicate prediction -> 409 CONFLICT.
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'demo', userId: 'u1', innings: 1, over: 2, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409 && /already submitted/i.test(err.message)
    );

    // Started over 1 -> 409 CONFLICT.
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'demo', userId: 'u2', innings: 1, over: 1, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409 && /locked/i.test(err.message)
    );

    // Passed over 0 (no ball row for 0, latest ball is in over 1) -> 409 CONFLICT.
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'demo', userId: 'u2', innings: 1, over: 0, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409 && /locked/i.test(err.message)
    );

    // Terminal matches -> 409 CONFLICT.
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'done', userId: 'u1', innings: 1, over: 0, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409
    );
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'abnd', userId: 'u1', innings: 1, over: 0, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409
    );

    // Unknown match -> 404 NOT_FOUND.
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'missing', userId: 'u1', innings: 1, over: 0, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 404
    );

    assert.ok(mock.clientLogs.every((log) => log.released));
  });

  it('rolls back and releases client safely on insert failure', async () => {
    const mock = createSharedMockDb({
      failOnPredictionInsert: new Error('sensitive db error detail'),
    });
    const queries = createPredictionQueries({ db: mock.db });

    await assert.rejects(
      () =>
        queries.createPredictionTx({
          matchId: 'demo',
          userId: 'u1',
          innings: 1,
          over: 0,
          bucket: '0-5',
        }),
      (err) =>
        err instanceof AppError &&
        err.statusCode === 500 &&
        !err.message.includes('sensitive db error')
    );

    const trace = mock.clientLogs[0].trace.map((t) => t.sql);
    assert.ok(trace.includes('BEGIN'));
    assert.ok(trace.includes('ROLLBACK'));
    assert.ok(!trace.includes('COMMIT'));
    assert.equal(mock.clientLogs[0].released, true);
    assert.equal(mock.predictionRows.length, 0);
  });

  it('settles completed overs idempotently and produces match-scoped DENSE_RANK leaderboard', async () => {
    const mock = createSharedMockDb({
      matches: [
        { id: 'demo', title: 'Demo', status: 'live' },
        { id: 'other', title: 'Other', status: 'live' },
      ],
    });
    const service = createPredictionService({ db: mock.db });

    await service.submitPrediction({ matchId: 'demo', userId: 'u1', innings: 1, over: 0, bucket: '6-10' }); // exact -> 10
    await service.submitPrediction({ matchId: 'demo', userId: 'u2', innings: 1, over: 0, bucket: '6-10' }); // exact -> 10 (tie rank 1)
    await service.submitPrediction({ matchId: 'demo', userId: 'u3', innings: 1, over: 0, bucket: '0-5' });  // adjacent -> 3 (rank 2)
    await service.submitPrediction({ matchId: 'other', userId: 'u3', innings: 1, over: 0, bucket: '11+' }); // isolated match

    const firstSettle = await service.settleCompletedOver({
      matchId: 'demo',
      innings: 1,
      over_number: 0,
      total_runs: 8,
    });
    assert.equal(firstSettle.actual_bucket, '6-10');
    assert.equal(firstSettle.scored.length, 3);

    // Re-running settlement on the same completed over awards ZERO duplicate points.
    const secondSettle = await service.settleCompletedOver({
      matchId: 'demo',
      innings: 1,
      over_number: 0,
      total_runs: 8,
    });
    assert.equal(secondSettle.scored.length, 0);

    const lb = await service.getLeaderboard('demo');
    assert.equal(lb.matchId, 'demo');
    assert.equal(lb.leaderboard.length, 3);
    assert.deepEqual(
      lb.leaderboard.map((row) => ({ name: row.name, points: row.total_points, rank: row.rank })),
      [
        { name: 'Smriti', points: 10, rank: 1 },
        { name: 'Virat', points: 10, rank: 1 },
        { name: 'Rohit', points: 3, rank: 2 },
      ]
    );
    assert.ok(lb.leaderboard.every((r) => !('email' in r) && !('password_hash' in r)));
  });

  it('serializes concurrent prediction submission and first-ball insertion on the same match lock', async () => {
    // Scenario 1: ball arrives first and holds FOR UPDATE -> prediction sees over 0 started and fails with 409.
    const mockBallFirst = createSharedMockDb({ ballInsertDelayMs: 20 });
    const matchQueries1 = createMatchQueries({ db: mockBallFirst.db });
    const predQueries1 = createPredictionQueries({ db: mockBallFirst.db });

    const [ballRes1, predRes1] = await Promise.allSettled([
      matchQueries1.insertBallTx('demo', { event_type: 'RUN', runs: 1, extras: 0 }),
      predQueries1.createPredictionTx({
        matchId: 'demo',
        userId: 'u1',
        innings: 1,
        over: 0,
        bucket: '0-5',
      }),
    ]);

    assert.equal(ballRes1.status, 'fulfilled');
    assert.equal(predRes1.status, 'rejected');
    assert.equal(predRes1.reason.statusCode, 409);
    assert.equal(mockBallFirst.predictionRows.length, 0);

    // Scenario 2: prediction arrives first and holds FOR UPDATE -> commits before ball locks and inserts.
    const mockPredFirst = createSharedMockDb({ predictionDelayMs: 20 });
    const matchQueries2 = createMatchQueries({ db: mockPredFirst.db });
    const predQueries2 = createPredictionQueries({ db: mockPredFirst.db });

    const [predRes2, ballRes2] = await Promise.allSettled([
      predQueries2.createPredictionTx({
        matchId: 'demo',
        userId: 'u1',
        innings: 1,
        over: 0,
        bucket: '0-5',
      }),
      matchQueries2.insertBallTx('demo', { event_type: 'FOUR', runs: 4, extras: 0 }),
    ]);

    assert.equal(predRes2.status, 'fulfilled');
    assert.equal(ballRes2.status, 'fulfilled');
    assert.equal(mockPredFirst.predictionRows.length, 1);
    assert.equal(mockPredFirst.ballRows.length, 1);
    // Strict non-overlapping lock acquisition order verified.
    assert.equal(mockPredFirst.lockEvents[0], 'LOCK:client-0:demo');
    assert.equal(mockPredFirst.lockEvents[1], 'UNLOCK:client-0:demo');
    assert.equal(mockPredFirst.lockEvents[2], 'LOCK:client-1:demo');
    assert.equal(mockPredFirst.lockEvents[3], 'UNLOCK:client-1:demo');
  });

  it('enforces strict two-innings eligibility (empty, 9w, 10w break, inn2 active, future over, completion)', async () => {
    const mock = createSharedMockDb({
      matches: [
        { id: 'empty', title: 'Empty', status: 'live' },
        { id: 'm1', title: 'Main', status: 'live' },
      ],
    });
    const service = createPredictionService({ db: mock.db });
    const matchQueries = createMatchQueries({ db: mock.db });

    // No-ball initial state: only innings 1 over 0 allowed.
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'empty', userId: 'u1', innings: 1, over: 1, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409 && /next eligible over/i.test(err.message)
    );
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'empty', userId: 'u1', innings: 2, over: 0, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409 && /innings 2/i.test(err.message)
    );
    const initialPred = await service.submitPrediction({
      matchId: 'empty',
      userId: 'u1',
      innings: 1,
      over: 0,
      bucket: '0-5',
    });
    assert.equal(initialPred.innings, 1);
    assert.equal(initialPred.over_number, 0);

    // Build innings 1 with 9 wickets (over 0: 6w + over 1: 3w, total runs = 4).
    await matchQueries.insertBallTx('m1', { event_type: 'FOUR', runs: 4, extras: 0 });
    for (let i = 0; i < 9; i += 1) {
      await matchQueries.insertBallTx('m1', { event_type: 'WICKET', runs: 0, extras: 0 });
    }

    // At 9 wickets: inn 1 next over (2) accepted; future over (3) and inn 2 rejected.
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'm1', userId: 'u1', innings: 1, over: 3, bucket: '6-10' }),
      (err) => err instanceof AppError && err.statusCode === 409
    );
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'm1', userId: 'u1', innings: 2, over: 0, bucket: '6-10' }),
      (err) => err instanceof AppError && err.statusCode === 409
    );
    const p9w = await service.submitPrediction({
      matchId: 'm1',
      userId: 'u1',
      innings: 1,
      over: 2,
      bucket: '6-10',
    });
    assert.equal(p9w.over_number, 2);

    // 10th wicket ends innings 1 -> INNINGS_BREAK.
    await matchQueries.insertBallTx('m1', { event_type: 'WICKET', runs: 0, extras: 0 });
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'm1', userId: 'u2', innings: 1, over: 2, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409 && /innings 1 has ended/i.test(err.message)
    );
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'm1', userId: 'u2', innings: 2, over: 1, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409 && /next eligible over/i.test(err.message)
    );
    const pBreak = await service.submitPrediction({
      matchId: 'm1',
      userId: 'u2',
      innings: 2,
      over: 0,
      bucket: '6-10',
    });
    assert.equal(pBreak.innings, 2);
    assert.equal(pBreak.over_number, 0);

    // First innings 2 ball starts over 0 -> over 1 becomes eligible; over 0 locked; inn 1 rejected.
    await matchQueries.insertBallTx('m1', { event_type: 'RUN', runs: 2, extras: 0 });
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'm1', userId: 'u3', innings: 2, over: 0, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409
    );
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'm1', userId: 'u3', innings: 2, over: 2, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409
    );
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'm1', userId: 'u3', innings: 1, over: 3, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409
    );
    const pInn2Next = await service.submitPrediction({
      matchId: 'm1',
      userId: 'u3',
      innings: 2,
      over: 1,
      bucket: '0-5',
    });
    assert.equal(pInn2Next.innings, 2);
    assert.equal(pInn2Next.over_number, 1);

    // Reaching target (4 + 1 = 5) completes match -> all predictions rejected with 409.
    await matchQueries.insertBallTx('m1', { event_type: 'FOUR', runs: 4, extras: 0 });
    await assert.rejects(
      () => service.submitPrediction({ matchId: 'm1', userId: 'u1', innings: 2, over: 1, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409
    );

    // Separate match: innings 2 all out (10 wickets) closes predictions.
    const mock2 = createSharedMockDb();
    const s2 = createPredictionService({ db: mock2.db });
    const mq2 = createMatchQueries({ db: mock2.db });
    await mq2.insertBallTx('demo', { event_type: 'FOUR', runs: 4, extras: 0 });
    for (let i = 0; i < 20; i += 1) {
      await mq2.insertBallTx('demo', { event_type: 'WICKET', runs: 0, extras: 0 });
    }
    await assert.rejects(
      () => s2.submitPrediction({ matchId: 'demo', userId: 'u1', innings: 2, over: 2, bucket: '0-5' }),
      (err) => err instanceof AppError && err.statusCode === 409
    );
  });

  it('serializes concurrent 10th-wicket insertion and innings-1 prediction on parent lock', async () => {
    const nineWickets = Array.from({ length: 9 }, (_, i) => ({
      id: `b-${i + 1}`,
      match_id: 'demo',
      seq: i + 1,
      innings: 1,
      over_number: Math.floor(i / 6),
      ball_number: (i % 6) + 1,
      runs: 0,
      extras: 0,
      total_runs: 0,
      event_type: 'WICKET',
    }));

    // 10th wicket wins lock -> innings 1 over 2 prediction is rejected with 409.
    const mockWicketFirst = createSharedMockDb({ balls: nineWickets, ballInsertDelayMs: 20 });
    const [wRes1, pRes1] = await Promise.allSettled([
      createMatchQueries({ db: mockWicketFirst.db }).insertBallTx('demo', {
        event_type: 'WICKET',
        runs: 0,
        extras: 0,
      }),
      createPredictionQueries({ db: mockWicketFirst.db }).createPredictionTx({
        matchId: 'demo',
        userId: 'u1',
        innings: 1,
        over: 2,
        bucket: '0-5',
      }),
    ]);
    assert.equal(wRes1.status, 'fulfilled');
    assert.equal(pRes1.status, 'rejected');
    assert.equal(pRes1.reason.statusCode, 409);

    // Prediction wins lock -> commits before 10th wicket lands.
    const mockPredFirst = createSharedMockDb({ balls: nineWickets, predictionDelayMs: 20 });
    const [pRes2, wRes2] = await Promise.allSettled([
      createPredictionQueries({ db: mockPredFirst.db }).createPredictionTx({
        matchId: 'demo',
        userId: 'u1',
        innings: 1,
        over: 2,
        bucket: '0-5',
      }),
      createMatchQueries({ db: mockPredFirst.db }).insertBallTx('demo', {
        event_type: 'WICKET',
        runs: 0,
        extras: 0,
      }),
    ]);
    assert.equal(pRes2.status, 'fulfilled');
    assert.equal(wRes2.status, 'fulfilled');
  });
});
