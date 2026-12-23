import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEMO_MATCH_ID,
  createGracefulShutdown,
  createLiveEngine,
} from '../../src/liveEngine.js';
import { DEFAULT_INTERVAL_MS } from '../../src/services/ballSimulator.js';
import { AppError } from '../../src/utils/errors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_DIR = path.resolve(__dirname, '../..');

function createSilentLogger() {
  const logs = [];
  const errors = [];
  return {
    logs,
    errors,
    log(msg) {
      logs.push(msg);
    },
    error(msg) {
      errors.push(msg);
    },
  };
}

function createFakePool({ match = { id: 'demo', title: 'Krikbuzz Demo Match', status: 'scheduled' } } = {}) {
  let currentMatch = match ? { ...match } : null;
  const calls = [];

  return {
    calls,
    async query(sql, params = []) {
      const normalized = sql.trim().replace(/\s+/g, ' ');
      calls.push({ sql: normalized, params });

      if (normalized.includes('FROM matches WHERE id = $1')) {
        return { rows: currentMatch && currentMatch.id === params[0] ? [{ ...currentMatch }] : [] };
      }
      if (normalized.startsWith('UPDATE matches SET status = $2')) {
        if (!currentMatch || currentMatch.id !== params[0]) return { rows: [] };
        currentMatch = { ...currentMatch, status: params[1] };
        return { rows: [{ ...currentMatch }] };
      }
      if (normalized.includes('FROM balls WHERE match_id = $1')) {
        return { rows: [] };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query() {
          return { rows: [] };
        },
        release() {},
      };
    },
    getMatch: () => currentMatch,
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('createLiveEngine', () => {
  it('requires a PostgreSQL pool', () => {
    assert.throws(() => createLiveEngine({}), /PostgreSQL pool is required/);
  });

  it('wires matchQueries, matchService, and ballSimulator with the default 3-second interval', () => {
    const pool = createFakePool();
    const captured = {};

    const engine = createLiveEngine({
      pool,
      logger: createSilentLogger(),
      createMatchQueriesFn: (args) => {
        captured.queriesArgs = args;
        return { kind: 'queries' };
      },
      createMatchServiceFn: (args) => {
        captured.serviceArgs = args;
        return { kind: 'service' };
      },
      createBallSimulatorFn: (args) => {
        captured.simulatorArgs = args;
        return { start() {}, async stopAll() {} };
      },
    });

    assert.equal(DEMO_MATCH_ID, 'demo');
    assert.equal(captured.queriesArgs.db, pool);
    assert.equal(captured.serviceArgs.db, pool);
    assert.equal(captured.serviceArgs.matchQueries, engine.matchQueries);
    assert.equal(captured.simulatorArgs.matchService, engine.matchService);
    assert.equal(captured.simulatorArgs.intervalMs, DEFAULT_INTERVAL_MS);
    assert.equal(DEFAULT_INTERVAL_MS, 3000);
  });

  it('verifies demo match exists, transitions it to live, and starts simulator exactly once', async () => {
    const pool = createFakePool({
      match: { id: 'demo', title: 'Krikbuzz Demo Match', status: 'scheduled' },
    });
    const engine = createLiveEngine({
      pool,
      intervalMs: 60_000,
      logger: createSilentLogger(),
    });

    try {
      const first = await engine.startDemoMatch();
      assert.equal(first.match.id, 'demo');
      assert.equal(first.match.status, 'live');
      assert.deepEqual(first.startResult, { started: true, matchId: 'demo' });
      assert.equal(engine.simulator.isRunning('demo'), true);
      assert.equal(pool.getMatch().status, 'live');

      const second = await engine.startDemoMatch();
      assert.equal(second.match.status, 'live');
      assert.deepEqual(second.startResult, {
        started: false,
        matchId: 'demo',
        reason: 'already_running',
      });
      assert.deepEqual(engine.simulator.getActiveMatches(), ['demo']);
    } finally {
      await engine.stop();
    }
  });

  it('never starts simulator when demo match does not exist', async () => {
    const pool = createFakePool({ match: null });
    const engine = createLiveEngine({
      pool,
      intervalMs: 60_000,
      logger: createSilentLogger(),
    });

    await assert.rejects(
      () => engine.startDemoMatch(),
      (err) => err instanceof AppError && err.statusCode === 404
    );
    assert.equal(engine.simulator.isRunning('demo'), false);
    assert.deepEqual(engine.simulator.getActiveMatches(), []);
  });

  it('allows completed and abandoned demo matches to start up safely without transitioning or starting simulator', async () => {
    for (const terminalStatus of ['completed', 'abandoned']) {
      const pool = createFakePool({
        match: { id: 'demo', title: 'Krikbuzz Demo Match', status: terminalStatus },
      });
      const engine = createLiveEngine({
        pool,
        intervalMs: 60_000,
        logger: createSilentLogger(),
      });

      const result = await engine.startDemoMatch();
      assert.equal(result.match.id, 'demo');
      assert.equal(result.match.status, terminalStatus);
      assert.deepEqual(result.startResult, {
        started: false,
        matchId: 'demo',
        reason: `match_${terminalStatus}`,
      });
      assert.equal(engine.simulator.isRunning('demo'), false);
      assert.deepEqual(engine.simulator.getActiveMatches(), []);
      assert.equal(pool.getMatch().status, terminalStatus);
      // Confirm no UPDATE matches statement was ever attempted.
      assert.equal(
        pool.calls.some((c) => c.sql.startsWith('UPDATE matches')),
        false
      );

      // Confirm lifecycle rules remain strict: terminal matches cannot be restarted via setMatchStatus.
      await assert.rejects(
        () => engine.matchService.setMatchStatus('demo', 'live'),
        (err) => err instanceof AppError && err.statusCode === 409
      );
      assert.equal(pool.getMatch().status, terminalStatus);
    }
  });

  it('preserves existing startup behavior when demo match is already live', async () => {
    const pool = createFakePool({
      match: { id: 'demo', title: 'Krikbuzz Demo Match', status: 'live' },
    });
    const engine = createLiveEngine({
      pool,
      intervalMs: 60_000,
      logger: createSilentLogger(),
    });

    try {
      const first = await engine.startDemoMatch();
      assert.equal(first.match.status, 'live');
      assert.deepEqual(first.startResult, { started: true, matchId: 'demo' });
      assert.equal(engine.simulator.isRunning('demo'), true);

      const second = await engine.startDemoMatch();
      assert.deepEqual(second.startResult, {
        started: false,
        matchId: 'demo',
        reason: 'already_running',
      });
    } finally {
      await engine.stop();
    }
  });

  it('propagates unexpected simulator start failures instead of swallowing them', async () => {
    const pool = createFakePool({
      match: { id: 'demo', title: 'Krikbuzz Demo Match', status: 'live' },
    });
    const engine = createLiveEngine({
      pool,
      logger: createSilentLogger(),
      createBallSimulatorFn: () => ({
        start() {
          throw new Error('unexpected simulator failure');
        },
        async stopAll() {
          return { stopped: [] };
        },
        isRunning: () => false,
        getActiveMatches: () => [],
      }),
    });

    await assert.rejects(
      () => engine.startDemoMatch(),
      /unexpected simulator failure/
    );
  });

  it('never starts simulator when database initialization query fails', async () => {
    const failingPool = {
      async query() {
        throw new Error('pg connection refused with secret host');
      },
      async connect() {
        throw new Error('unused');
      },
    };
    const engine = createLiveEngine({
      pool: failingPool,
      intervalMs: 60_000,
      logger: createSilentLogger(),
    });

    await assert.rejects(
      () => engine.startDemoMatch(),
      (err) => err instanceof AppError && err.statusCode === 500
    );
    assert.equal(engine.simulator.isRunning('demo'), false);
  });

  it('prevents simulator from starting and waits for in-flight startup before closing pool when shutdown races startup', async () => {
    const statusGate = createDeferred();
    const startupEntered = createDeferred();
    const events = [];
    let simulatorStarts = 0;

    const engine = createLiveEngine({
      pool: createFakePool(),
      logger: createSilentLogger(),
      createMatchServiceFn: () => ({
        async getMatch(id) {
          events.push('getMatch');
          return { id, status: 'scheduled' };
        },
        async setMatchStatus(id, status) {
          events.push('setMatchStatus:start');
          startupEntered.resolve();
          await statusGate.promise;
          events.push('setMatchStatus:end');
          return { id, status };
        },
        async getMatchState(id) {
          return { match: { id, status: 'live' }, score: {}, balls: [] };
        },
        async recordBall() {},
      }),
      createBallSimulatorFn: () => ({
        start() {
          simulatorStarts += 1;
          events.push('simulator.start');
          return { started: true, matchId: 'demo' };
        },
        async stopAll() {
          events.push('simulator.stopAll');
          return { stopped: [] };
        },
        isRunning: () => false,
        getActiveMatches: () => [],
      }),
    });

    const shutdown = createGracefulShutdown({
      server: {
        listening: true,
        close(cb) {
          events.push('server.close');
          cb();
        },
        closeIdleConnections() {
          events.push('server.closeIdleConnections');
        },
      },
      liveEngine: engine,
      closePoolFn: async () => {
        events.push('pool.close');
      },
      exitFn: () => {},
      logger: createSilentLogger(),
    });

    const startPromise = engine.startDemoMatch();
    await startupEntered.promise;

    const shutdownPromise = shutdown('SIGTERM');
    assert.equal(engine.isStopping(), true);
    // Pool must NOT have closed while setMatchStatus is still running.
    assert.equal(events.includes('pool.close'), false);

    statusGate.resolve();
    const [startResult, exitCode] = await Promise.all([startPromise, shutdownPromise]);

    assert.equal(exitCode, 0);
    assert.equal(simulatorStarts, 0);
    assert.deepEqual(startResult.startResult, {
      started: false,
      matchId: 'demo',
      reason: 'shutting_down',
    });

    // Startup completed strictly before simulator.stopAll, server.close, and pool.close.
    assert.deepEqual(events, [
      'getMatch',
      'setMatchStatus:start',
      'setMatchStatus:end',
      'simulator.stopAll',
      'server.close',
      'server.closeIdleConnections',
      'pool.close',
    ]);

    // Calling startDemoMatch again after shutdown must remain a safe no-op.
    const lateStart = await engine.startDemoMatch();
    assert.equal(simulatorStarts, 0);
    assert.equal(lateStart.startResult.reason, 'shutting_down');
  });

  it('prevents HTTP server from binding when demo initialization fails in server startup', async () => {
    // Pick an ephemeral free port, then verify nothing starts listening on startup failure.
    const probe = net.createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));

    const child = spawn('node', ['src/index.js'], {
      cwd: SERVER_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(port),
        // Invalid unreachable URL with short timeout (never printed).
        DATABASE_URL: 'postgresql://127.0.0.1:1/nonexistent_db',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    const exitCode = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('server did not exit on startup failure'));
      }, 8000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    assert.equal(exitCode, 1);
    assert.match(stderr, /Failed to start demo live match engine/);
    assert.equal(stderr.includes('nonexistent_db'), false);
  });
});

describe('createGracefulShutdown', () => {
  it('stops simulator, calls closeIdleConnections, awaits server.close, then closes pool', async () => {
    const order = [];
    const exits = [];
    const logger = createSilentLogger();

    const simulator = {
      async stopAll() {
        order.push('simulator.stopAll:start');
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push('simulator.stopAll:end');
      },
    };

    const server = {
      listening: true,
      close(cb) {
        order.push('server.close:start');
        setTimeout(() => {
          this.listening = false;
          order.push('server.close:end');
          cb();
        }, 10);
      },
      closeIdleConnections() {
        order.push('server.closeIdleConnections');
      },
    };

    const shutdown = createGracefulShutdown({
      server,
      simulator,
      closePoolFn: async () => {
        order.push('pool.close');
      },
      exitFn: (code) => exits.push(code),
      logger,
    });

    const code = await shutdown('SIGTERM');
    assert.equal(code, 0);
    assert.deepEqual(exits, [0]);
    assert.deepEqual(order, [
      'simulator.stopAll:start',
      'simulator.stopAll:end',
      'server.close:start',
      'server.closeIdleConnections',
      'server.close:end',
      'pool.close',
    ]);
  });

  it('continues cleanup and exits 1 on server.close callback error', async () => {
    const order = [];
    const exits = [];
    const logger = createSilentLogger();

    const shutdown = createGracefulShutdown({
      server: {
        listening: true,
        close(cb) {
          order.push('server.close');
          const err = new Error('secret socket path detail');
          err.code = 'ERR_SERVER_NOT_RUNNING';
          cb(err);
        },
      },
      simulator: {
        async stopAll() {
          order.push('simulator.stopAll');
        },
      },
      closePoolFn: async () => {
        order.push('pool.close');
      },
      exitFn: (code) => exits.push(code),
      logger,
    });

    const code = await shutdown('SIGTERM');
    assert.equal(code, 1);
    assert.deepEqual(exits, [1]);
    assert.deepEqual(order, ['simulator.stopAll', 'server.close', 'pool.close']);
    assert.equal(logger.errors.length, 1);
    assert.ok(logger.errors[0].includes('ERR_SERVER_NOT_RUNNING'));
    assert.equal(logger.errors[0].includes('secret socket path'), false);
  });

  it('handles database pool close error safely and returns exit code 1', async () => {
    const exits = [];
    const logger = createSilentLogger();

    const shutdown = createGracefulShutdown({
      server: {
        listening: true,
        close(cb) {
          cb();
        },
      },
      simulator: {
        async stopAll() {},
      },
      closePoolFn: async () => {
        const err = new Error('pool host secret detail');
        err.code = 'POOL_CLOSE_FAIL';
        throw err;
      },
      exitFn: (code) => exits.push(code),
      logger,
    });

    const code = await shutdown('SIGINT');
    assert.equal(code, 1);
    assert.deepEqual(exits, [1]);
    assert.equal(logger.errors.length, 1);
    assert.ok(logger.errors[0].includes('POOL_CLOSE_FAIL'));
    assert.equal(logger.errors[0].includes('pool host secret'), false);
  });

  it('handles shutdown cleanly when no simulator exists and when server is not listening', async () => {
    const order = [];
    const exits = [];

    const shutdown = createGracefulShutdown({
      server: {
        listening: false,
        close() {
          order.push('server.close');
        },
      },
      simulator: null,
      liveEngine: null,
      closePoolFn: async () => {
        order.push('pool.close');
      },
      exitFn: (code) => exits.push(code),
      logger: createSilentLogger(),
    });

    const code = await shutdown('SIGTERM');
    assert.equal(code, 0);
    assert.deepEqual(exits, [0]);
    assert.deepEqual(order, ['pool.close']);
  });

  it('handles repeated shutdown signals idempotently including after cleanup errors', async () => {
    let stopAllCalls = 0;
    let serverCloseCalls = 0;
    let poolCloseCalls = 0;
    const exits = [];
    const logger = createSilentLogger();

    const shutdown = createGracefulShutdown({
      server: {
        listening: true,
        close(cb) {
          serverCloseCalls += 1;
          cb();
        },
      },
      simulator: {
        async stopAll() {
          stopAllCalls += 1;
          await new Promise((resolve) => setTimeout(resolve, 10));
          const err = new Error('internal fail');
          err.code = 'SIM_STOP_ERR';
          throw err;
        },
      },
      closePoolFn: async () => {
        poolCloseCalls += 1;
      },
      exitFn: (code) => exits.push(code),
      logger,
    });

    const [c1, c2, c3] = await Promise.all([
      shutdown('SIGINT'),
      shutdown('SIGTERM'),
      shutdown('SIGINT'),
    ]);

    assert.deepEqual([c1, c2, c3], [1, 1, 1]);
    assert.equal(stopAllCalls, 1);
    assert.equal(serverCloseCalls, 1);
    assert.equal(poolCloseCalls, 1);
    assert.deepEqual(exits, [1]);
    assert.equal(logger.logs.filter((l) => l.includes('ignoring duplicate')).length, 2);

    // Calling again after settlement returns the same failed code without re-running cleanup.
    const lateCode = await shutdown('SIGTERM');
    assert.equal(lateCode, 1);
    assert.equal(stopAllCalls, 1);
  });

  it('sets process.exitCode by default instead of calling process.exit()', async () => {
    const previousExitCode = process.exitCode;
    const originalExit = process.exit;
    let processExitCalled = false;

    process.exit = () => {
      processExitCalled = true;
    };

    try {
      process.exitCode = undefined;
      const shutdown = createGracefulShutdown({
        server: { listening: false, close() {} },
        simulator: { async stopAll() {} },
        closePoolFn: async () => {
          const err = new Error('close fail');
          err.code = 'CLOSE_FAIL';
          throw err;
        },
        logger: createSilentLogger(),
      });

      const code = await shutdown('SIGTERM');
      assert.equal(code, 1);
      assert.equal(processExitCalled, false);
      assert.equal(process.exitCode, 1);
    } finally {
      process.exit = originalExit;
      process.exitCode = previousExitCode;
    }
  });
});
