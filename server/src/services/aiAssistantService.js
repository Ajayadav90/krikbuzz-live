import { AppError } from '../utils/errors.js';
import { buildMatchContext } from '../ai/matchContext.js';
import {
  ASSISTANT_UNAVAILABLE_MESSAGE,
  normalizeAnswerText,
} from '../ai/assistantPolicy.js';

export const DEFAULT_AI_IP_MAX_REQUESTS = 10;
export const DEFAULT_AI_GLOBAL_MAX_REQUESTS = 30;
export const DEFAULT_AI_RATE_WINDOW_MS = 60_000;
export const DEFAULT_AI_CLEANUP_INTERVAL_MS = 60_000;
export const DEFAULT_AI_MAX_TRACKED_IPS = 10_000;
const GLOBAL_RATE_KEY = '__global__';

function getSafeErrorTag(err) {
  return err?.code || err?.name || 'ERROR';
}

function normalizeClientIp(clientIp) {
  if (typeof clientIp !== 'string') {
    return 'unknown';
  }
  const trimmed = clientIp.trim();
  return trimmed.length > 0 ? trimmed : 'unknown';
}

/**
 * Synchronous, bounded sliding-window rate limiter keyed by string.
 * - No awaits inside consume(), so concurrent requests within one process cannot bypass limits.
 * - Prunes expired buckets lazily and enforces maxKeys with oldest-key eviction to prevent
 *   unbounded memory growth under high-cardinality IP traffic.
 */
export function createBoundedRateLimiter({
  maxAttempts,
  windowMs = DEFAULT_AI_RATE_WINDOW_MS,
  cleanupIntervalMs = DEFAULT_AI_CLEANUP_INTERVAL_MS,
  maxKeys = DEFAULT_AI_MAX_TRACKED_IPS,
  nowFn = Date.now,
} = {}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new TypeError('maxAttempts must be a positive integer');
  }
  if (!Number.isInteger(windowMs) || windowMs < 1) {
    throw new TypeError('windowMs must be a positive integer');
  }
  if (!Number.isInteger(cleanupIntervalMs) || cleanupIntervalMs < 0) {
    throw new TypeError('cleanupIntervalMs must be a non-negative integer');
  }
  if (!Number.isInteger(maxKeys) || maxKeys < 1) {
    throw new TypeError('maxKeys must be a positive integer');
  }
  if (typeof nowFn !== 'function') {
    throw new TypeError('nowFn must be a function');
  }

  const buckets = new Map();
  let lastCleanupAt = nowFn();

  function cleanup(now = nowFn()) {
    const cutoff = now - windowMs;
    let removed = 0;

    for (const [key, timestamps] of buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        buckets.delete(key);
        removed += 1;
      } else if (active.length !== timestamps.length) {
        buckets.set(key, active);
      }
    }

    lastCleanupAt = now;
    return removed;
  }

  function consume(rawKey) {
    const key = typeof rawKey === 'string' && rawKey.trim().length > 0 ? rawKey.trim() : 'unknown';
    const now = nowFn();

    if (cleanupIntervalMs > 0 && now - lastCleanupAt >= cleanupIntervalMs) {
      cleanup(now);
    }

    const cutoff = now - windowMs;
    const existing = buckets.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= maxAttempts) {
      buckets.set(key, active);
      const retryAfterMs = Math.max(1, active[0] + windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    if (!existing && buckets.size >= maxKeys) {
      cleanup(now);
      if (buckets.size >= maxKeys) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) {
          buckets.delete(oldestKey);
        }
      }
    }

    active.push(now);
    // Re-insert so Map iteration order tracks least-recently-updated keys.
    if (existing) {
      buckets.delete(key);
    }
    buckets.set(key, active);

    return {
      allowed: true,
      remaining: maxAttempts - active.length,
      retryAfterSeconds: 0,
    };
  }

  function getTrackedKeyCount() {
    return buckets.size;
  }

  return {
    consume,
    cleanup,
    getTrackedKeyCount,
  };
}

/**
 * Creates the AI cricket assistant service orchestrating:
 * 1. IP-based sliding-window rate limiting (10 req / 60s)
 * 2. Global sliding-window rate limiting (30 req / 60s)
 * 3. Match state retrieval via matchService.getMatchState() (404 on unknown match)
 * 4. Compact match context construction (exact event counts + recent 24 balls)
 * 5. Configured AI provider invocation (never falls back from Gemini to mock)
 *
 * Free-form questions are not cached. Questions and answers are never logged.
 */
export function createAiAssistantService({
  matchService,
  assistantProvider,
  ipRateLimiter = createBoundedRateLimiter({
    maxAttempts: DEFAULT_AI_IP_MAX_REQUESTS,
    windowMs: DEFAULT_AI_RATE_WINDOW_MS,
    maxKeys: DEFAULT_AI_MAX_TRACKED_IPS,
  }),
  globalRateLimiter = createBoundedRateLimiter({
    maxAttempts: DEFAULT_AI_GLOBAL_MAX_REQUESTS,
    windowMs: DEFAULT_AI_RATE_WINDOW_MS,
    maxKeys: 1,
  }),
  logger = console,
} = {}) {
  if (!matchService || typeof matchService.getMatchState !== 'function') {
    throw new TypeError('matchService with a getMatchState method is required');
  }
  if (!assistantProvider || typeof assistantProvider.answerQuestion !== 'function') {
    throw new TypeError('assistantProvider with an answerQuestion method is required');
  }
  if (!ipRateLimiter || typeof ipRateLimiter.consume !== 'function') {
    throw new TypeError('ipRateLimiter with a consume method is required');
  }
  if (!globalRateLimiter || typeof globalRateLimiter.consume !== 'function') {
    throw new TypeError('globalRateLimiter with a consume method is required');
  }

  async function askQuestion({ matchId, question, clientIp } = {}) {
    if (typeof matchId !== 'string' || matchId.trim().length === 0) {
      throw AppError.badRequest('Match ID must be a non-empty string');
    }
    if (typeof question !== 'string' || question.trim().length === 0) {
      throw AppError.badRequest('Question is required');
    }

    const validMatchId = matchId.trim();
    const validQuestion = question.trim();
    const ipKey = normalizeClientIp(clientIp);

    // Reserve IP and global limits synchronously BEFORE fetching match history or calling AI.
    const ipLimit = ipRateLimiter.consume(ipKey);
    if (!ipLimit.allowed) {
      const error = AppError.tooManyRequests(
        'Rate limit exceeded: maximum 10 AI questions per minute per IP'
      );
      error.retryAfterSeconds = ipLimit.retryAfterSeconds;
      throw error;
    }

    const globalLimit = globalRateLimiter.consume(GLOBAL_RATE_KEY);
    if (!globalLimit.allowed) {
      const error = AppError.tooManyRequests(
        'AI assistant is busy: global rate limit exceeded, please retry shortly'
      );
      error.retryAfterSeconds = globalLimit.retryAfterSeconds;
      throw error;
    }

    const matchState = await matchService.getMatchState(validMatchId);
    const context = buildMatchContext(matchState);

    let rawAnswer;
    try {
      rawAnswer = await assistantProvider.answerQuestion({
        context,
        question: validQuestion,
      });
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      logger.error(`[aiAssistant] Provider failed for match=${validMatchId} code=${getSafeErrorTag(err)}`);
      throw new AppError(503, 'AI_UNAVAILABLE', ASSISTANT_UNAVAILABLE_MESSAGE);
    }

    const normalized = normalizeAnswerText(rawAnswer);
    if (!normalized) {
      logger.error(`[aiAssistant] Provider returned empty answer for match=${validMatchId}`);
      throw new AppError(503, 'AI_UNAVAILABLE', ASSISTANT_UNAVAILABLE_MESSAGE);
    }

    return normalized;
  }

  return {
    askQuestion,
  };
}
