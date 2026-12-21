import { Router } from 'express';
import { createAuthController } from '../controllers/authController.js';

/**
 * Creates the Express router mounted at /api/auth.
 */
export function createAuthRouter({
  authService,
  jwtConfig,
  signAccessTokenFn,
} = {}) {
  const router = Router();
  const controller = createAuthController({
    authService,
    jwtConfig,
    signAccessTokenFn,
  });

  router.post('/signup', controller.signup);
  router.post('/login', controller.login);

  return router;
}
