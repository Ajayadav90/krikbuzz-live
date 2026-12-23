import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createErrorHandler } from '../../src/middleware/errorHandler.js';
import { isAllowedOrigin } from '../../src/ws/wsProtocol.js';
import { createAssistantProvider } from '../../src/ai/assistantProvider.js';
import { createModerationProvider } from '../../src/ai/moderationProvider.js';
import { parseEnv } from '../../src/config/env.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ENTRY = path.resolve(__dirname, '../../src/index.js');

function createMockRes() {
  return {
    statusCode: 200,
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
}

describe('Phase 9.4 deployment readiness', () => {
  it('exits non-zero cleanly on invalid production env without exposing secrets or reading server/.env', async () => {
    const sentinelDbSecret = 'sent1nel_db_password_99';
    const sentinelJwtSecret = 'short_jwt_sentinel';

    await assert.rejects(
      () =>
        execFileAsync(process.execPath, [SERVER_ENTRY], {
          cwd: os.tmpdir(),
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            NODE_ENV: 'production',
            DATABASE_URL: `postgresql://user:${sentinelDbSecret}@localhost:5432/krikbuzz_live`,
            JWT_SECRET: sentinelJwtSecret,
            CORS_ORIGIN: '*',
          },
          timeout: 10_000,
        }),
      (err) => {
        assert.notEqual(err.code, 0);
        const output = `${err.stdout || ''}\n${err.stderr || ''}`;
        assert.match(output, /Missing required production environment variables/);
        assert.doesNotMatch(output, new RegExp(sentinelDbSecret));
        assert.doesNotMatch(output, new RegExp(sentinelJwtSecret));
        return true;
      }
    );
  });

  it('redacts unhandled error messages and stack traces in production error handler logs and responses', () => {
    const handler = createErrorHandler({ nodeEnv: 'production' });
    const res = createMockRes();
    const originalError = console.error;
    const logged = [];
    console.error = (...args) => logged.push(args.join(' '));

    try {
      const boom = new Error('password=ultra_secret_db_value leaked');
      boom.code = 'ECONNRESET';
      handler(boom, {}, res, () => {});
    } finally {
      console.error = originalError;
    }

    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    });
    const combinedLogs = logged.join('\n');
    assert.match(combinedLogs, /code=ECONNRESET/);
    assert.doesNotMatch(combinedLogs, /ultra_secret_db_value/);
  });

  it('keeps WebSocket Origin allowlist aligned with parsed production CORS origins', () => {
    const env = parseEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@db.internal:5432/krikbuzz_live',
      JWT_SECRET: 'a'.repeat(32),
      CORS_ORIGIN: 'https://app.example.com, https://www.example.com',
    });

    assert.equal(isAllowedOrigin('https://app.example.com', env.corsOrigins), true);
    assert.equal(isAllowedOrigin('https://www.example.com', env.corsOrigins), true);
    assert.equal(isAllowedOrigin('https://app.example.com/', env.corsOrigins), false);
    assert.equal(isAllowedOrigin('http://app.example.com', env.corsOrigins), false);
    assert.equal(isAllowedOrigin('https://evil.example.com', env.corsOrigins), false);
    assert.equal(isAllowedOrigin(undefined, env.corsOrigins), true);
  });

  it('fails closed with 503 when AI_PROVIDER=gemini and GEMINI_API_KEY is missing (no mock fallback)', async () => {
    const env = parseEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@db.internal:5432/krikbuzz_live',
      JWT_SECRET: 'a'.repeat(32),
      CORS_ORIGIN: 'https://app.example.com',
      AI_PROVIDER: 'gemini',
    });

    const silentLogger = { error() {}, warn() {}, log() {} };
    const assistant = createAssistantProvider({
      env,
      fetchFn: () => {
        throw new Error('fetch should not be called without API key');
      },
      logger: silentLogger,
    });
    const moderation = createModerationProvider({
      env,
      fetchFn: () => {
        throw new Error('fetch should not be called without API key');
      },
      logger: silentLogger,
    });

    assert.equal(assistant.providerName, 'gemini');
    assert.equal(moderation.providerName, 'gemini');

    await assert.rejects(
      () => assistant.answerQuestion({ context: {}, question: 'Score?' }),
      (err) => err.statusCode === 503 && err.code === 'AI_UNAVAILABLE'
    );

    await assert.rejects(
      () => moderation.moderateMessage({ text: 'Great shot!' }),
      (err) => err.statusCode === 503 && err.code === 'MODERATION_UNAVAILABLE'
    );
  });
});
