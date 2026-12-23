import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseEnv } from '../../src/config/env.js';

describe('parseEnv', () => {
  it('applies safe development defaults when optional values are omitted', () => {
    const env = parseEnv({});
    assert.equal(env.nodeEnv, 'development');
    assert.equal(env.port, 5000);
    assert.deepEqual(env.corsOrigins, ['http://localhost:5173']);
    assert.equal(env.aiProvider, 'gemini');
  });

  it('parses comma-separated CORS origins cleanly', () => {
    const env = parseEnv({
      CORS_ORIGIN: ' https://app.example.com , http://localhost:5173 ',
    });
    assert.deepEqual(env.corsOrigins, ['https://app.example.com', 'http://localhost:5173']);
  });

  it('rejects invalid PORT values', () => {
    assert.throws(() => parseEnv({ PORT: '99999' }), /Invalid environment configuration/);
  });

  it('fails fast in production when required secrets or DB URL are missing', () => {
    assert.throws(
      () => parseEnv({ NODE_ENV: 'production' }),
      /Missing required production environment variables/
    );
  });

  it('rejects wildcard CORS_ORIGIN in production', () => {
    assert.throws(
      () =>
        parseEnv({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://user:pass@host/db',
          JWT_SECRET: 'a'.repeat(32),
          CORS_ORIGIN: '*',
        }),
      /CORS_ORIGIN/
    );
  });

  it('accepts valid production configuration', () => {
    const env = parseEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      DATABASE_URL: 'postgresql://user:pass@host/db',
      JWT_SECRET: 'a'.repeat(32),
      CORS_ORIGIN: 'https://krikbuzz.example.com',
    });
    assert.equal(env.port, 8080);
    assert.equal(env.nodeEnv, 'production');
    assert.equal(env.trustProxy, false);
  });

  it('validates TRUST_PROXY strictly (default false, explicit non-negative hop count, rejects true/invalid)', () => {
    assert.equal(parseEnv({}).trustProxy, false);
    assert.equal(parseEnv({ TRUST_PROXY: 'false' }).trustProxy, false);
    assert.equal(parseEnv({ TRUST_PROXY: '' }).trustProxy, false);
    assert.equal(parseEnv({ TRUST_PROXY: '0' }).trustProxy, 0);
    assert.equal(parseEnv({ TRUST_PROXY: '1' }).trustProxy, 1);
    assert.equal(parseEnv({ TRUST_PROXY: ' 2 ' }).trustProxy, 2);

    for (const bad of ['true', 'TRUE', '-1', '1.5', 'abc', 'yes', '1a']) {
      assert.throws(
        () => parseEnv({ TRUST_PROXY: bad }),
        /Invalid environment configuration/,
        `Expected TRUST_PROXY=${bad} to fail`
      );
    }
  });
});
