import { AppError } from '../../utils/errors.js';

const MAX_CHAT_TEXT_LENGTH = 1000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const INSERT_CHAT_MESSAGE_SQL = `
  WITH inserted AS (
    INSERT INTO chat_messages (user_id, match_id, text)
    VALUES ($1, $2, $3)
    RETURNING id, match_id, user_id, text, created_at
  )
  SELECT
    i.id,
    i.match_id,
    i.user_id,
    u.name AS author_name,
    i.text,
    i.created_at
  FROM inserted i
  JOIN users u ON u.id = i.user_id
`;

const GET_RECENT_CHAT_MESSAGES_SQL = `
  SELECT
    cm.id,
    cm.match_id,
    cm.user_id,
    u.name AS author_name,
    cm.text,
    cm.created_at
  FROM chat_messages cm
  JOIN users u ON u.id = cm.user_id
  WHERE cm.match_id = $1
  ORDER BY cm.created_at DESC, cm.id DESC
  LIMIT $2
`;

function validateNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw AppError.badRequest(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function validateChatText(text) {
  if (typeof text !== 'string') {
    throw AppError.badRequest('Message text is required');
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw AppError.badRequest('Message text is required');
  }
  if (trimmed.length > MAX_CHAT_TEXT_LENGTH) {
    throw AppError.badRequest(`Message text must be at most ${MAX_CHAT_TEXT_LENGTH} characters`);
  }
  return trimmed;
}

function validateLimit(limit) {
  const resolved = limit === undefined ? DEFAULT_LIMIT : limit;
  if (!Number.isInteger(resolved) || resolved < 1 || resolved > MAX_LIMIT) {
    throw AppError.badRequest(`limit must be an integer between 1 and ${MAX_LIMIT}`);
  }
  return resolved;
}

function toSafeChatMessage(row) {
  return {
    id: row.id,
    match_id: row.match_id,
    user_id: row.user_id,
    author_name: row.author_name,
    text: row.text,
    created_at: row.created_at,
  };
}

/**
 * Creates parameterized PostgreSQL query functions for match chat messages.
 * Never selects or exposes email, password_hash, or other private user fields.
 */
export function createChatQueries({ db } = {}) {
  if (!db || typeof db.query !== 'function') {
    throw new TypeError('Database client with a query method is required');
  }

  async function insertChatMessage({ matchId, userId, text }) {
    const validMatchId = validateNonEmptyString(matchId, 'matchId');
    const validUserId = validateNonEmptyString(userId, 'userId');
    const validText = validateChatText(text);

    let result;
    try {
      result = await db.query(INSERT_CHAT_MESSAGE_SQL, [
        validUserId,
        validMatchId,
        validText,
      ]);
    } catch (err) {
      if (err?.code === '23503') {
        throw AppError.notFound(`Match or user not found`);
      }
      if (err?.code === '23514') {
        throw AppError.badRequest('Chat message violates a database constraint');
      }
      throw new AppError(500, 'INTERNAL_ERROR', 'Unable to save chat message');
    }

    const row = result?.rows?.[0];
    if (!row) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Unable to save chat message');
    }
    return toSafeChatMessage(row);
  }

  /**
   * Queries latest `limit` messages DESC (index-friendly), then reverses to
   * return them in chronological (oldest-to-newest) order.
   */
  async function getRecentMessagesForMatch(matchId, limit = DEFAULT_LIMIT) {
    const validMatchId = validateNonEmptyString(matchId, 'matchId');
    const validLimit = validateLimit(limit);

    const result = await db.query(GET_RECENT_CHAT_MESSAGES_SQL, [
      validMatchId,
      validLimit,
    ]);

    return (result?.rows || []).map(toSafeChatMessage).reverse();
  }

  return {
    insertChatMessage,
    getRecentMessagesForMatch,
  };
}
