import { ZodError } from 'zod';
import { AppError } from '../utils/errors.js';

const PG_ERROR_MAP = {
  '23505': { status: 409, code: 'CONFLICT', message: 'Resource already exists' },
  '23503': { status: 400, code: 'INVALID_REFERENCE', message: 'Referenced record does not exist' },
  '22P02': { status: 400, code: 'INVALID_INPUT', message: 'Invalid input syntax' },
  '23514': { status: 400, code: 'CONSTRAINT_VIOLATION', message: 'Data violates a constraint' },
};

export function createErrorHandler({ nodeEnv = 'development' } = {}) {
  // Express identifies error-handling middleware by its 4-argument signature.
  return function errorHandler(err, _req, res, _next) {
    if (err instanceof AppError) {
      const payload = {
        error: {
          code: err.code,
          message: err.message,
        },
      };
      if (err.details !== undefined) {
        payload.error.details = err.details;
      }
      return res.status(err.statusCode).json(payload);
    }

    if (err instanceof ZodError) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: err.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      });
    }

    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request payload exceeds the maximum allowed size',
        },
      });
    }

    if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Malformed JSON request body',
        },
      });
    }

    const pgMapping = err?.code ? PG_ERROR_MAP[err.code] : undefined;
    if (pgMapping) {
      return res.status(pgMapping.status).json({
        error: {
          code: pgMapping.code,
          message: pgMapping.message,
        },
      });
    }

    if (nodeEnv !== 'test') {
      if (nodeEnv === 'production') {
        const tag = err?.code || err?.name || 'INTERNAL_ERROR';
        console.error(`[error] unhandled code=${tag}`);
      } else {
        console.error('[error]', err);
      }
    }

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: nodeEnv === 'production' ? 'Internal server error' : err?.message || 'Internal server error',
      },
    });
  };
}
