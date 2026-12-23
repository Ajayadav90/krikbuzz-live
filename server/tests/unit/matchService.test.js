import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_STATUS_TRANSITIONS,
  createMatchService,
} from '../../src/services/matchService.js';
import { AppError } from '../../src/utils/errors.js';

function createMockDb({
  matches = [{ id: 'demo', title: 'Krikbuzz Demo Match', status: 'scheduled' }],
  balls = [],
  failQuery = null,
  failInsert = null,
} = {}) {
  const matchMap = new Map(matches.map((m) => [m.id, { ...m }]));
  const ballRows = balls.map((b) => ({ ...b }));
  const events = [];
  let nextId = 1;

  const db = {
    async query(sql, params = []) {
      const normalized = sql.trim().replace(/\s+/g, ' ');
      if (failQuery) throw failQuery;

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
      if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC')) {
        return {
          rows: ballRows
            .filter((b) => b.match_id === params[0])
            .sort((a, b) => a.seq - b.seq)
            .map((b) => ({ ...b })),
        };
      }
      if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1')) {
        const latest = ballRows
          .filter((b) => b.match_id === params[0])
          .sort((a, b) => b.seq - a.seq)[0];
        return { rows: latest ? [{ ...latest }] : [] };
      }
      return { rows: [] };
    },

    async connect() {
      return {
        async query(sql, params = []) {
          const normalized = sql.trim().replace(/\s+/g, ' ');
          if (normalized === 'BEGIN') {
            events.push('BEGIN');
            return { rows: [] };
          }
          if (normalized.includes('FROM matches WHERE id = $1 FOR UPDATE')) {
            events.push('FOR_UPDATE');
            const match = matchMap.get(params[0]);
            return { rows: match ? [{ id: match.id, status: match.status }] : [] };
          }
          if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC')) {
            events.push('BALL_STATE');
            return {
              rows: ballRows
                .filter((b) => b.match_id === params[0])
                .sort((a, b) => a.seq - b.seq)
                .map((b) => ({ ...b })),
            };
          }
          if (normalized.startsWith('UPDATE matches SET status = $2')) {
            events.push('UPDATE_STATUS');
            const match = matchMap.get(params[0]);
            if (!match) return { rows: [] };
            match.status = params[1];
            return { rows: [{ ...match }] };
          }
          if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1')) {
            events.push('LATEST_BALL');
            const latest = ballRows
              .filter((b) => b.match_id === params[0])
              .sort((a, b) => b.seq - a.seq)[0];
            return { rows: latest ? [{ ...latest }] : [] };
          }
          if (normalized.startsWith('INSERT INTO balls')) {
            events.push('INSERT');
            if (failInsert) throw failInsert;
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
          if (normalized === 'COMMIT') {
            events.push('COMMIT');
            return { rows: [] };
          }
          if (normalized === 'ROLLBACK') {
            events.push('ROLLBACK');
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {
          events.push('RELEASE');
        },
      };
    },
  };

  return { db, events, ballRows, matchMap };
}

const silentLogger = { error() {} };

describe('matchService', () => {
  it('validates factory dependencies', () => {
    assert.throws(() => createMatchService({}), /query and connect/);
    assert.throws(
      () => createMatchService({ db: createMockDb().db, onBallPersisted: 'nope' }),
      /onBallPersisted must be a function/
    );
    assert.throws(
      () => createMatchService({ db: createMockDb().db, computeScoreFn: null }),
      /computeScoreFn must be a function/
    );
  });

  it('retrieves an existing match and lists all matches', async () => {
    const mock = createMockDb({
      matches: [
        { id: 'demo', title: 'Krikbuzz Demo Match', status: 'scheduled' },
        { id: 'm2', title: 'Second Match', status: 'live' },
      ],
    });
    const service = createMatchService({ db: mock.db, logger: silentLogger });

    const match = await service.getMatch('  demo  ');
    assert.equal(match.id, 'demo');

    const matches = await service.listMatches();
    assert.equal(matches.length, 2);
  });

  it('throws 404 for unknown match and 400 for blank match ID', async () => {
    const service = createMatchService({ db: createMockDb().db, logger: silentLogger });

    await assert.rejects(
      () => service.getMatch('missing'),
      (err) => err instanceof AppError && err.statusCode === 404 && err.code === 'NOT_FOUND'
    );
    await assert.rejects(
      () => service.getMatch('   '),
      (err) => err instanceof AppError && err.statusCode === 400
    );
  });

  it('computes match state by delegating to computeScore()', async () => {
    const mock = createMockDb({
      balls: [
        {
          id: 'b1',
          match_id: 'demo',
          seq: 1,
          innings: 1,
          over_number: 0,
          ball_number: 1,
          runs: 4,
          extras: 0,
          total_runs: 4,
          event_type: 'FOUR',
        },
        {
          id: 'b2',
          match_id: 'demo',
          seq: 2,
          innings: 1,
          over_number: 0,
          ball_number: 2,
          runs: 0,
          extras: 1,
          total_runs: 1,
          event_type: 'WIDE',
        },
      ],
    });

    let computeCalls = 0;
    const customCompute = (balls) => {
      computeCalls += 1;
      return { custom: true, count: balls.length, ordered_balls: balls };
    };

    const serviceWithSpy = createMatchService({
      db: mock.db,
      computeScoreFn: customCompute,
      logger: silentLogger,
    });
    const spiedState = await serviceWithSpy.getMatchState('demo');
    assert.equal(computeCalls, 1);
    assert.equal(spiedState.score.custom, true);
    assert.equal(spiedState.balls.length, 2);

    const realService = createMatchService({ db: mock.db, logger: silentLogger });
    const state = await realService.getMatchState('demo');
    assert.equal(state.match.id, 'demo');
    assert.equal(state.score.total_runs, 5);
    assert.equal(state.score.legal_balls, 1);
    assert.equal(state.score.overs, '0.1');
    assert.equal(state.score.current_ball, 2);
    assert.deepEqual(state.balls.map((b) => b.seq), [1, 2]);
  });

  describe('recordBall', () => {
    it('persists ball via insertBallTx, recomputes score, and invokes onBallPersisted strictly after COMMIT', async () => {
      const mock = createMockDb();
      const published = [];

      const service = createMatchService({
        db: mock.db,
        logger: silentLogger,
        onBallPersisted: async (event) => {
          mock.events.push('ON_BALL_PERSISTED');
          published.push(event);
        },
      });

      const result = await service.recordBall('demo', {
        event_type: 'SIX',
        runs: 6,
        extras: 0,
        commentary: 'Launched over long-on!',
        seq: 999, // must be ignored
        innings: 2, // must be ignored
        total_runs: 100, // must be ignored
      });

      assert.equal(result.ball.seq, 1);
      assert.equal(result.ball.innings, 1);
      assert.equal(result.ball.total_runs, 6);
      assert.equal(result.score.total_runs, 6);
      assert.equal(result.score.overs, '0.1');

      assert.equal(published.length, 1);
      assert.deepEqual(Object.keys(published[0]).sort(), ['ball', 'matchId', 'score']);
      assert.equal(published[0].matchId, 'demo');
      assert.deepEqual(published[0].ball, result.ball);
      assert.deepEqual(published[0].score, result.score);

      const commitIdx = mock.events.indexOf('COMMIT');
      const publishIdx = mock.events.indexOf('ON_BALL_PERSISTED');
      assert.ok(commitIdx >= 0 && publishIdx > commitIdx);
    });

    it('keeps committed persistence successful when onBallPersisted throws or rejects', async () => {
      const mock = createMockDb();
      const logged = [];
      const logger = {
        error(msg) {
          logged.push(msg);
        },
      };

      const syncThrowService = createMatchService({
        db: mock.db,
        logger,
        onBallPersisted: () => {
          throw new Error('subscriber crashed');
        },
      });
      const r1 = await syncThrowService.recordBall('demo', {
        event_type: 'RUN',
        runs: 1,
        extras: 0,
      });
      assert.equal(r1.ball.seq, 1);
      assert.equal(r1.score.total_runs, 1);
      assert.equal(mock.ballRows.length, 1);

      const asyncRejectService = createMatchService({
        db: mock.db,
        logger,
        onBallPersisted: async () => {
          throw new Error('socket send failed');
        },
      });
      const r2 = await asyncRejectService.recordBall('demo', {
        event_type: 'FOUR',
        runs: 4,
        extras: 0,
      });
      assert.equal(r2.ball.seq, 2);
      assert.equal(r2.score.total_runs, 5);
      assert.equal(mock.ballRows.length, 2);
      assert.equal(logged.length, 2);
    });

    it('does not invoke onBallPersisted on unknown match, invalid delivery, or DB failure', async () => {
      let called = 0;
      const missingService = createMatchService({
        db: createMockDb().db,
        logger: silentLogger,
        onBallPersisted: () => {
          called += 1;
        },
      });

      await assert.rejects(
        () => missingService.recordBall('missing', { event_type: 'DOT', runs: 0, extras: 0 }),
        (err) => err instanceof AppError && err.statusCode === 404
      );
      await assert.rejects(
        () => missingService.recordBall('demo', { event_type: 'INVALID', runs: 0, extras: 0 }),
        (err) => err instanceof AppError && err.statusCode === 400
      );

      const failingService = createMatchService({
        db: createMockDb({ failInsert: new Error('db write crash') }).db,
        logger: silentLogger,
        onBallPersisted: () => {
          called += 1;
        },
      });
      await assert.rejects(
        () => failingService.recordBall('demo', { event_type: 'DOT', runs: 0, extras: 0 }),
        (err) =>
          err instanceof AppError &&
          err.statusCode === 500 &&
          !err.message.includes('db write crash')
      );

      assert.equal(called, 0);
    });
  });

  describe('setMatchStatus', () => {
    it('enforces valid lifecycle transitions and idempotent live -> live', async () => {
      assert.deepEqual(ALLOWED_STATUS_TRANSITIONS.completed, []);
      assert.deepEqual(ALLOWED_STATUS_TRANSITIONS.abandoned, []);

      const mock = createMockDb({
        matches: [
          { id: 'demo', title: 'Demo', status: 'scheduled' },
          { id: 'm2', title: 'Match 2', status: 'scheduled' },
        ],
      });
      const service = createMatchService({ db: mock.db, logger: silentLogger });

      const live = await service.setMatchStatus('demo', 'live');
      assert.equal(live.status, 'live');

      const stillLive = await service.setMatchStatus('demo', 'live');
      assert.equal(stillLive.status, 'live');

      const completed = await service.setMatchStatus('demo', 'completed');
      assert.equal(completed.status, 'completed');

      const abandoned = await service.setMatchStatus('m2', 'abandoned');
      assert.equal(abandoned.status, 'abandoned');
    });

    it('rejects transitions from terminal states and invalid transitions with 409', async () => {
      const mock = createMockDb({
        matches: [
          { id: 'sched', title: 'Scheduled', status: 'scheduled' },
          { id: 'done', title: 'Completed', status: 'completed' },
          { id: 'abnd', title: 'Abandoned', status: 'abandoned' },
        ],
      });
      const service = createMatchService({ db: mock.db, logger: silentLogger });

      await assert.rejects(
        () => service.setMatchStatus('sched', 'completed'),
        (err) => err instanceof AppError && err.statusCode === 409 && err.code === 'CONFLICT'
      );
      await assert.rejects(
        () => service.setMatchStatus('done', 'live'),
        (err) => err instanceof AppError && err.statusCode === 409 && err.code === 'CONFLICT'
      );
      await assert.rejects(
        () => service.setMatchStatus('abnd', 'live'),
        (err) => err instanceof AppError && err.statusCode === 409 && err.code === 'CONFLICT'
      );
      await assert.rejects(
        () => service.setMatchStatus('sched', 'bogus'),
        (err) => err instanceof AppError && err.statusCode === 400
      );
    });
  });

  it('masks unexpected database errors safely across read methods', async () => {
    const service = createMatchService({
      db: createMockDb({ failQuery: new Error('secret pg host connection reset') }).db,
      logger: silentLogger,
    });

    for (const call of [
      () => service.getMatch('demo'),
      () => service.listMatches(),
      () => service.getMatchState('demo'),
      () => service.setMatchStatus('demo', 'live'),
    ]) {
      await assert.rejects(
        call,
        (err) =>
          err instanceof AppError &&
          err.statusCode === 500 &&
          err.code === 'INTERNAL_ERROR' &&
          !err.message.includes('secret pg host')
      );
    }
  });
});
