import { AppError } from './errors.js';

export const DEFAULT_RATE_WINDOW_MS = 60_000;
export const DEFAULT_CLEANUP_INTERVAL_MS = 60_000;
export const DEFAULT_MAX_TRACKED_KEYS = 10_000;

export function normalizeRateLimitKey(rawKey) {
  if (typeof rawKey !== 'string') {
    return 'unknown';
  }
  const trimmed = rawKey.trim();
  return trimmed.length > 0 ? trimmed : 'unknown';
}

/**
 * Synchronous, bounded sliding-window rate limiter keyed by string.
 * - No awaits inside consume(), so concurrent requests within one Node.js process
 *   cannot bypass limits.
 * - Prunes expired buckets lazily and enforces maxKeys with oldest-key eviction
 *   (only after pruning expired entries) so active users are protected under load.
 * - State lives in memory for a single process; resets on restart.
 */
export function createBoundedRateLimiter({
  maxAttempts,
  windowMs = DEFAULT_RATE_WINDOW_MS,
  cleanupIntervalMs = DEFAULT_CLEANUP_INTERVAL_MS,
  maxKeys = DEFAULT_MAX_TRACKED_KEYS,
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
    const key = normalizeRateLimitKey(rawKey);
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
 * Creates Express middleware that applies a bounded per-IP rate limiter using `req.ip`
 * (honoring the application's configured Express `trust proxy` boundary).
 * Emits standardized 429 RATE_LIMITED with `Retry-After`. Never logs request bodies or keys.
 */
export function createIpRateLimitMiddleware({
  limiter,
  message = 'Too many requests. Please try again later.',
} = {}) {
  if (!limiter || typeof limiter.consume !== 'function') {
    throw new TypeError('limiter with a consume method is required');
  }

  return function ipRateLimit(req, res, next) {
    const clientIp = normalizeRateLimitKey(req.ip || req.socket?.remoteAddress);
    const result = limiter.consume(clientIp);
    if (!result.allowed) {
      res.set('Retry-After', String(result.retryAfterSeconds));
      return next(AppError.tooManyRequests(message));
    }
    return next();
  };
}
