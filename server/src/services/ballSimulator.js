import { getDemoFixture } from '../domain/demoLeague.js';
import { EVENT_TYPES, T20_OVERS, BALLS_PER_OVER } from '../domain/cricketRules.js';

export const DEFAULT_INTERVAL_MS = 3000;
export const MAX_WICKETS = 10;

const DELIVERY_WEIGHTS = Object.freeze([
  Object.freeze({ event_type: EVENT_TYPES.DOT, weight: 0.28 }),
  Object.freeze({ event_type: EVENT_TYPES.RUN, weight: 0.36 }),
  Object.freeze({ event_type: EVENT_TYPES.FOUR, weight: 0.12 }),
  Object.freeze({ event_type: EVENT_TYPES.SIX, weight: 0.06 }),
  Object.freeze({ event_type: EVENT_TYPES.WICKET, weight: 0.05 }),
  Object.freeze({ event_type: EVENT_TYPES.WIDE, weight: 0.04 }),
  Object.freeze({ event_type: EVENT_TYPES.NO_BALL, weight: 0.03 }),
  Object.freeze({ event_type: EVENT_TYPES.BYE, weight: 0.03 }),
  Object.freeze({ event_type: EVENT_TYPES.LEG_BYE, weight: 0.03 }),
]);

function validateMatchId(matchId) {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw new TypeError('matchId must be a non-empty string');
  }
  return matchId.trim();
}

function sampleUnit(rng) {
  const value = Number(rng());
  if (!Number.isFinite(value) || value < 0 || value >= 1) {
    throw new RangeError('rng must return a finite number in [0, 1)');
  }
  return value;
}

function pickWeightedEventType(rng, allowWicket) {
  const pool = allowWicket
    ? DELIVERY_WEIGHTS
    : DELIVERY_WEIGHTS.filter((entry) => entry.event_type !== EVENT_TYPES.WICKET);

  const totalWeight = pool.reduce((sum, entry) => sum + entry.weight, 0);
  const target = sampleUnit(rng) * totalWeight;

  let cumulative = 0;
  for (const entry of pool) {
    cumulative += entry.weight;
    if (target < cumulative) {
      return entry.event_type;
    }
  }
  return pool[pool.length - 1].event_type;
}

function extractCurrentInningsWickets(score) {
  if (!score || typeof score !== 'object') {
    return 0;
  }
  const inningsNumber = score.current_innings ?? 1;
  const inn1 = score.innings?.[1];
  const inn2 = score.innings?.[2];
  // Real computeScore() snapshot at innings break: innings 1 is all out and
  // innings 2 has zero deliveries yet, so the next delivery starts innings 2 at 0 wickets.
  if (
    inningsNumber === 1 &&
    Number.isInteger(inn1?.wickets) &&
    (inn1.wickets >= MAX_WICKETS || (score.max_overs === T20_OVERS && inn1.legal_balls >= T20_OVERS * BALLS_PER_OVER)) &&
    inn2 &&
    inn2.total_deliveries === 0
  ) {
    return 0;
  }
  const inningsWickets = score.innings?.[inningsNumber]?.wickets;
  if (Number.isInteger(inningsWickets) && inningsWickets >= 0) {
    return inningsWickets;
  }
  return Number.isInteger(score.wickets) && score.wickets >= 0 ? score.wickets : 0;
}

function isMatchTerminalStatus(status) {
  return status === 'completed' || status === 'abandoned';
}

function isScoreCompleted(score) {
  if (!score || typeof score !== 'object') {
    return false;
  }
  const inn1 = score.innings?.[1];
  const inn2 = score.innings?.[2];
  if (!inn2 || !Number.isInteger(inn2.total_deliveries) || inn2.total_deliveries <= 0) {
    return false;
  }
  if ((Number.isInteger(inn2.wickets) && inn2.wickets >= MAX_WICKETS) ||
      (score.max_overs === T20_OVERS && inn2.legal_balls >= T20_OVERS * BALLS_PER_OVER)) {
    return true;
  }
  if (
    Number.isInteger(inn1?.total_runs) &&
    Number.isInteger(inn2.total_runs) &&
    inn2.total_runs >= inn1.total_runs + 1
  ) {
    return true;
  }
  return false;
}

function buildDeliveryFields(eventType, rng) {
  switch (eventType) {
    case EVENT_TYPES.DOT:
      return { event_type: eventType, runs: 0, extras: 0, commentary: 'Dot ball, no run.' };
    case EVENT_TYPES.RUN: {
      const runs = 1 + Math.floor(sampleUnit(rng) * 3);
      return {
        event_type: eventType,
        runs,
        extras: 0,
        commentary: `${runs} run${runs === 1 ? '' : 's'} taken.`,
      };
    }
    case EVENT_TYPES.FOUR:
      return { event_type: eventType, runs: 4, extras: 0, commentary: 'Four runs! A boundary.' };
    case EVENT_TYPES.SIX:
      return { event_type: eventType, runs: 6, extras: 0, commentary: 'Six runs! The ball goes for six.' };
    case EVENT_TYPES.WICKET:
      return { event_type: eventType, runs: 0, extras: 0, commentary: 'WICKET! Big breakthrough.' };
    case EVENT_TYPES.WIDE:
      return { event_type: eventType, runs: 0, extras: 1, commentary: 'Wide ball, 1 extra.' };
    case EVENT_TYPES.NO_BALL: {
      const roll = sampleUnit(rng);
      let runs = 0;
      if (roll >= 0.95) runs = 6;
      else if (roll >= 0.8) runs = 4;
      else if (roll >= 0.5) runs = 1;
      return {
        event_type: eventType,
        runs,
        extras: 1,
        commentary: runs > 0 ? `No-ball! ${runs} bat run${runs === 1 ? '' : 's'} plus 1 extra.` : 'No-ball, 1 extra.',
      };
    }
    case EVENT_TYPES.BYE: {
      const extras = 1 + Math.floor(sampleUnit(rng) * 3);
      return {
        event_type: eventType,
        runs: 0,
        extras,
        commentary: `${extras} bye${extras === 1 ? '' : 's'} taken.`,
      };
    }
    case EVENT_TYPES.LEG_BYE: {
      const extras = 1 + Math.floor(sampleUnit(rng) * 3);
      return {
        event_type: eventType,
        runs: 0,
        extras,
        commentary: `${extras} leg bye${extras === 1 ? '' : 's'} taken.`,
      };
    }
    default:
      throw new TypeError(`Unsupported event type: ${String(eventType)}`);
  }
}

/**
 * Generates a single valid delivery input ({ event_type, runs, extras, commentary }).
 * Leaves total_runs, seq, innings, over_number, and ball_number to persistence/matchQueries.
 * Excludes WICKET once the current innings has reached 10 wickets.
 */
export function generateDelivery({ rng = Math.random, wickets = 0 } = {}) {
  if (typeof rng !== 'function') {
    throw new TypeError('rng must be a function');
  }
  if (!Number.isInteger(wickets) || wickets < 0) {
    throw new TypeError('wickets must be a non-negative integer');
  }

  const eventType = pickWeightedEventType(rng, wickets < MAX_WICKETS);
  return buildDeliveryFields(eventType, rng);
}

/**
 * Creates a per-match ball simulator using recursive setTimeout (never overlapping
 * ticks) and delegating persistence + post-commit events to matchService.
 */
export function createBallSimulator({
  matchService,
  intervalMs = DEFAULT_INTERVAL_MS,
  loopMatchId = null,
  onRoundStarted = () => {},
  rng = Math.random,
  logger = console,
} = {}) {
  if (
    !matchService ||
    typeof matchService.recordBall !== 'function' ||
    typeof matchService.getMatchState !== 'function'
  ) {
    throw new TypeError('matchService with recordBall and getMatchState methods is required');
  }
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new TypeError('intervalMs must be a positive integer');
  }
  if (typeof rng !== 'function') {
    throw new TypeError('rng must be a function');
  }
  if (!logger || typeof logger.error !== 'function') {
    throw new TypeError('logger with an error method is required');
  }

  const activeSimulators = new Map();

  function scheduleNextTick(entry, delayMs = intervalMs) {
    if (entry.stopping || activeSimulators.get(entry.matchId) !== entry) {
      return;
    }
    entry.timer = setTimeout(() => {
      runTick(entry);
    }, delayMs);
  }

  function runTick(entry) {
    entry.timer = null;

    if (entry.stopping || activeSimulators.get(entry.matchId) !== entry) {
      return;
    }

    const tickPromise = (async () => {
      const tickStarted = Date.now();
      try {
        if (entry.lastWickets === null) {
          const state = await matchService.getMatchState(entry.matchId);
          if (entry.stopping) {
            return;
          }
          if (entry.matchId === loopMatchId && state?.match?.status === 'completed') {
            await matchService.restartDemoRound();
            if (entry.stopping) return;
            entry.lastWickets = 0;
          } else if (isMatchTerminalStatus(state?.match?.status) || isScoreCompleted(state?.score)) {
            entry.stopping = true;
            if (activeSimulators.get(entry.matchId) === entry) {
              activeSimulators.delete(entry.matchId);
            }
            return;
          }
          if (entry.lastWickets === null) entry.lastWickets = extractCurrentInningsWickets(state?.score);
        }

        const delivery = generateDelivery({ rng, wickets: entry.lastWickets });
        const result = await matchService.recordBall(entry.matchId, delivery);

        if (result?.score) {
          if (isScoreCompleted(result.score) && entry.matchId === loopMatchId) {
            // The final delivery has been persisted, broadcast and settled before rollover.
            const nextRound = await matchService.restartDemoRound();
            if (nextRound) onRoundStarted({
              matchId: entry.matchId, roundNumber: nextRound.round_number, lastSeq: result.ball.seq,
              fixture: getDemoFixture(nextRound.fixture_index), previousResult: result.score.result ?? null,
            });
            entry.lastWickets = 0;
            return;
          }
          if (isScoreCompleted(result.score)) {
            entry.stopping = true;
            if (activeSimulators.get(entry.matchId) === entry) {
              activeSimulators.delete(entry.matchId);
            }
            return;
          }
          entry.lastWickets = extractCurrentInningsWickets(result.score);
        }
      } catch (err) {
        const code = err?.code || 'SIMULATOR_TICK_ERROR';
        logger.error(`[ballSimulator] Tick failed for match ${entry.matchId}: ${code}`);
        if (err?.statusCode === 409 && entry.matchId === loopMatchId) {
          // Reload authoritative round status on next tick (e.g. after a transient rollover failure).
          entry.lastWickets = null;
        } else if (err?.statusCode === 409) {
          entry.stopping = true;
          if (activeSimulators.get(entry.matchId) === entry) {
            activeSimulators.delete(entry.matchId);
          }
        }
      } finally {
        entry.inFlightPromise = null;
        if (!entry.stopping && activeSimulators.get(entry.matchId) === entry) {
          // Compensate for persistence duration without overlapping ticks.
          scheduleNextTick(entry, Math.max(0, intervalMs - (Date.now() - tickStarted)));
        }
      }
    })();

    entry.inFlightPromise = tickPromise;
  }

  function start(matchId) {
    const id = validateMatchId(matchId);
    const existing = activeSimulators.get(id);

    if (existing) {
      return {
        started: false,
        matchId: id,
        reason: existing.stopping ? 'stopping' : 'already_running',
      };
    }

    const entry = {
      matchId: id,
      stopping: false,
      timer: null,
      inFlightPromise: null,
      stopPromise: null,
      lastWickets: null,
    };

    activeSimulators.set(id, entry);
    scheduleNextTick(entry);

    return { started: true, matchId: id };
  }

  async function stop(matchId) {
    const id = validateMatchId(matchId);
    const entry = activeSimulators.get(id);

    if (!entry) {
      return { stopped: false, matchId: id, reason: 'not_running' };
    }

    if (entry.stopPromise) {
      await entry.stopPromise;
      return { stopped: false, matchId: id, reason: 'not_running' };
    }

    entry.stopping = true;
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }

    const pending = entry.inFlightPromise;
    entry.stopPromise = (async () => {
      try {
        if (pending) {
          await pending;
        }
      } finally {
        if (activeSimulators.get(id) === entry) {
          activeSimulators.delete(id);
        }
      }
    })();

    await entry.stopPromise;
    return { stopped: true, matchId: id };
  }

  async function stopAll() {
    const matchIds = [...activeSimulators.keys()];
    const results = await Promise.all(matchIds.map((id) => stop(id)));
    return {
      stopped: results.filter((result) => result.stopped).map((result) => result.matchId),
    };
  }

  function isRunning(matchId) {
    const id = validateMatchId(matchId);
    const entry = activeSimulators.get(id);
    return Boolean(entry && !entry.stopping);
  }

  function getActiveMatches() {
    const running = [];
    for (const [id, entry] of activeSimulators.entries()) {
      if (!entry.stopping) {
        running.push(id);
      }
    }
    return running;
  }

  return {
    start,
    stop,
    stopAll,
    isRunning,
    getActiveMatches,
  };
}
