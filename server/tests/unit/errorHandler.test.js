import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createErrorHandler } from '../../src/middleware/errorHandler.js';
import { AppError } from '../../src/utils/errors.js';

function createMockRes() {
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('errorHandler', () => {
  const handler = createErrorHandler({ nodeEnv: 'production' });

  it('maps AppError cleanly with statusCode and code', () => {
    const res = createMockRes();
    handler(AppError.conflict('Email already registered'), {}, res, () => {});
    assert.equal(res.statusCode, 409);
    assert.deepEqual(res.body, {
      error: { code: 'CONFLICT', message: 'Email already registered' },
    });
  });

  it('maps PostgreSQL unique violation (23505) to 409 Conflict', () => {
    const res = createMockRes();
    handler({ code: '23505', detail: 'Key (email)=(a@b.com) already exists.' }, {}, res, () => {});
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error.code, 'CONFLICT');
  });

  it('maps PostgreSQL foreign key violation (23503) to 400', () => {
    const res = createMockRes();
    handler({ code: '23503' }, {}, res, () => {});
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error.code, 'INVALID_REFERENCE');
  });

  it('hides internal error message details in production', () => {
    const res = createMockRes();
    handler(new Error('sensitive internal detail'), {}, res, () => {});
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, {
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
  });
});
