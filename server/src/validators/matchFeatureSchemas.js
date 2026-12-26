import { z } from 'zod';
import { PREDICTION_BUCKETS, PREDICTABLE_EVENTS } from '../domain/cricketRules.js';

export const MAX_MATCH_ID_LENGTH = 100;
export const MAX_OVER_NUMBER = 32767;
export const MAX_CHAT_TEXT_LENGTH = 1000;
export const DEFAULT_CHAT_HISTORY_LIMIT = 50;
export const MAX_CHAT_HISTORY_LIMIT = 100;
export const MAX_ASK_QUESTION_LENGTH = 500;
export const PREDICTION_BUCKET_VALUES = Object.freeze([
  PREDICTION_BUCKETS.LOW,
  PREDICTION_BUCKETS.MEDIUM,
  PREDICTION_BUCKETS.HIGH,
]);

export const matchIdParamSchema = z
  .string({ error: 'Match ID is required' })
  .trim()
  .min(1, { error: 'Match ID is required' })
  .max(MAX_MATCH_ID_LENGTH, {
    error: `Match ID must be at most ${MAX_MATCH_ID_LENGTH} characters`,
  });

/**
 * Strictly accepts { innings: 1 | 2, over: non-negative integer, bucket: '0-5' | '6-10' | '11+' }.
 * Rejects any unexpected fields such as user_id, match_id, points, or role.
 */
export const createPredictionSchema = z.strictObject({
  innings: z.union([z.literal(1), z.literal(2)], {
    error: 'innings must be 1 or 2',
  }),
  over: z
    .number({ error: 'over must be a non-negative integer' })
    .int({ error: 'over must be a non-negative integer' })
    .min(0, { error: 'over must be a non-negative integer' })
    .max(MAX_OVER_NUMBER, { error: `over must not exceed ${MAX_OVER_NUMBER}` }),
  bucket: z.enum(PREDICTION_BUCKET_VALUES, {
    error: "bucket must be one of '0-5', '6-10', '11+'",
  }),
});

/** Optional event prediction; strict fixture and over identity. */
export const createCombinedPredictionSchema = z.strictObject({
  ...createPredictionSchema.shape,
  roundNumber: z.number().int().min(1).max(2147483647),
  event: z.enum(PREDICTABLE_EVENTS).nullable().optional(),
});

export const createEventPredictionSchema = z.strictObject({
  innings: createPredictionSchema.shape.innings,
  over: createPredictionSchema.shape.over,
  roundNumber: z.number().int().min(1).max(2147483647),
  event: z.enum(PREDICTABLE_EVENTS),
});

/**
 * Strictly accepts { text: string } trimmed, non-empty, up to 1000 characters
 * matching the chat_messages CHECK constraint. Rejects spoofed user_id or extras.
 */
export const createChatMessageSchema = z.strictObject({
  text: z
    .string({ error: 'Message text is required' })
    .trim()
    .min(1, { error: 'Message text is required' })
    .max(MAX_CHAT_TEXT_LENGTH, {
      error: `Message text must be at most ${MAX_CHAT_TEXT_LENGTH} characters`,
    }),
});

/**
 * Validates optional ?limit= query parameter for recent chat history.
 */
export const chatHistoryQuerySchema = z.object({
  limit: z.coerce
    .number({ error: 'limit must be an integer' })
    .int({ error: 'limit must be an integer' })
    .min(1, { error: `limit must be between 1 and ${MAX_CHAT_HISTORY_LIMIT}` })
    .max(MAX_CHAT_HISTORY_LIMIT, {
      error: `limit must be between 1 and ${MAX_CHAT_HISTORY_LIMIT}`,
    })
    .default(DEFAULT_CHAT_HISTORY_LIMIT),
});

/**
 * Strictly accepts { question: string } trimmed, non-empty, up to 500 characters.
 * Rejects unexpected fields so clients cannot inject provider options or identity fields.
 */
export const askQuestionSchema = z.strictObject({
  question: z
    .string({ error: 'Question must be a string' })
    .trim()
    .min(1, { error: 'Question is required' })
    .max(MAX_ASK_QUESTION_LENGTH, {
      error: `Question must be at most ${MAX_ASK_QUESTION_LENGTH} characters`,
    }),
});

/**
 * Validates optional ?innings= query parameter for innings summaries.
 * Must be exactly '1' or '2'; defaults to 1 when omitted.
 */
export const inningsSummaryQuerySchema = z.object({
  innings: z
    .union([z.literal('1'), z.literal('2')], {
      error: 'innings must be 1 or 2',
    })
    .transform((val) => Number(val))
    .optional()
    .default(1),
});
