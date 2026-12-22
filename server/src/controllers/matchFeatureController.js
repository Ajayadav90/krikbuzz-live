import {
  chatHistoryQuerySchema,
  createChatMessageSchema,
  createPredictionSchema,
  matchIdParamSchema,
} from '../validators/matchFeatureSchemas.js';

/**
 * Creates HTTP handlers for match prediction, leaderboard, and chat routes.
 * Always derives user identity from verified req.user.id — never from request input.
 */
export function createMatchFeatureController({
  predictionService = null,
  chatService = null,
} = {}) {
  if (
    !predictionService ||
    typeof predictionService.submitPrediction !== 'function' ||
    typeof predictionService.getUserPredictions !== 'function' ||
    typeof predictionService.getLeaderboard !== 'function'
  ) {
    throw new TypeError(
      'predictionService with submitPrediction, getUserPredictions, and getLeaderboard methods is required'
    );
  }

  async function submitPrediction(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    const body = createPredictionSchema.parse(req.body ?? {});
    const prediction = await predictionService.submitPrediction({
      matchId,
      userId: req.user.id,
      innings: body.innings,
      over: body.over,
      bucket: body.bucket,
    });

    return res.status(201).json({ prediction });
  }

  async function getMyPredictions(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    const result = await predictionService.getUserPredictions({
      matchId,
      userId: req.user.id,
    });

    return res.status(200).json(result);
  }

  async function getLeaderboard(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    const result = await predictionService.getLeaderboard(matchId);

    return res.status(200).json(result);
  }

  async function postChatMessage(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    const body = createChatMessageSchema.parse(req.body ?? {});

    try {
      const message = await chatService.postMessage({
        matchId,
        userId: req.user.id,
        text: body.text,
      });
      return res.status(201).json({ message });
    } catch (err) {
      if (err?.statusCode === 429 && Number.isInteger(err.retryAfterSeconds)) {
        res.set('Retry-After', String(err.retryAfterSeconds));
      }
      throw err;
    }
  }

  async function getChatMessages(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    const query = chatHistoryQuerySchema.parse(req.query ?? {});
    const result = await chatService.getRecentMessages({
      matchId,
      limit: query.limit,
    });

    return res.status(200).json(result);
  }

  return {
    submitPrediction,
    getMyPredictions,
    getLeaderboard,
    postChatMessage,
    getChatMessages,
  };
}
