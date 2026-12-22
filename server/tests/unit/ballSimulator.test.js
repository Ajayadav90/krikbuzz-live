import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_INTERVAL_MS,
  MAX_WICKETS,
  createBallSimulator,
  generateDelivery,
} from '../../src/services/ballSimulator.js';
import { ALL_EVENT_TYPES, EVENT_TYPES } from '../../src/domain/cricketRules.js';

function createSequenceRng(values) {
  let index = 0;
  return () => {
    const value = values[index % values.length];
    index += 1;
    return value;
  };
}

function createSilentLogger() {
  const errors = [];
  return {
    errors,
    error(msg) {
      errors.push(msg);
    },
  };
}

function createStubMatchService({
  initialWickets = 0,
  recordBallImpl = null,
  getMatchStateImpl = null,
} = {}) {
  const calls = [];
  const stateCalls = [];
  let seq = 0;
  let wickets = initialWickets;

  return {
    calls,
    stateCalls,
    async getMatchState(matchId) {
      stateCalls.push(matchId);
      if (getMatchStateImpl) {
        return getMatchStateImpl(matchId);
      }
      return {
        match: { id: matchId, status: 'live' },
        score: {
          current_innings: 1,
          wickets,
          innings: { 1: { wickets } },
        },
        balls: [],
      };
    },
    async recordBall(matchId, delivery) {
      calls.push({ matchId, delivery });
      if (recordBallImpl) {
        return recordBallImpl(matchId, delivery);
      }
      seq += 1;
      if (delivery.event_type === EVENT_TYPES.WICKET) {
        wickets += 1;
      }
      return {
        ball: { match_id: matchId, seq, ...delivery },
        score: {
          current_innings: 1,
          wickets,
          innings: { 1: { wickets } },
        },
      };
    },
  };
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('generateDelivery', () => {
  it('generates every canonical event type with valid runs/extras and omits total_runs', () => {
    // Cumulative weight thresholds (total 1.00):
    // DOT <0.28, RUN <0.64, FOUR <0.76, SIX <0.82, WICKET <0.87,
    // WIDE <0.91, NO_BALL <0.94, BYE <0.97, LEG_BYE <1.00
    const samples = [
      { rng: [0.0], expectedType: EVENT_TYPES.DOT, runs: 0, extras: 0 },
      { rng: [0.3, 0.0], expectedType: EVENT_TYPES.RUN, runs: 1, extras: 0 },
      { rng: [0.3, 0.5], expectedType: EVENT_TYPES.RUN, runs: 2, extras: 0 },
      { rng: [0.3, 0.9], expectedType: EVENT_TYPES.RUN, runs: 3, extras: 0 },
      { rng: [0.65], expectedType: EVENT_TYPES.FOUR, runs: 4, extras: 0 },
      { rng: [0.77], expectedType: EVENT_TYPES.SIX, runs: 6, extras: 0 },
      { rng: [0.83], expectedType: EVENT_TYPES.WICKET, runs: 0, extras: 0 },
      { rng: [0.88], expectedType: EVENT_TYPES.WIDE, runs: 0, extras: 1 },
      { rng: [0.92, 0.1], expectedType: EVENT_TYPES.NO_BALL, runs: 0, extras: 1 },
      { rng: [0.92, 0.6], expectedType: EVENT_TYPES.NO_BALL, runs: 1, extras: 1 },
      { rng: [0.92, 0.85], expectedType: EVENT_TYPES.NO_BALL, runs: 4, extras: 1 },
      { rng: [0.92, 0.98], expectedType: EVENT_TYPES.NO_BALL, runs: 6, extras: 1 },
      { rng: [0.95, 0.5], expectedType: EVENT_TYPES.BYE, runs: 0, extras: 2 },
      { rng: [0.98, 0.9], expectedType: EVENT_TYPES.LEG_BYE, runs: 0, extras: 3 },
    ];

    const seen = new Set();
    for (const s of samples) {
      const delivery = generateDelivery({ rng: createSequenceRng(s.rng), wickets: 0 });
      seen.add(delivery.event_type);
      assert.equal(delivery.event_type, s.expectedType);
      assert.equal(delivery.runs, s.runs);
      assert.equal(delivery.extras, s.extras);
      assert.equal('total_runs' in delivery, false);
      assert.equal('seq' in delivery, false);
      assert.equal(typeof delivery.commentary, 'string');
    }

    assert.deepEqual([...seen].sort(), [...ALL_EVENT_TYPES].sort());
  });

  it('never generates WICKET once wickets reaches 10', () => {
    for (let i = 0; i < 1000; i += 1) {
      const r = i / 1000;
      const delivery = generateDelivery({
        rng: () => r,
        wickets: MAX_WICKETS,
      });
      assert.notEqual(delivery.event_type, EVENT_TYPES.WICKET);
      assert.ok(ALL_EVENT_TYPES.includes(delivery.event_type));
      assert.equal('total_runs' in delivery, false);
    }
  });

  it('validates rng and wickets arguments', () => {
    assert.throws(() => generateDelivery({ rng: 'bad' }), /rng must be a function/);
    assert.throws(() => generateDelivery({ wickets: -1 }), /non-negative integer/);
    assert.throws(() => generateDelivery({ rng: () => 1 }), /\[0, 1\)/);
    assert.throws(() => generateDelivery({ rng: () => Number.NaN }), /\[0, 1\)/);
  });
});

describe('createBallSimulator', () => {
  it('validates factory dependencies and configuration defaults', () => {
    assert.equal(DEFAULT_INTERVAL_MS, 3000);
    assert.throws(() => createBallSimulator({}), /recordBall and getMatchState/);
    assert.throws(
      () => createBallSimulator({ matchService: { recordBall() {} } }),
      /recordBall and getMatchState/
    );
    assert.throws(
      () => createBallSimulator({ matchService: createStubMatchService(), intervalMs: 0 }),
      /positive integer/
    );
    assert.throws(
      () => createBallSimulator({ matchService: createStubMatchService(), intervalMs: 1.5 }),
      /positive integer/
    );
    assert.throws(
      () => createBallSimulator({ matchService: createStubMatchService(), rng: null }),
      /rng must be a function/
    );
    assert.throws(
      () => createBallSimulator({ matchService: createStubMatchService(), logger: {} }),
      /logger with an error method/
    );
  });

  it('starts, prevents duplicate loops for the same match, and manages independent matches', async () => {
    const matchService = createStubMatchService();
    const sim = createBallSimulator({
      matchService,
      intervalMs: 15,
      rng: () => 0.1, // DOT
      logger: createSilentLogger(),
    });

    const firstStart = sim.start('demo');
    const dupStart = sim.start('demo');
    const secondMatchStart = sim.start('match-2');

    assert.deepEqual(firstStart, { started: true, matchId: 'demo' });
    assert.deepEqual(dupStart, { started: false, matchId: 'demo', reason: 'already_running' });
    assert.deepEqual(secondMatchStart, { started: true, matchId: 'match-2' });
    assert.equal(sim.isRunning('demo'), true);
    assert.equal(sim.isRunning('match-2'), true);
    assert.deepEqual(sim.getActiveMatches().sort(), ['demo', 'match-2']);

    await waitMs(45);

    const stopDemo = await sim.stop('demo');
    assert.deepEqual(stopDemo, { stopped: true, matchId: 'demo' });
    assert.equal(sim.isRunning('demo'), false);
    assert.equal(sim.isRunning('match-2'), true);
    assert.deepEqual(sim.getActiveMatches(), ['match-2']);

    const demoCountAfterStop = matchService.calls.filter((c) => c.matchId === 'demo').length;
    const match2CountAtStop = matchService.calls.filter((c) => c.matchId === 'match-2').length;

    await waitMs(45);

    // demo stopped generating; match-2 continued independently
    assert.equal(
      matchService.calls.filter((c) => c.matchId === 'demo').length,
      demoCountAfterStop
    );
    assert.ok(
      matchService.calls.filter((c) => c.matchId === 'match-2').length > match2CountAtStop
    );

    const stopAllResult = await sim.stopAll();
    assert.deepEqual(stopAllResult, { stopped: ['match-2'] });
    assert.deepEqual(sim.getActiveMatches(), []);
  });

  it('never overlaps recordBall calls during slow database operations (recursive setTimeout)', async () => {
    let activeCalls = 0;
    let maxConcurrent = 0;
    let callCount = 0;

    const matchService = createStubMatchService({
      async recordBallImpl(matchId, delivery) {
        activeCalls += 1;
        maxConcurrent = Math.max(maxConcurrent, activeCalls);
        callCount += 1;
        await waitMs(40); // slower than intervalMs (10ms)
        activeCalls -= 1;
        return {
          ball: { match_id: matchId, seq: callCount, ...delivery },
          score: { current_innings: 1, wickets: 0, innings: { 1: { wickets: 0 } } },
        };
      },
    });

    const sim = createBallSimulator({
      matchService,
      intervalMs: 10,
      rng: () => 0.1,
      logger: createSilentLogger(),
    });

    sim.start('demo');
    try {
      await waitMs(130);
    } finally {
      await sim.stop('demo');
    }

    assert.equal(maxConcurrent, 1);
    assert.ok(callCount >= 2);
  });

  it('recovers from transient recordBall errors without stopping the simulator loop', async () => {
    let attempts = 0;
    const logger = createSilentLogger();

    const matchService = createStubMatchService({
      async recordBallImpl(matchId, delivery) {
        attempts += 1;
        if (attempts <= 2) {
          const err = new Error('transient db glitch');
          err.code = 'ECONNRESET';
          throw err;
        }
        return {
          ball: { match_id: matchId, seq: attempts - 2, ...delivery },
          score: { current_innings: 1, wickets: 0, innings: { 1: { wickets: 0 } } },
        };
      },
    });

    const sim = createBallSimulator({
      matchService,
      intervalMs: 10,
      rng: () => 0.1,
      logger,
    });

    sim.start('demo');
    try {
      await waitMs(90);
    } finally {
      await sim.stop('demo');
    }

    assert.ok(attempts >= 3, `Expected recovery after transient errors, got ${attempts}`);
    assert.equal(logger.errors.length, 2);
    assert.ok(logger.errors[0].includes('ECONNRESET'));
    assert.equal(logger.errors[0].includes('transient db glitch'), false);
  });

  it('waits for in-flight delivery operation during stop() and makes repeated stop() calls safe', async () => {
    let inFlightFinished = false;
    let releaseDbWrite;
    const dbWriteStarted = new Promise((resolve) => {
      // resolved when recordBall starts
      releaseDbWrite = resolve;
    });
    let finishDbWrite;

    const matchService = createStubMatchService({
      async recordBallImpl(matchId, delivery) {
        releaseDbWrite();
        await new Promise((resolve) => {
          finishDbWrite = resolve;
        });
        inFlightFinished = true;
        return {
          ball: { match_id: matchId, seq: 1, ...delivery },
          score: { current_innings: 1, wickets: 0, innings: { 1: { wickets: 0 } } },
        };
      },
    });

    const sim = createBallSimulator({
      matchService,
      intervalMs: 10,
      rng: () => 0.1,
      logger: createSilentLogger(),
    });

    sim.start('demo');
    try {
      await dbWriteStarted;

      const stopPromise1 = sim.stop('demo');
      const stopPromise2 = sim.stop('demo');

      // Starting while stop is awaiting in-flight write must not launch a duplicate loop
      assert.deepEqual(sim.start('demo'), {
        started: false,
        matchId: 'demo',
        reason: 'stopping',
      });

      assert.equal(inFlightFinished, false);
      finishDbWrite();

      const [r1, r2] = await Promise.all([stopPromise1, stopPromise2]);
      assert.equal(inFlightFinished, true);
      assert.deepEqual(r1, { stopped: true, matchId: 'demo' });
      assert.deepEqual(r2, { stopped: false, matchId: 'demo', reason: 'not_running' });

      const stopAgain = await sim.stop('demo');
      assert.deepEqual(stopAgain, { stopped: false, matchId: 'demo', reason: 'not_running' });
      assert.equal(sim.isRunning('demo'), false);
    } finally {
      if (finishDbWrite) finishDbWrite();
      await sim.stopAll();
    }
  });

  it('reads initial wickets from getMatchState and avoids wickets when already at 10', async () => {
    const matchService = createStubMatchService({ initialWickets: 10 });
    const sim = createBallSimulator({
      matchService,
      intervalMs: 10,
      rng: () => 0.85, // would be WICKET if wickets < 10
      logger: createSilentLogger(),
    });

    sim.start('demo');
    await waitMs(45);
    await sim.stop('demo');

    assert.equal(matchService.stateCalls.length, 1);
    assert.ok(matchService.calls.length >= 1);
    for (const call of matchService.calls) {
      assert.notEqual(call.delivery.event_type, EVENT_TYPES.WICKET);
    }
  });
});
