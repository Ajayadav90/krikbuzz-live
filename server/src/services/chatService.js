import { AppError } from '../utils/errors.js';
import { createChatRateLimiter } from '../utils/chatRateLimiter.js';
import { createChatQueries } from '../db/queries/chatQueries.js';
import { createMatchQueries } from '../db/queries/matchQueries.js';
import { DEFAULT_CHAT_HISTORY_LIMIT } from '../validators/matchFeatureSchemas.js';

function getSafeErrorTag(err) {
  return err?.code || err?.name || 'ERROR';
}

function validateMatchId(matchId) {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw AppError.badRequest('Match ID must be a non-empty string');
  }
  return matchId.trim();
}

async function runQuerySafely(operation, fallbackMessage) {
  try {
    return await operation();
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(500, 'INTERNAL_ERROR', fallbackMessage);
  }
}

/**
 * Creates the chat service handling match verification, sliding-window rate
 * limiting (before moderation), a pluggable moderation hook (ready for Phase 5.5),
 * PostgreSQL persistence, and post-commit broadcast callbacks.
 *
 * Never logs chat text, emails, tokens, or secrets.
 */
export function createChatService({
  db,
  chatQueries = null,
  matchQueries = null,
  rateLimiter = createChatRateLimiter(),
  moderateMessage = async () => ({ allowed: true, reason: null }),
  onMessagePersisted = () => {},
  logger = console,
} = {}) {
  if (typeof moderateMessage !== 'function') {
    throw new TypeError('moderateMessage must be a function');
  }
  if (typeof onMessagePersisted !== 'function') {
    throw new TypeError('onMessagePersisted must be a function');
  }
  if (!rateLimiter || typeof rateLimiter.consume !== 'function') {
    throw new TypeError('rateLimiter with a consume method is required');
  }

  const cQueries = chatQueries ?? createChatQueries({ db });
  const mQueries = matchQueries ?? createMatchQueries({ db });

  async function ensureMatchExists(matchId) {
    const id = validateMatchId(matchId);
    const match = await runQuerySafely(
      () => mQueries.findMatchById(id),
      'Unable to load match'
    );
    if (!match) {
      throw AppError.notFound(`Match not found: ${id}`);
    }
    return match;
  }

  async function postMessage({ matchId, userId, text }) {
    const match = await ensureMatchExists(matchId);

    // Reserve rate-limit slot synchronously BEFORE moderation and persistence so
    // concurrent bursts cannot bypass the limit and Phase 5.5 rejections still count.
    const limitResult = rateLimiter.consume(userId);
    if (!limitResult.allowed) {
      const error = AppError.tooManyRequests(
        'Rate limit exceeded: maximum 5 messages per 10 seconds'
      );
      error.retryAfterSeconds = limitResult.retryAfterSeconds;
      throw error;
    }

    let moderation;
    try {
      moderation = await moderateMessage({
        matchId: match.id,
        userId,
        text,
      });
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      logger.error(`[chatService] Moderation failed for match=${match.id} code=${getSafeErrorTag(err)}`);
      throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation is temporarily unavailable');
    }

    if (!moderation || typeof moderation.allowed !== 'boolean') {
      throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation is temporarily unavailable');
    }

    if (!moderation.allowed) {
      throw new AppError(
        422,
        'MODERATION_REJECTED',
        'Message rejected by content moderation'
      );
    }

    const message = await runQuerySafely(
      () =>
        cQueries.insertChatMessage({
          matchId: match.id,
          userId,
          text,
        }),
      'Unable to save chat message'
    );

    try {
      await onMessagePersisted({
        matchId: match.id,
        message,
      });
    } catch (err) {
      logger.error(
        `[chatService] Broadcast failed for match=${match.id} code=${getSafeErrorTag(err)}`
      );
    }

    return message;
  }

  async function getRecentMessages({ matchId, limit = DEFAULT_CHAT_HISTORY_LIMIT }) {
    const match = await ensureMatchExists(matchId);
    const messages = await runQuerySafely(
      () => cQueries.getRecentMessagesForMatch(match.id, limit),
      'Unable to load chat messages'
    );

    return {
      matchId: match.id,
      messages,
    };
  }

  return {
    postMessage,
    getRecentMessages,
  };
}
