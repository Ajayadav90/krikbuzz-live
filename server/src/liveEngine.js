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
  loopDemo = false,
  onRoundStarted = () => {},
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
    loopMatchId: loopDemo ? DEMO_MATCH_ID : null,
    onRoundStarted,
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

      if (loopDemo && existingMatch.status === 'completed') {
        const match = await matchService.restartDemoRound() ?? await matchService.getMatch(DEMO_MATCH_ID);
        if (stopping) return createShuttingDownResult(match);
        return { match, startResult: simulator.start(DEMO_MATCH_ID) };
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

  async function startSimulation(matchId) {
    if (stopping) return { started: false, matchId, reason: 'shutting_down' };
    if (matchId === DEMO_MATCH_ID) return (await startDemoMatch()).startResult;
    const match = await matchService.getMatch(matchId);
    if (TERMINAL_MATCH_STATUSES.has(match.status)) {
      return { started: false, matchId, reason: `match_${match.status}` };
    }
    await matchService.setMatchStatus(matchId, 'live');
    if (stopping) return { started: false, matchId, reason: 'shutting_down' };
    return simulator.start(matchId);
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
    startSimulation,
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
export const DEFAULT_FATAL_SHUTDOWN_TIMEOUT_MS = 10_000;

export function createGracefulShutdown({
  server,
  simulator = null,
  liveEngine = null,
  wsHub = null,
  closePoolFn,
  exitFn = (code) => {
    process.exitCode = code;
  },
  forceExitFn = (code) => {
    process.exit(code);
  },
  fatalTimeoutMs = DEFAULT_FATAL_SHUTDOWN_TIMEOUT_MS,
  logger = console,
} = {}) {
  let shutdownPromise = null;
  let exitCode = 0;
  let failsafeTimer = null;
  let serverClosePromise = null;

  function startServerClose({ forceAllConnections = false } = {}) {
    if (!server || typeof server.close !== 'function' || !server.listening) {
      return serverClosePromise;
    }
    if (!serverClosePromise) {
      serverClosePromise = new Promise((resolve) => {
        server.close((err) => resolve(err || null));
      });
    }
    if (forceAllConnections && typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    } else if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    return serverClosePromise;
  }

  function armFailsafeTimer() {
    if (failsafeTimer !== null || !Number.isInteger(fatalTimeoutMs) || fatalTimeoutMs < 1) {
      return;
    }
    failsafeTimer = setTimeout(() => {
      failsafeTimer = null;
      try {
        logger.error('[shutdown] Fatal shutdown timed out; forcing exit with code 1.');
      } catch {
        // Ignore logger errors during forced exit.
      }
      forceExitFn(1);
    }, fatalTimeoutMs);
    failsafeTimer.unref?.();
  }

  function clearFailsafeTimer() {
    if (failsafeTimer !== null) {
      clearTimeout(failsafeTimer);
      failsafeTimer = null;
    }
  }

  return function shutdown(signal, { exitCode: requestedExitCode = 0, fatal = false } = {}) {
    if (requestedExitCode !== 0 && exitCode === 0) {
      exitCode = requestedExitCode;
    }

    if (fatal) {
      exitCode = 1;
      // Stop accepting new HTTP requests and drop active connections immediately on fatal failure.
      startServerClose({ forceAllConnections: true });
      armFailsafeTimer();
    }

    if (shutdownPromise) {
      logger.log(`[shutdown] Shutdown already in progress; ignoring duplicate ${signal}.`);
      return shutdownPromise;
    }

    logger.log(`[shutdown] Received ${signal}; stopping simulator, HTTP server, and PostgreSQL pool...`);

    shutdownPromise = (async () => {
      try {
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

        const pendingServerClose = startServerClose({ forceAllConnections: fatal });
        if (pendingServerClose) {
          const serverCloseErr = await pendingServerClose;
          if (serverCloseErr) {
            exitCode = 1;
            logger.error(`[shutdown] Error closing HTTP server: ${getSafeErrorTag(serverCloseErr)}`);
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
      } finally {
        clearFailsafeTimer();
      }

      exitFn(exitCode);
      return exitCode;
    })();

    return shutdownPromise;
  };
}

/**
 * Attaches safe process-level handlers for unhandledRejection and uncaughtException.
 * Logs only safe error tags (never raw messages/stacks that might leak secrets),
 * marks exitCode=1, and triggers the existing idempotent graceful shutdown once.
 */
export function registerFatalHandlers({
  onFatal,
  logger = console,
  proc = process,
} = {}) {
  if (typeof onFatal !== 'function') {
    throw new TypeError('onFatal callback is required');
  }

  function handleFatal(eventName, err) {
    try {
      logger?.error?.(`[fatal] ${eventName}: ${getSafeErrorTag(err)}`);
    } catch {
      // Never throw while reporting a fatal error.
    }
    try {
      proc.exitCode = 1;
    } catch {
      // Ignore readonly exitCode in synthetic mocks.
    }
    try {
      const result = onFatal(eventName, err);
      if (result && typeof result.catch === 'function') {
        result.catch((shutdownErr) => {
          try {
            logger?.error?.(`[fatal] Shutdown failed after ${eventName}: ${getSafeErrorTag(shutdownErr)}`);
          } catch {
            // Ignore logger failure during fatal exit.
          }
        });
      }
    } catch (shutdownErr) {
      try {
        logger?.error?.(`[fatal] Shutdown threw after ${eventName}: ${getSafeErrorTag(shutdownErr)}`);
      } catch {
        // Ignore logger failure during fatal exit.
      }
    }
  }

  const onUnhandledRejection = (reason) => handleFatal('UNHANDLED_REJECTION', reason);
  const onUncaughtException = (err) => handleFatal('UNCAUGHT_EXCEPTION', err);

  proc.on('unhandledRejection', onUnhandledRejection);
  proc.on('uncaughtException', onUncaughtException);

  return function unregister() {
    proc.off?.('unhandledRejection', onUnhandledRejection);
    proc.off?.('uncaughtException', onUncaughtException);
  };
}
