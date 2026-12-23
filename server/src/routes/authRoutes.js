import { Router } from 'express';
import { createAuthController } from '../controllers/authController.js';
import {
  DEFAULT_MAX_TRACKED_KEYS,
  createBoundedRateLimiter,
  createIpRateLimitMiddleware,
} from '../utils/boundedRateLimiter.js';

export const DEFAULT_AUTH_WINDOW_MS = 15 * 60_000;
export const DEFAULT_SIGNUP_MAX_REQUESTS = 10;
export const DEFAULT_LOGIN_MAX_REQUESTS = 20;

/**
 * Creates the Express router mounted at /api/auth.
 * Applies separate bounded per-IP rate limiters BEFORE Zod parsing, bcrypt hashing,
 * or database access so signup traffic never consumes login capacity.
 */
export function createAuthRouter({
  authService,
  jwtConfig,
  signAccessTokenFn,
  signupRateLimiter = createBoundedRateLimiter({
    maxAttempts: DEFAULT_SIGNUP_MAX_REQUESTS,
    windowMs: DEFAULT_AUTH_WINDOW_MS,
    maxKeys: DEFAULT_MAX_TRACKED_KEYS,
  }),
  loginRateLimiter = createBoundedRateLimiter({
    maxAttempts: DEFAULT_LOGIN_MAX_REQUESTS,
    windowMs: DEFAULT_AUTH_WINDOW_MS,
    maxKeys: DEFAULT_MAX_TRACKED_KEYS,
  }),
} = {}) {
  const router = Router();
  const controller = createAuthController({
    authService,
    jwtConfig,
    signAccessTokenFn,
  });

  const limitSignup = createIpRateLimitMiddleware({
    limiter: signupRateLimiter,
    message: 'Too many signup attempts. Please try again later.',
  });
  const limitLogin = createIpRateLimitMiddleware({
    limiter: loginRateLimiter,
    message: 'Too many login attempts. Please try again later.',
  });

  router.post('/signup', limitSignup, controller.signup);
  router.post('/login', limitLogin, controller.login);

  return router;
}
