import {
  askQuestionSchema,
  chatHistoryQuerySchema,
  createChatMessageSchema,
  createPredictionSchema,
  createEventPredictionSchema,
  createCombinedPredictionSchema,
  inningsSummaryQuerySchema,
  matchIdParamSchema,
} from '../validators/matchFeatureSchemas.js';

/**
 * Creates HTTP handlers for match prediction, leaderboard, chat, and AI assistant routes.
 * Always derives authenticated user identity from verified req.user.id — never from request input.
 */
export function createMatchFeatureController({
  predictionService = null,
  chatService = null,
  aiAssistantService = null,
  inningsSummaryService = null,
} = {}) {
  if (
    predictionService !== null &&
    (typeof predictionService.submitPrediction !== 'function' ||
      typeof predictionService.getUserPredictions !== 'function' ||
      typeof predictionService.getLeaderboard !== 'function')
  ) {
    throw new TypeError(
      'predictionService with submitPrediction, getUserPredictions, and getLeaderboard methods is required'
    );
  }
  if (
    aiAssistantService !== null &&
    typeof aiAssistantService.askQuestion !== 'function'
  ) {
    throw new TypeError('aiAssistantService with an askQuestion method is required');
  }
  if (
    inningsSummaryService !== null &&
    typeof inningsSummaryService.getInningsSummary !== 'function'
  ) {
    throw new TypeError('inningsSummaryService with a getInningsSummary method is required');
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

  async function submitEventPrediction(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    const body = createEventPredictionSchema.parse(req.body ?? {});
    const prediction = await predictionService.submitEventPrediction({
      ...body, matchId, userId: req.user.id,
    });
    return res.status(201).json({ prediction });
  }

  async function getMyEventPredictions(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    const result = await predictionService.getUserEventPredictions({ matchId, userId: req.user.id });
    return res.status(200).json(result);
  }

  async function submitCombinedPrediction(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    const body = createCombinedPredictionSchema.parse(req.body ?? {});
    const result = await predictionService.submitCombinedPrediction({ ...body, matchId, userId: req.user.id });
    return res.status(201).json(result);
  }

  async function getMyCombinedPredictions(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    return res.status(200).json(await predictionService.getUserCombinedPredictions({ matchId, userId: req.user.id }));
  }

  async function getCombinedLeaderboard(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    return res.status(200).json(await predictionService.getCombinedLeaderboard(matchId));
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

  async function askAssistant(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    const body = askQuestionSchema.parse(req.body ?? {});
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';

    try {
      const answer = await aiAssistantService.askQuestion({
        matchId,
        question: body.question,
        clientIp,
      });
      return res.status(200).json({ answer });
    } catch (err) {
      if (err?.statusCode === 429 && Number.isInteger(err.retryAfterSeconds)) {
        res.set('Retry-After', String(err.retryAfterSeconds));
      }
      throw err;
    }
  }

  async function getInningsSummary(req, res) {
    const matchId = matchIdParamSchema.parse(req.params?.id);
    const query = inningsSummaryQuerySchema.parse(req.query ?? {});
    const summary = await inningsSummaryService.getInningsSummary({
      matchId,
      innings: query.innings,
    });

    return res.status(200).json({ innings: query.innings, summary });
  }

  return {
    submitPrediction,
    submitEventPrediction,
    submitCombinedPrediction,
    getMyCombinedPredictions,
    getCombinedLeaderboard,
    getMyEventPredictions,
    getMyPredictions,
    getLeaderboard,
    postChatMessage,
    getChatMessages,
    askAssistant,
    getInningsSummary,
  };
}
