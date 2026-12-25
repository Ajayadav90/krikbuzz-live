import { AppError } from '../utils/errors.js';
import { buildInningsSummaryContext } from '../ai/matchContext.js';
import { normalizeAnswerText } from '../ai/assistantPolicy.js';
import {
  SUMMARY_UNAVAILABLE_MESSAGE,
  buildNotStartedSummary,
} from '../ai/inningsSummaryPolicy.js';

export const DEFAULT_SUMMARY_CACHE_MAX_ENTRIES = 100;
export const DEFAULT_SUMMARY_TTL_MS = 30_000;

function getSafeErrorTag(err) {
  return err?.code || err?.name || 'ERROR';
}

function isTerminalInningsStatus(status) {
  return status === 'completed' || status === 'abandoned';
}

/**
 * Bounded in-memory cache for innings summaries:
 * - Strictly capped at `maxEntries` (default 100).
 * - Completed/abandoned innings entries remain cached until evicted (expiresAt = null).
 * - In-progress innings entries expire after `ttlMs` (default 30s).
 * - Expired entries are pruned before oldest-entry eviction; hits refresh LRU position.
 */
export function createSummaryCache({
  maxEntries = DEFAULT_SUMMARY_CACHE_MAX_ENTRIES,
  ttlMs = DEFAULT_SUMMARY_TTL_MS,
  nowFn = Date.now,
} = {}) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new TypeError('maxEntries must be a positive integer');
  }
  if (!Number.isInteger(ttlMs) || ttlMs < 1) {
    throw new TypeError('ttlMs must be a positive integer');
  }
  if (typeof nowFn !== 'function') {
    throw new TypeError('nowFn must be a function');
  }

  const entries = new Map();

  function pruneExpired(now = nowFn()) {
    let removed = 0;
    for (const [key, entry] of entries.entries()) {
      if (entry.expiresAt !== null && entry.expiresAt <= now) {
        entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  function get(key, now = nowFn()) {
    const entry = entries.get(key);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt !== null && entry.expiresAt <= now) {
      entries.delete(key);
      return null;
    }
    // Refresh LRU order on read.
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }

  function set(key, value, { isTerminal = false } = {}, now = nowFn()) {
    if (entries.has(key)) {
      entries.delete(key);
    } else if (entries.size >= maxEntries) {
      pruneExpired(now);
      if (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey !== undefined) {
          entries.delete(oldestKey);
        }
      }
    }

    entries.set(key, {
      ...value,
      expiresAt: isTerminal ? null : now + ttlMs,
    });
  }

  function getSize() {
    return entries.size;
  }

  return {
    get,
    set,
    pruneExpired,
    getSize,
  };
}

/**
 * Creates the AI innings summary service with bounded LRU/TTL caching and
 * single-flight deduplication so concurrent requests for the same (matchId, innings)
 * share one provider call. Never caches failures or empty innings.
 */
export function createInningsSummaryService({
  matchService,
  summaryProvider,
  summaryCache = createSummaryCache(),
  nowFn = Date.now,
  logger = console,
} = {}) {
  if (!matchService || typeof matchService.getMatchState !== 'function') {
    throw new TypeError('matchService with a getMatchState method is required');
  }
  if (!summaryProvider || typeof summaryProvider.summarizeInnings !== 'function') {
    throw new TypeError('summaryProvider with a summarizeInnings method is required');
  }
  if (
    !summaryCache ||
    typeof summaryCache.get !== 'function' ||
    typeof summaryCache.set !== 'function'
  ) {
    throw new TypeError('summaryCache with get and set methods is required');
  }
  if (typeof nowFn !== 'function') {
    throw new TypeError('nowFn must be a function');
  }

  const inFlight = new Map();

  async function getInningsSummary({ matchId, innings = 1 } = {}) {
    if (typeof matchId !== 'string' || matchId.trim().length === 0) {
      throw AppError.badRequest('Match ID must be a non-empty string');
    }
    if (innings !== 1 && innings !== 2) {
      throw AppError.badRequest('innings must be 1 or 2');
    }

    const validMatchId = matchId.trim();
    const matchState = await matchService.getMatchState(validMatchId);
    const context = buildInningsSummaryContext(matchState, innings);

    if (context.innings.total_deliveries === 0) {
      return buildNotStartedSummary(context);
    }

    const cacheKey = `${validMatchId}:${matchState.match?.round_number ?? 1}:${innings}`;
    const now = nowFn();
    const cached = summaryCache.get(cacheKey, now);

    // Return cached summary only when status still matches AND (terminal OR no new balls arrived).
    const isTerminal = isTerminalInningsStatus(context.innings_status);
    if (
      cached &&
      cached.inningsStatus === context.innings_status &&
      (isTerminal || cached.lastSeq === context.last_seq)
    ) {
      return cached.summary;
    }

    // Deduplicate concurrent generation calls for the same (matchId, innings).
    const existingPromise = inFlight.get(cacheKey);
    if (existingPromise) {
      return existingPromise;
    }

    const generationPromise = (async () => {
      let rawSummary;
      try {
        rawSummary = await summaryProvider.summarizeInnings({ context });
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
        logger.error(
          `[inningsSummary] Provider failed for match=${validMatchId} innings=${innings} code=${getSafeErrorTag(err)}`
        );
        throw new AppError(503, 'AI_UNAVAILABLE', SUMMARY_UNAVAILABLE_MESSAGE);
      }

      const normalized = normalizeAnswerText(rawSummary);
      if (!normalized) {
        logger.error(
          `[inningsSummary] Provider returned empty summary for match=${validMatchId} innings=${innings}`
        );
        throw new AppError(503, 'AI_UNAVAILABLE', SUMMARY_UNAVAILABLE_MESSAGE);
      }

      summaryCache.set(
        cacheKey,
        {
          summary: normalized,
          inningsStatus: context.innings_status,
          lastSeq: context.last_seq,
        },
        { isTerminal: isTerminalInningsStatus(context.innings_status) },
        nowFn()
      );

      return normalized;
    })();

    inFlight.set(cacheKey, generationPromise);
    try {
      return await generationPromise;
    } finally {
      inFlight.delete(cacheKey);
    }
  }

  return {
    getInningsSummary,
  };
}
