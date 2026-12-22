export const DEFAULT_MAX_CHAT_MESSAGES = 5;
export const DEFAULT_CHAT_WINDOW_MS = 10_000;
export const DEFAULT_CLEANUP_INTERVAL_MS = 60_000;

/**
 * Creates a process-local sliding-window rate limiter keyed by authenticated user ID.
 *
 * Concurrency & atomicity:
 * - `consume(userId)` is strictly synchronous (no awaits), so concurrent requests
 *   inside the same Node.js process cannot bypass the limit.
 * - Expired user buckets are pruned lazily during `consume()` and can also be
 *   cleared explicitly via `cleanup()`.
 *
 * Limitation:
 * - State lives in memory for a single Node.js process; it does not coordinate
 *   limits across multiple server instances or persist across restarts.
 */
export function createChatRateLimiter({
  maxAttempts = DEFAULT_MAX_CHAT_MESSAGES,
  windowMs = DEFAULT_CHAT_WINDOW_MS,
  cleanupIntervalMs = DEFAULT_CLEANUP_INTERVAL_MS,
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
  if (typeof nowFn !== 'function') {
    throw new TypeError('nowFn must be a function');
  }

  const buckets = new Map();
  let lastCleanupAt = nowFn();

  function cleanup(now = nowFn()) {
    const cutoff = now - windowMs;
    let removedUsers = 0;

    for (const [userId, timestamps] of buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        buckets.delete(userId);
        removedUsers += 1;
      } else if (active.length !== timestamps.length) {
        buckets.set(userId, active);
      }
    }

    lastCleanupAt = now;
    return removedUsers;
  }

  function consume(userId) {
    if (typeof userId !== 'string' || userId.trim().length === 0) {
      throw new TypeError('userId must be a non-empty string');
    }

    const now = nowFn();
    if (cleanupIntervalMs > 0 && now - lastCleanupAt >= cleanupIntervalMs) {
      cleanup(now);
    }

    const key = userId.trim();
    const cutoff = now - windowMs;
    const existing = buckets.get(key) || [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= maxAttempts) {
      buckets.set(key, active);
      const retryAfterMs = Math.max(1, active[0] + windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    active.push(now);
    buckets.set(key, active);
    return {
      allowed: true,
      remaining: maxAttempts - active.length,
      retryAfterSeconds: 0,
    };
  }

  function getTrackedUserCount() {
    return buckets.size;
  }

  return {
    consume,
    cleanup,
    getTrackedUserCount,
  };
}
