import { AppError } from '../utils/errors.js';
import {
  DEFAULT_CLEANUP_INTERVAL_MS,
  DEFAULT_MAX_TRACKED_KEYS,
  DEFAULT_RATE_WINDOW_MS,
  createBoundedRateLimiter,
  normalizeRateLimitKey,
} from '../utils/boundedRateLimiter.js';
import { buildMatchContext } from '../ai/matchContext.js';
import {
  ASSISTANT_UNAVAILABLE_MESSAGE,
  normalizeAnswerText,
} from '../ai/assistantPolicy.js';

export { createBoundedRateLimiter };

export const DEFAULT_AI_IP_MAX_REQUESTS = 10;
export const DEFAULT_AI_GLOBAL_MAX_REQUESTS = 30;
export const DEFAULT_AI_RATE_WINDOW_MS = DEFAULT_RATE_WINDOW_MS;
export const DEFAULT_AI_CLEANUP_INTERVAL_MS = DEFAULT_CLEANUP_INTERVAL_MS;
export const DEFAULT_AI_MAX_TRACKED_IPS = DEFAULT_MAX_TRACKED_KEYS;
const GLOBAL_RATE_KEY = '__global__';

function getSafeErrorTag(err) {
  return err?.code || err?.name || 'ERROR';
}

function normalizeClientIp(clientIp) {
  return normalizeRateLimitKey(clientIp);
}

/**
 * Creates the AI cricket assistant service orchestrating:
 * 1. IP-based sliding-window rate limiting (10 req / 60s)
 * 2. Global sliding-window rate limiting (30 req / 60s)
 * 3. Match state retrieval via matchService.getMatchState() (404 on unknown match)
 * 4. Compact match context construction (exact event counts + recent 24 balls)
 * 5. Configured AI provider invocation (never falls back from Gemini to mock)
 *
 * Free-form questions are not cached. Questions and answers are never logged.
 */
export function createAiAssistantService({
  matchService,
  assistantProvider,
  ipRateLimiter = createBoundedRateLimiter({
    maxAttempts: DEFAULT_AI_IP_MAX_REQUESTS,
    windowMs: DEFAULT_AI_RATE_WINDOW_MS,
    maxKeys: DEFAULT_AI_MAX_TRACKED_IPS,
  }),
  globalRateLimiter = createBoundedRateLimiter({
    maxAttempts: DEFAULT_AI_GLOBAL_MAX_REQUESTS,
    windowMs: DEFAULT_AI_RATE_WINDOW_MS,
    maxKeys: 1,
  }),
  logger = console,
} = {}) {
  if (!matchService || typeof matchService.getMatchState !== 'function') {
    throw new TypeError('matchService with a getMatchState method is required');
  }
  if (!assistantProvider || typeof assistantProvider.answerQuestion !== 'function') {
    throw new TypeError('assistantProvider with an answerQuestion method is required');
  }
  if (!ipRateLimiter || typeof ipRateLimiter.consume !== 'function') {
    throw new TypeError('ipRateLimiter with a consume method is required');
  }
  if (!globalRateLimiter || typeof globalRateLimiter.consume !== 'function') {
    throw new TypeError('globalRateLimiter with a consume method is required');
  }

  async function askQuestion({ matchId, question, clientIp } = {}) {
    if (typeof matchId !== 'string' || matchId.trim().length === 0) {
      throw AppError.badRequest('Match ID must be a non-empty string');
    }
    if (typeof question !== 'string' || question.trim().length === 0) {
      throw AppError.badRequest('Question is required');
    }

    const validMatchId = matchId.trim();
    const validQuestion = question.trim();
    const ipKey = normalizeClientIp(clientIp);

    // Reserve IP and global limits synchronously BEFORE fetching match history or calling AI.
    const ipLimit = ipRateLimiter.consume(ipKey);
    if (!ipLimit.allowed) {
      const error = AppError.tooManyRequests(
        'Rate limit exceeded: maximum 10 AI questions per minute per IP'
      );
      error.retryAfterSeconds = ipLimit.retryAfterSeconds;
      throw error;
    }

    const globalLimit = globalRateLimiter.consume(GLOBAL_RATE_KEY);
    if (!globalLimit.allowed) {
      const error = AppError.tooManyRequests(
        'AI assistant is busy: global rate limit exceeded, please retry shortly'
      );
      error.retryAfterSeconds = globalLimit.retryAfterSeconds;
      throw error;
    }

    const matchState = await matchService.getMatchState(validMatchId);
    const context = buildMatchContext(matchState);

    let rawAnswer;
    try {
      rawAnswer = await (assistantProvider.answerGroundedQuestion ?? assistantProvider.answerQuestion)({
        context,
        question: validQuestion,
      });
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      logger.error(`[aiAssistant] Provider failed for match=${validMatchId} code=${getSafeErrorTag(err)}`);
      throw new AppError(503, 'AI_UNAVAILABLE', ASSISTANT_UNAVAILABLE_MESSAGE);
    }

    const normalized = normalizeAnswerText(rawAnswer);
    if (!normalized) {
      logger.error(`[aiAssistant] Provider returned empty answer for match=${validMatchId}`);
      throw new AppError(503, 'AI_UNAVAILABLE', ASSISTANT_UNAVAILABLE_MESSAGE);
    }

    return normalized;
  }

  return {
    askQuestion,
  };
}
