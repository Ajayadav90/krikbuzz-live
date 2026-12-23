import { createMatchQueries } from './db/queries/matchQueries.js';
import { createMatchService } from './services/matchService.js';
import {
  DEFAULT_INTERVAL_MS,
  createBallSimulator,
} from './services/ballSimulator.js';

export const DEMO_MATCH_ID = 'demo';
const TERMINAL_MATCH_STATUSES = new Set(['completed', 'abandoned']);

export function getSafeErrorTag(err) {
  return err?.code || err?.name || 'ERROR';
}

function createShuttingDownResult(match = null) {
  return {
    match,
    startResult: {
      started: false,
      matchId: DEMO_MATCH_ID,
      reason: 'shutting_down',
    },
  };
}

/**
 * Wires matchQueries, matchService, and ballSimulator together using the
 * existing PostgreSQL pool without bypassing transactional persistence.
 */
export function createLiveEngine({
  pool,
  intervalMs = DEFAULT_INTERVAL_MS,
  onBallPersisted = () => {},
  rng,
  logger = console,
  createMatchQueriesFn = createMatchQueries,
  createMatchServiceFn = createMatchService,
  createBallSimulatorFn = createBallSimulator,
} = {}) {
  if (!pool) {
    throw new TypeError('PostgreSQL pool is required to initialize live engine');
  }

  const matchQueries = createMatchQueriesFn({ db: pool });
  const matchService = createMatchServiceFn({
    db: pool,
    matchQueries,
    onBallPersisted,
    logger,
  });
  const simulator = createBallSimulatorFn({
    matchService,
    intervalMs,
    rng,
    logger,
  });

  let stopping = false;
  let startupPromise = null;
  let stopPromise = null;

  /**
   * Verifies that match 'demo' exists, transitions it to 'live' via matchService,
   * and starts its simulator exactly once. Aborts safely if shutdown is requested
   * before or during initialization, and never starts the simulator on failure.
   */
  async function startDemoMatch() {
    if (stopping) {
      return createShuttingDownResult();
    }

    if (startupPromise) {
      return startupPromise;
    }

    const run = (async () => {
      const existingMatch = await matchService.getMatch(DEMO_MATCH_ID);
      if (stopping) {
        return createShuttingDownResult(existingMatch);
      }

      if (TERMINAL_MATCH_STATUSES.has(existingMatch?.status)) {
        return {
          match: existingMatch,
          startResult: {
            started: false,
            matchId: DEMO_MATCH_ID,
            reason: `match_${existingMatch.status}`,
          },
        };
      }

      const match = await matchService.setMatchStatus(DEMO_MATCH_ID, 'live');
      if (stopping) {
        return createShuttingDownResult(match);
      }

      const startResult = simulator.start(DEMO_MATCH_ID);
      return { match, startResult };
    })();

    startupPromise = run;
    try {
      return await run;
    } finally {
      if (startupPromise === run) {
        startupPromise = null;
      }
    }
  }

  /**
   * Prevents the simulator from starting, waits for any in-flight startup
   * initialization to settle, and then stops all active simulator timers.
   * Safe to call repeatedly or concurrently.
   */
  async function stop() {
    stopping = true;
    if (stopPromise) {
      return stopPromise;
    }

    stopPromise = (async () => {
      if (startupPromise) {
        try {
          await startupPromise;
        } catch {
          // Startup error is handled by the startup caller; continue shutdown safely.
        }
      }
      return simulator.stopAll();
    })();

    return stopPromise;
  }

  function isStopping() {
    return stopping;
  }

  return {
    matchQueries,
    matchService,
    simulator,
    startDemoMatch,
    stop,
    isStopping,
  };
}

/**
 * Creates an idempotent graceful shutdown handler that enforces strict ordering:
 * 1. Stop live engine (wait for in-flight startup + stop all simulators).
 * 2. Close WebSocket hub and connected clients (code 1001).
 * 3. Close HTTP server and release idle keep-alive connections when supported.
 * 4. Close PostgreSQL pool.
 * Defaults to setting process.exitCode rather than forcing process.exit().
 */
export function createGracefulShutdown({
  server,
  simulator = null,
  liveEngine = null,
  wsHub = null,
  closePoolFn,
  exitFn = (code) => {
    process.exitCode = code;
  },
  logger = console,
} = {}) {
  let shutdownPromise = null;

  return function shutdown(signal) {
    if (shutdownPromise) {
      logger.log(`[shutdown] Shutdown already in progress; ignoring duplicate ${signal}.`);
      return shutdownPromise;
    }

    logger.log(`[shutdown] Received ${signal}; stopping simulator, HTTP server, and PostgreSQL pool...`);

    shutdownPromise = (async () => {
      let exitCode = 0;

      if (liveEngine && typeof liveEngine.stop === 'function') {
        try {
          await liveEngine.stop();
        } catch (err) {
          exitCode = 1;
          logger.error(`[shutdown] Error stopping live engine: ${getSafeErrorTag(err)}`);
        }
      } else if (simulator) {
        try {
          await simulator.stopAll();
        } catch (err) {
          exitCode = 1;
          logger.error(`[shutdown] Error stopping simulator: ${getSafeErrorTag(err)}`);
        }
      }

      if (wsHub && typeof wsHub.close === 'function') {
        try {
          await wsHub.close();
        } catch (err) {
          exitCode = 1;
          logger.error(`[shutdown] Error closing WebSocket hub: ${getSafeErrorTag(err)}`);
        }
      }

      if (server && typeof server.close === 'function' && server.listening) {
        try {
          const closePromise = new Promise((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
          });
          if (typeof server.closeIdleConnections === 'function') {
            server.closeIdleConnections();
          }
          await closePromise;
        } catch (err) {
          exitCode = 1;
          logger.error(`[shutdown] Error closing HTTP server: ${getSafeErrorTag(err)}`);
        }
      }

      if (typeof closePoolFn === 'function') {
        try {
          await closePoolFn();
        } catch (err) {
          exitCode = 1;
          logger.error(`[shutdown] Error closing PostgreSQL pool: ${getSafeErrorTag(err)}`);
        }
      }

      exitFn(exitCode);
      return exitCode;
    })();

    return shutdownPromise;
  };
}
