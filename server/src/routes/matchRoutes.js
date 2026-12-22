import { Router } from 'express';
import { createRequireAuth } from '../middleware/auth.js';
import { createMatchFeatureController } from '../controllers/matchFeatureController.js';

/**
 * Creates the Express router mounted at /api/matches.
 * - POST /:id/predictions      (authenticated)
 * - GET  /:id/predictions/me   (authenticated)
 * - GET  /:id/leaderboard      (public)
 * - POST /:id/chat             (authenticated, when chatService is wired)
 * - GET  /:id/chat             (public, when chatService is wired)
 */
export function createMatchRouter({
  predictionService,
  chatService = null,
  jwtConfig,
  requireAuth = createRequireAuth({ jwtConfig }),
} = {}) {
  const router = Router();
  const controller = createMatchFeatureController({
    predictionService,
    chatService,
  });

  router.post('/:id/predictions', requireAuth, controller.submitPrediction);
  router.get('/:id/predictions/me', requireAuth, controller.getMyPredictions);
  router.get('/:id/leaderboard', controller.getLeaderboard);

  if (chatService) {
    router.post('/:id/chat', requireAuth, controller.postChatMessage);
    router.get('/:id/chat', controller.getChatMessages);
  }

  return router;
}
