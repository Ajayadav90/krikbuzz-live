import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_MATCH_STATUSES,
  createMatchQueries,
} from '../../src/db/queries/matchQueries.js';
import { AppError } from '../../src/utils/errors.js';

/**
 * In-memory PostgreSQL-like mock pool supporting per-match row locks (FOR UPDATE)
 * so unit tests can verify transaction order, rollback, client release, sequence
 * progression, and concurrent write serialization without touching a real database.
 */
function createMockDb({
  matches = [{ id: 'demo', title: 'Krikbuzz Demo Match', status: 'scheduled' }],
  balls = [],
  failOnInsert = null,
  insertDelayMs = 0,
} = {}) {
  const matchMap = new Map(matches.map((m) => [m.id, { ...m }]));
  const ballRows = balls.map((b) => ({ ...b }));
  const poolQueries = [];
  const clientLogs = [];
  const matchLocks = new Map();
  let nextId = 1;

  async function acquireLock(matchId) {
    const previous = matchLocks.get(matchId) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    matchLocks.set(matchId, previous.then(() => current));
    await previous;
    return () => {
      release();
    };
  }

  const db = {
    async query(sql, params = []) {
      const normalized = sql.trim().replace(/\s+/g, ' ');
      poolQueries.push({ sql: normalized, params });

      if (normalized.includes('FROM matches WHERE id = $1')) {
        const match = matchMap.get(params[0]);
        return { rows: match ? [{ ...match }] : [] };
      }

      if (normalized.includes('FROM matches ORDER BY')) {
        return { rows: [...matchMap.values()].map((m) => ({ ...m })) };
      }

      if (normalized.startsWith('UPDATE matches SET status = $2')) {
        const match = matchMap.get(params[0]);
        if (!match) return { rows: [] };
        match.status = params[1];
        return { rows: [{ ...match }] };
      }

      if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1')) {
        const filtered = ballRows
          .filter((b) => b.match_id === params[0])
          .sort((a, b) => b.seq - a.seq);
        return { rows: filtered.length > 0 ? [{ ...filtered[0] }] : [] };
      }

      if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC')) {
        const filtered = ballRows
          .filter((b) => b.match_id === params[0])
          .sort((a, b) => a.seq - b.seq);
        return { rows: filtered.map((b) => ({ ...b })) };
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
          const fn = heldReleases.pop();
          fn();
        }
      }

      return {
        async query(sql, params = []) {
          const normalized = sql.trim().replace(/\s+/g, ' ');
          trace.push({ sql: normalized, params });

          if (normalized === 'BEGIN') {
            return { rows: [] };
          }

          if (normalized.includes('FROM matches WHERE id = $1 FOR UPDATE')) {
            const matchId = params[0];
            const release = await acquireLock(matchId);
            heldReleases.push(release);
            const match = matchMap.get(matchId);
            return { rows: match ? [{ id: match.id, status: match.status }] : [] };
          }

          if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC')) {
            const filtered = ballRows
              .filter((b) => b.match_id === params[0])
              .sort((a, b) => a.seq - b.seq);
            return { rows: filtered.map((b) => ({ ...b })) };
          }

          if (normalized.startsWith('UPDATE matches SET status = $2')) {
            const match = matchMap.get(params[0]);
            if (!match) return { rows: [] };
            match.status = params[1];
            return { rows: [{ ...match }] };
          }

          if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1')) {
            const filtered = ballRows
              .filter((b) => b.match_id === params[0])
              .sort((a, b) => b.seq - a.seq);
            return { rows: filtered.length > 0 ? [{ ...filtered[0] }] : [] };
          }

          if (normalized.startsWith('INSERT INTO balls')) {
            if (insertDelayMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, insertDelayMs));
            }
            if (failOnInsert) {
              const err =
                typeof failOnInsert === 'function' ? failOnInsert(params) : failOnInsert;
              if (err) throw err;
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

            if (ballRows.some((b) => b.match_id === match_id && b.seq === seq)) {
              const dupErr = new Error('duplicate key violates uq_balls_match_seq');
              dupErr.code = '23505';
              throw dupErr;
            }

            const row = {
              id: `ball-${nextId++}`,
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

  return { db, poolQueries, clientLogs, ballRows };
}

describe('matchQueries', () => {
  it('requires a database pool with query and connect methods', () => {
    assert.throws(() => createMatchQueries({}), /query and connect/);
    assert.throws(() => createMatchQueries({ db: { query() {} } }), /query and connect/);
  });

  it('executes parameterized read and status update queries', async () => {
    const mock = createMockDb({
      matches: [
        { id: 'demo', title: 'Krikbuzz Demo Match', status: 'scheduled' },
        { id: 'match-2', title: 'Match 2', status: 'live' },
      ],
    });
    const queries = createMatchQueries({ db: mock.db });

    const demo = await queries.findMatchById('  demo  ');
    assert.equal(demo.id, 'demo');
    assert.deepEqual(mock.poolQueries[0].params, ['demo']);

    assert.equal(await queries.findMatchById('missing'), null);

    const all = await queries.listMatches();
    assert.equal(all.length, 2);

    assert.deepEqual(ALLOWED_MATCH_STATUSES, ['scheduled', 'live', 'completed', 'abandoned']);
    const updated = await queries.updateMatchStatus('demo', 'live');
    assert.equal(updated.status, 'live');
    assert.deepEqual(mock.poolQueries[3].params, ['demo', 'live']);

    assert.equal(await queries.updateMatchStatus('missing', 'live'), null);
    await assert.rejects(
      () => queries.updateMatchStatus('demo', 'invalid_status'),
      (err) => err instanceof AppError && err.statusCode === 400
    );
  });

  it('reads latest ball and ascending ball history using parameterized SQL', async () => {
    const mock = createMockDb({
      balls: [
        { match_id: 'demo', seq: 2, event_type: 'FOUR', runs: 4, extras: 0, total_runs: 4 },
        { match_id: 'demo', seq: 1, event_type: 'DOT', runs: 0, extras: 0, total_runs: 0 },
        { match_id: 'other', seq: 1, event_type: 'SIX', runs: 6, extras: 0, total_runs: 6 },
      ],
    });
    const queries = createMatchQueries({ db: mock.db });

    const latest = await queries.getLatestBallForMatch('demo');
    assert.equal(latest.seq, 2);
    assert.deepEqual(mock.poolQueries[0].params, ['demo']);

    const ordered = await queries.getBallsForMatch('demo');
    assert.deepEqual(ordered.map((b) => b.seq), [1, 2]);
    assert.deepEqual(mock.poolQueries[1].params, ['demo']);

    assert.equal(await queries.getLatestBallForMatch('match-empty'), null);
    assert.deepEqual(await queries.getBallsForMatch('match-empty'), []);
  });

  describe('insertBallTx', () => {
    it('follows exact transaction order (BEGIN -> FOR UPDATE -> latest -> INSERT -> COMMIT) and releases client', async () => {
      const mock = createMockDb();
      const queries = createMatchQueries({ db: mock.db });

      const inserted = await queries.insertBallTx('demo', {
        event_type: 'FOUR',
        runs: 4,
        extras: 0,
        commentary: '  Crisp cover drive!  ',
      });

      assert.equal(inserted.seq, 1);
      assert.equal(inserted.innings, 1);
      assert.equal(inserted.over_number, 0);
      assert.equal(inserted.ball_number, 1);
      assert.equal(inserted.runs, 4);
      assert.equal(inserted.extras, 0);
      assert.equal(inserted.total_runs, 4);
      assert.equal(inserted.event_type, 'FOUR');
      assert.equal(inserted.commentary, 'Crisp cover drive!');

      const trace = mock.clientLogs[0].trace.map((step) => step.sql);
      assert.equal(trace[0], 'BEGIN');
      assert.match(trace[1], /FROM matches WHERE id = \$1 FOR UPDATE/i);
      assert.match(trace[2], /FROM balls WHERE match_id = \$1 ORDER BY seq ASC/i);
      assert.match(trace[3], /^INSERT INTO balls/i);
      assert.equal(trace[4], 'COMMIT');
      assert.equal(mock.clientLogs[0].released, true);
    });

    it('ignores caller-supplied seq, innings, over_number, ball_number, match_id, and total_runs', async () => {
      const mock = createMockDb();
      const queries = createMatchQueries({ db: mock.db });

      const inserted = await queries.insertBallTx('demo', {
        match_id: 'evil-match',
        seq: 999,
        innings: 2,
        over_number: 50,
        ball_number: 6,
        total_runs: 100,
        event_type: 'RUN',
        runs: 2,
        extras: 0,
      });

      assert.equal(inserted.match_id, 'demo');
      assert.equal(inserted.seq, 1);
      assert.equal(inserted.innings, 1);
      assert.equal(inserted.over_number, 0);
      assert.equal(inserted.ball_number, 1);
      assert.equal(inserted.total_runs, 2);
    });

    it('rolls back and releases client when match does not exist', async () => {
      const mock = createMockDb();
      const queries = createMatchQueries({ db: mock.db });

      await assert.rejects(
        () => queries.insertBallTx('unknown-match', { event_type: 'DOT', runs: 0, extras: 0 }),
        (err) => err instanceof AppError && err.statusCode === 404 && err.code === 'NOT_FOUND'
      );

      const trace = mock.clientLogs[0].trace.map((s) => s.sql);
      assert.ok(trace.includes('BEGIN'));
      assert.ok(trace.includes('ROLLBACK'));
      assert.ok(!trace.includes('COMMIT'));
      assert.equal(mock.clientLogs[0].released, true);
    });

    it('rolls back and releases client safely when INSERT fails', async () => {
      const mock = createMockDb({
        failOnInsert: new Error('disk full internal error'),
      });
      const queries = createMatchQueries({ db: mock.db });

      await assert.rejects(
        () => queries.insertBallTx('demo', { event_type: 'DOT', runs: 0, extras: 0 }),
        (err) =>
          err instanceof AppError &&
          err.statusCode === 500 &&
          err.code === 'INTERNAL_ERROR' &&
          !err.message.includes('disk full')
      );

      const trace = mock.clientLogs[0].trace.map((s) => s.sql);
      assert.ok(trace.includes('BEGIN'));
      assert.ok(trace.includes('ROLLBACK'));
      assert.ok(!trace.includes('COMMIT'));
      assert.equal(mock.clientLogs[0].released, true);
      assert.equal(mock.ballRows.length, 0);
    });

    it('maps PostgreSQL 23505 sequence conflict to 409 and rolls back', async () => {
      const dupError = new Error('duplicate key');
      dupError.code = '23505';
      const mock = createMockDb({ failOnInsert: dupError });
      const queries = createMatchQueries({ db: mock.db });

      await assert.rejects(
        () => queries.insertBallTx('demo', { event_type: 'DOT', runs: 0, extras: 0 }),
        (err) => err instanceof AppError && err.statusCode === 409 && err.code === 'CONFLICT'
      );
      assert.ok(mock.clientLogs[0].trace.some((s) => s.sql === 'ROLLBACK'));
      assert.equal(mock.clientLogs[0].released, true);
    });

    it('maintains consecutive seq, retains position on WIDE/NO_BALL, and rolls over after 6 legal balls', async () => {
      const mock = createMockDb();
      const queries = createMatchQueries({ db: mock.db });

      const sequence = [
        { event_type: 'DOT', runs: 0, extras: 0, expected: [1, 0, 1, 0] },
        { event_type: 'RUN', runs: 1, extras: 0, expected: [2, 0, 2, 1] },
        { event_type: 'WIDE', runs: 0, extras: 1, expected: [3, 0, 3, 1] },
        { event_type: 'NO_BALL', runs: 2, extras: 1, expected: [4, 0, 3, 3] },
        { event_type: 'FOUR', runs: 4, extras: 0, expected: [5, 0, 3, 4] },
        { event_type: 'SIX', runs: 6, extras: 0, expected: [6, 0, 4, 6] },
        { event_type: 'BYE', runs: 0, extras: 1, expected: [7, 0, 5, 1] },
        { event_type: 'WICKET', runs: 0, extras: 0, expected: [8, 0, 6, 0] },
        { event_type: 'LEG_BYE', runs: 0, extras: 1, expected: [9, 1, 1, 1] },
      ];

      for (const item of sequence) {
        const inserted = await queries.insertBallTx('demo', {
          event_type: item.event_type,
          runs: item.runs,
          extras: item.extras,
        });
        assert.deepEqual(
          [inserted.seq, inserted.over_number, inserted.ball_number, inserted.total_runs],
          item.expected,
          `Mismatch for ${item.event_type}`
        );
      }
    });

    it('serializes concurrent writes for the same match via FOR UPDATE with unique sequential seq', async () => {
      const mock = createMockDb({
        matches: [
          { id: 'demo', title: 'Demo', status: 'live' },
          { id: 'match-2', title: 'Other', status: 'live' },
        ],
        insertDelayMs: 15,
      });
      const queries = createMatchQueries({ db: mock.db });

      const [d1, d2, d3, m1] = await Promise.all([
        queries.insertBallTx('demo', { event_type: 'RUN', runs: 1, extras: 0 }),
        queries.insertBallTx('demo', { event_type: 'FOUR', runs: 4, extras: 0 }),
        queries.insertBallTx('demo', { event_type: 'DOT', runs: 0, extras: 0 }),
        queries.insertBallTx('match-2', { event_type: 'SIX', runs: 6, extras: 0 }),
      ]);

      const demoSeqs = [d1.seq, d2.seq, d3.seq].sort((a, b) => a - b);
      assert.deepEqual(demoSeqs, [1, 2, 3]);
      assert.equal(m1.seq, 1);
      assert.ok(mock.clientLogs.every((log) => log.released));
    });

    it('rejects invalid match IDs, event types, runs, extras, and commentary before acquiring a client', async () => {
      const mock = createMockDb();
      const queries = createMatchQueries({ db: mock.db });

      const invalidCases = [
        ['', { event_type: 'DOT', runs: 0, extras: 0 }],
        ['demo', null],
        ['demo', { event_type: 'BAD_EVENT', runs: 0, extras: 0 }],
        ['demo', { event_type: 'RUN', runs: -1, extras: 0 }],
        ['demo', { event_type: 'RUN', runs: 1.5, extras: 0 }],
        ['demo', { event_type: 'WIDE', runs: 0, extras: -1 }],
        ['demo', { event_type: 'WIDE', runs: 0, extras: 40000 }],
        ['demo', { event_type: 'DOT', runs: 0, extras: 0, commentary: 123 }],
        ['demo', { event_type: 'DOT', runs: 0, extras: 0, commentary: 'x'.repeat(501) }],
      ];

      for (const [matchId, payload] of invalidCases) {
        await assert.rejects(
          () => queries.insertBallTx(matchId, payload),
          (err) => err instanceof AppError && err.statusCode === 400
        );
      }

      // No DB client should ever be acquired for invalid input.
      assert.equal(mock.clientLogs.length, 0);
    });

    it('transitions to innings 2 over 0 ball 1 after 10th wicket and completes match on target or 10 wickets', async () => {
      const inn1Balls = Array.from({ length: 10 }, (_, idx) => ({
        id: `b-${idx + 1}`,
        match_id: 'demo',
        seq: idx + 1,
        innings: 1,
        over_number: Math.floor(idx / 6),
        ball_number: (idx % 6) + 1,
        runs: idx === 0 ? 4 : 0,
        extras: 0,
        total_runs: idx === 0 ? 4 : 0,
        event_type: 'WICKET',
      }));
      // Note: total inn1 runs = 4, target = 5.
      const mock = createMockDb({
        matches: [
          { id: 'demo', title: 'Demo', status: 'live' },
          { id: 'allout-m', title: 'All Out Match', status: 'live' },
          { id: 'done', title: 'Done', status: 'completed' },
        ],
        balls: inn1Balls,
      });
      const queries = createMatchQueries({ db: mock.db });

      // First delivery after 10th wicket starts innings 2, over 0, ball 1 with continuous seq 11.
      const i2b1 = await queries.insertBallTx('demo', { event_type: 'FOUR', runs: 4, extras: 0 });
      assert.deepEqual(
        [i2b1.seq, i2b1.innings, i2b1.over_number, i2b1.ball_number, i2b1.total_runs],
        [11, 2, 0, 1, 4]
      );
      assert.equal((await queries.findMatchById('demo')).status, 'live');

      // Reaching target (4 + 1 = 5) completes match inside the same transaction.
      const i2b2 = await queries.insertBallTx('demo', { event_type: 'RUN', runs: 1, extras: 0 });
      assert.deepEqual(
        [i2b2.seq, i2b2.innings, i2b2.over_number, i2b2.ball_number, i2b2.total_runs],
        [12, 2, 0, 2, 1]
      );
      assert.equal((await queries.findMatchById('demo')).status, 'completed');

      // No further deliveries accepted on completed matches.
      await assert.rejects(
        () => queries.insertBallTx('demo', { event_type: 'DOT', runs: 0, extras: 0 }),
        (err) => err instanceof AppError && err.statusCode === 409
      );
      await assert.rejects(
        () => queries.insertBallTx('done', { event_type: 'DOT', runs: 0, extras: 0 }),
        (err) => err instanceof AppError && err.statusCode === 409
      );

      // Verify innings 2 all-out also marks match completed transactionally.
      for (let i = 0; i < 10; i += 1) {
        await queries.insertBallTx('allout-m', { event_type: 'WICKET', runs: 0, extras: 0 });
      }
      assert.equal((await queries.findMatchById('allout-m')).status, 'live');
      for (let i = 0; i < 10; i += 1) {
        const b = await queries.insertBallTx('allout-m', { event_type: 'WICKET', runs: 0, extras: 0 });
        assert.equal(b.innings, 2);
      }
      assert.equal((await queries.findMatchById('allout-m')).status, 'completed');
      await assert.rejects(
        () => queries.insertBallTx('allout-m', { event_type: 'DOT', runs: 0, extras: 0 }),
        (err) => err instanceof AppError && err.statusCode === 409
      );
    });
  });
});
