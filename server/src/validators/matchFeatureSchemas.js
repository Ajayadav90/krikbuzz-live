import { z } from 'zod';
import { PREDICTION_BUCKETS } from '../domain/cricketRules.js';

export const MAX_MATCH_ID_LENGTH = 100;
export const MAX_OVER_NUMBER = 32767;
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
