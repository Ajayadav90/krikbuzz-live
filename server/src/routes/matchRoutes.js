import { Router } from 'express';
import { createRequireAuth } from '../middleware/auth.js';
import { createMatchFeatureController } from '../controllers/matchFeatureController.js';

/**
 * Creates the Express router mounted at /api/matches.
 * - POST /:id/predictions      (authenticated, when predictionService is wired)
 * - GET  /:id/predictions/me   (authenticated, when predictionService is wired)
 * - GET  /:id/leaderboard      (public, when predictionService is wired)
 * - POST /:id/chat             (authenticated, when chatService is wired)
 * - GET  /:id/chat             (public, when chatService is wired)
 * - POST /:id/ask              (public, when aiAssistantService is wired)
 * - GET  /:id/summary          (public, when inningsSummaryService is wired)
 */
export function createMatchRouter({
  predictionService = null,
  chatService = null,
  aiAssistantService = null,
  inningsSummaryService = null,
  jwtConfig,
  requireAuth,
} = {}) {
  const router = Router();
  const controller = createMatchFeatureController({
    predictionService,
    chatService,
    aiAssistantService,
    inningsSummaryService,
  });

  const needsAuth = Boolean(predictionService || chatService);
  const authMiddleware = needsAuth ? (requireAuth ?? createRequireAuth({ jwtConfig })) : null;

  if (predictionService) {
    router.post('/:id/predictions', authMiddleware, controller.submitPrediction);
    router.get('/:id/predictions/me', authMiddleware, controller.getMyPredictions);
    router.get('/:id/leaderboard', controller.getLeaderboard);
  }

  if (chatService) {
    router.post('/:id/chat', authMiddleware, controller.postChatMessage);
    router.get('/:id/chat', controller.getChatMessages);
  }

  if (aiAssistantService) {
    router.post('/:id/ask', controller.askAssistant);
  }

  if (inningsSummaryService) {
    router.get('/:id/summary', controller.getInningsSummary);
  }

  return router;
}
