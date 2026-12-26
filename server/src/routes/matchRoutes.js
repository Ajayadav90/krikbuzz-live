import { buildPlayerScorecard } from '../domain/playerScorecard.js';
import { Router } from 'express';
import { z } from 'zod';
import { matchIdParamSchema } from '../validators/matchFeatureSchemas.js';
import { createRequireAuth, requireRole } from '../middleware/auth.js';
import { createMatchFeatureController } from '../controllers/matchFeatureController.js';
import {
  DEFAULT_MAX_TRACKED_KEYS,
  DEFAULT_RATE_WINDOW_MS,
  createBoundedRateLimiter,
  createIpRateLimitMiddleware,
} from '../utils/boundedRateLimiter.js';

export const DEFAULT_SUMMARY_MAX_REQUESTS = 30;
export const DEFAULT_SUMMARY_RATE_WINDOW_MS = DEFAULT_RATE_WINDOW_MS;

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
  matchService = null,
  startSimulation = null,
  predictionService = null,
  chatService = null,
  aiAssistantService = null,
  inningsSummaryService = null,
  jwtConfig,
  requireAuth,
  summaryRateLimiter = createBoundedRateLimiter({
    maxAttempts: DEFAULT_SUMMARY_MAX_REQUESTS,
    windowMs: DEFAULT_SUMMARY_RATE_WINDOW_MS,
    maxKeys: DEFAULT_MAX_TRACKED_KEYS,
  }),
} = {}) {
  const router = Router();
  const controller = createMatchFeatureController({
    predictionService,
    chatService,
    aiAssistantService,
    inningsSummaryService,
  });

  const needsAuth = Boolean(predictionService || chatService || startSimulation);
  const authMiddleware = needsAuth ? (requireAuth ?? createRequireAuth({ jwtConfig })) : null;

  if (matchService) {
    router.get('/', async (_req, res) => {
      res.json({ matches: await matchService.listMatches() });
    });
    router.get('/:id/balls', async (req, res) => {
      const id = matchIdParamSchema.parse(req.params.id);
      const since = z.string().regex(/^\d+$/).transform(Number)
        .refine(Number.isSafeInteger).parse(req.query.since ?? '0');
      await matchService.getMatch(id);
      res.json({ balls: await matchService.getBallsAfterSeq(id, since) });
    });
    router.get('/:id/scorecard', async (req, res) => {
      const id = matchIdParamSchema.parse(req.params.id);
      const state = await matchService.getMatchState(id);
      res.json({ scorecard: buildPlayerScorecard(state) });
    });
    router.get('/:id/state', async (req, res) => {
      const id = matchIdParamSchema.parse(req.params.id);
      const state = await matchService.getMatchState(id, { includePreviousResult: true });
      const { ordered_balls: _history, ...score } = state.score;
      res.json({ match: state.match, score, balls: state.balls.slice(-60), lastSeq: state.lastSeq, previousResult: state.previousResult ?? null });
    });
  }
  if (startSimulation) {
    router.post('/:id/simulate', authMiddleware, requireRole('admin'), async (req, res) => {
      const id = matchIdParamSchema.parse(req.params.id);
      res.status(200).json(await startSimulation(id));
    });
  }

  if (predictionService) {
    router.post('/:id/predictions', authMiddleware, controller.submitPrediction);
    router.get('/:id/predictions/me', authMiddleware, controller.getMyPredictions);
    router.get('/:id/leaderboard', controller.getLeaderboard);
    if (typeof predictionService.submitEventPrediction === 'function' &&
        typeof predictionService.getUserEventPredictions === 'function') {
      router.post('/:id/event-predictions', authMiddleware, controller.submitEventPrediction);
      router.get('/:id/event-predictions/me', authMiddleware, controller.getMyEventPredictions);
    }
    if (typeof predictionService.submitCombinedPrediction === 'function' &&
        typeof predictionService.getUserCombinedPredictions === 'function' &&
        typeof predictionService.getCombinedLeaderboard === 'function') {
      router.post('/:id/combined-predictions', authMiddleware, controller.submitCombinedPrediction);
      router.get('/:id/combined-predictions/me', authMiddleware, controller.getMyCombinedPredictions);
      router.get('/:id/combined-leaderboard', controller.getCombinedLeaderboard);
    }
  }

  if (chatService) {
    router.post('/:id/chat', authMiddleware, controller.postChatMessage);
    router.get('/:id/chat', controller.getChatMessages);
  }

  if (aiAssistantService) {
    router.post('/:id/ask', controller.askAssistant);
  }

  if (inningsSummaryService) {
    const limitSummary = createIpRateLimitMiddleware({
      limiter: summaryRateLimiter,
      message: 'Rate limit exceeded: too many summary requests, please retry shortly.',
    });
    router.get('/:id/summary', limitSummary, controller.getInningsSummary);
  }

  return router;
}
