import { Router } from 'express';
import { createRequireAuth } from '../middleware/auth.js';
import { createMatchFeatureController } from '../controllers/matchFeatureController.js';

/**
 * Creates the Express router mounted at /api/matches.
 * - POST /:id/predictions      (authenticated)
 * - GET  /:id/predictions/me   (authenticated)
 * - GET  /:id/leaderboard      (public)
 */
export function createMatchRouter({
  predictionService,
  jwtConfig,
  requireAuth = createRequireAuth({ jwtConfig }),
} = {}) {
  const router = Router();
  const controller = createMatchFeatureController({ predictionService });

  router.post('/:id/predictions', requireAuth, controller.submitPrediction);
  router.get('/:id/predictions/me', requireAuth, controller.getMyPredictions);
  router.get('/:id/leaderboard', controller.getLeaderboard);

  return router;
}
