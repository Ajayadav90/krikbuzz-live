import {
  DEFAULT_CLEANUP_INTERVAL_MS,
  DEFAULT_MAX_TRACKED_KEYS,
  createBoundedRateLimiter,
} from './boundedRateLimiter.js';

export const DEFAULT_MAX_CHAT_MESSAGES = 5;
export const DEFAULT_CHAT_WINDOW_MS = 10_000;
export { DEFAULT_CLEANUP_INTERVAL_MS };
export const DEFAULT_CHAT_MAX_TRACKED_USERS = DEFAULT_MAX_TRACKED_KEYS;

/**
 * Creates a bounded, process-local sliding-window rate limiter keyed by
 * authenticated user ID. Delegates to `createBoundedRateLimiter` so cleanup,
 * synchronous consumption, and maxKeys eviction are single-sourced.
 *
 * Limitation:
 * - State lives in memory for a single Node.js process; it does not coordinate
 *   limits across multiple server instances or persist across restarts.
 */
export function createChatRateLimiter({
  maxAttempts = DEFAULT_MAX_CHAT_MESSAGES,
  windowMs = DEFAULT_CHAT_WINDOW_MS,
  cleanupIntervalMs = DEFAULT_CLEANUP_INTERVAL_MS,
  maxKeys = DEFAULT_CHAT_MAX_TRACKED_USERS,
  nowFn = Date.now,
} = {}) {
  const limiter = createBoundedRateLimiter({
    maxAttempts,
    windowMs,
    cleanupIntervalMs,
    maxKeys,
    nowFn,
  });

  function consume(userId) {
    if (typeof userId !== 'string' || userId.trim().length === 0) {
      throw new TypeError('userId must be a non-empty string');
    }
    return limiter.consume(userId);
  }

  return {
    consume,
    cleanup: limiter.cleanup,
    getTrackedUserCount: limiter.getTrackedKeyCount,
  };
}
