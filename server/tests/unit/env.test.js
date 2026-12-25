import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getStartupDiagnostics, parseEnv } from '../../src/config/env.js';

const VALID_PROD_BASE = {
  NODE_ENV: 'production',
  PORT: '8080',
  DATABASE_URL: 'postgresql://user:supersecret@db.internal:5432/krikbuzz_live',
  JWT_SECRET: 's3cr3t_random_prod_jwt_key_value_over_32_chars',
  CORS_ORIGIN: 'https://krikbuzz.example.com',
};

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

  it('validates WS_MAX_CONNECTIONS and WS_MAX_CONNECTIONS_PER_IP defaults and bounds', () => {
    const defaults = parseEnv({});
    assert.equal(defaults.wsMaxConnections, 500);
    assert.equal(defaults.wsMaxConnectionsPerIp, 100);

    const custom = parseEnv({
      WS_MAX_CONNECTIONS: '250',
      WS_MAX_CONNECTIONS_PER_IP: '5',
    });
    assert.equal(custom.wsMaxConnections, 250);
    assert.equal(custom.wsMaxConnectionsPerIp, 5);

    for (const bad of [
      { WS_MAX_CONNECTIONS: '0' },
      { WS_MAX_CONNECTIONS: '-5' },
      { WS_MAX_CONNECTIONS_PER_IP: '0' },
      { WS_MAX_CONNECTIONS_PER_IP: 'abc' },
    ]) {
      assert.throws(() => parseEnv(bad), /Invalid environment configuration/);
    }
  });

  it('validates TRUSTED_PROXY_IPS strictly (exact IPv4/IPv6, CIDR, IPv4-mapped IPv6, rejects invalid/hostnames)', () => {
    assert.deepEqual(parseEnv({}).trustedProxyIps, []);
    assert.deepEqual(
      parseEnv({ TRUSTED_PROXY_IPS: ' 10.0.0.1 , 192.168.1.0/24 , ::ffff:127.0.0.1 , 2001:0db8::1 ' }).trustedProxyIps,
      ['10.0.0.1', '192.168.1.0/24', '127.0.0.1', '2001:db8::1']
    );

    for (const bad of [
      'proxy.example.com',
      '*',
      '10.0.0.1/33',
      '10.0.0.1/-1',
      '2001:db8::/129',
      '999.0.0.1',
      '10.0.0.1/abc',
      '10.0.0.1/8/16',
      'fc-not-an-ip',
    ]) {
      assert.throws(
        () => parseEnv({ TRUSTED_PROXY_IPS: bad }),
        /Invalid environment configuration/,
        `Expected TRUSTED_PROXY_IPS=${bad} to fail`
      );
    }
  });

  it('validates DATABASE_URL scheme without leaking credentials in errors', () => {
    const valid = parseEnv({
      DATABASE_URL: 'postgres://user:my-secret-pw@localhost:5432/krikbuzz_live',
    });
    assert.equal(valid.databaseUrl, 'postgres://user:my-secret-pw@localhost:5432/krikbuzz_live');

    for (const bad of [
      'mysql://user:my-secret-pw@localhost:3306/db',
      'http://user:my-secret-pw@localhost:5432/db',
      'not-a-url-my-secret-pw',
      'postgresql:///only-path',
    ]) {
      assert.throws(
        () => parseEnv({ DATABASE_URL: bad }),
        (err) => {
          assert.match(err.message, /DATABASE_URL/);
          assert.doesNotMatch(err.message, /my-secret-pw/);
          assert.doesNotMatch(err.message, /user:/);
          return true;
        },
        `Expected DATABASE_URL to fail safely for invalid format`
      );
    }
  });

  it('validates CORS_ORIGIN format (rejects paths, trailing slashes, credentials, and non-http schemes)', () => {
    assert.deepEqual(parseEnv({ CORS_ORIGIN: '*' }).corsOrigins, ['*']);

    for (const bad of [
      'https://app.example.com/',
      'https://app.example.com/path',
      'https://app.example.com?foo=bar',
      'https://user:pass@app.example.com',
      'ftp://app.example.com',
      'not-an-origin',
    ]) {
      assert.throws(
        () => parseEnv({ CORS_ORIGIN: bad }),
        /CORS_ORIGIN/,
        `Expected CORS_ORIGIN=${bad} to fail`
      );
    }
  });

  it('validates optional HOST, JWT_EXPIRES_IN, and GEMINI_MODEL', () => {
    assert.equal(parseEnv({}).host, undefined);
    assert.equal(parseEnv({ HOST: '' }).host, undefined);
    assert.equal(parseEnv({ HOST: ' 0.0.0.0 ' }).host, '0.0.0.0');
    assert.equal(parseEnv({ HOST: '127.0.0.1' }).host, '127.0.0.1');
    assert.equal(parseEnv({ HOST: '::1' }).host, '::1');
    assert.equal(parseEnv({ HOST: 'localhost' }).host, 'localhost');
    assert.equal(parseEnv({ HOST: 'api.internal' }).host, 'api.internal');
    for (const badHost of [
      'http://0.0.0.0',
      '0.0.0.0/path',
      '127.0.0.1?foo=bar',
      '127.0.0.1#frag',
      '127.0.0.1\n',
      '\r127.0.0.1',
      '127.0.0.1\t',
      '127.0\x00.0.1',
      '127.0.0.1\x1f',
      '127.0.0.1\x7f',
      'bad host',
    ]) {
      assert.throws(
        () => parseEnv({ HOST: badHost }),
        (err) => {
          assert.match(err.message, /HOST/);
          assert.doesNotMatch(err.message, /foo=bar|frag|bad host/);
          return true;
        },
        `Expected HOST=${JSON.stringify(badHost)} to fail`
      );
    }

    for (const good of ['3600', '60s', '30m', '24h', '7d', '1w', '1y', '500ms']) {
      assert.equal(parseEnv({ JWT_EXPIRES_IN: good }).jwtExpiresIn, good);
    }
    for (const bad of ['', '0', '-5m', '0d', 'forever', '7 d']) {
      assert.throws(() => parseEnv({ JWT_EXPIRES_IN: bad }), /JWT_EXPIRES_IN/);
    }

    assert.equal(parseEnv({ GEMINI_MODEL: 'gemini-2.5-flash' }).geminiModel, 'gemini-2.5-flash');
    for (const bad of ['', 'model with spaces', 'models/foo', '../secret']) {
      assert.throws(() => parseEnv({ GEMINI_MODEL: bad }), /GEMINI_MODEL/);
    }
  });

  it('rejects placeholder JWT_SECRET and unapproved AI_PROVIDER=mock in production', () => {
    assert.throws(
      () =>
        parseEnv({
          ...VALID_PROD_BASE,
          JWT_SECRET: 'replace_with_a_long_random_secret',
        }),
      /JWT_SECRET/
    );

    assert.throws(
      () =>
        parseEnv({
          ...VALID_PROD_BASE,
          AI_PROVIDER: 'mock',
        }),
      /ALLOW_MOCK_AI_IN_PRODUCTION/
    );

    assert.throws(
      () =>
        parseEnv({
          ...VALID_PROD_BASE,
          ALLOW_MOCK_AI_IN_PRODUCTION: 'yes',
        }),
      /ALLOW_MOCK_AI_IN_PRODUCTION/
    );

    const allowedMock = parseEnv({
      ...VALID_PROD_BASE,
      AI_PROVIDER: 'mock',
      ALLOW_MOCK_AI_IN_PRODUCTION: 'true',
    });
    assert.equal(allowedMock.aiProvider, 'mock');
    assert.equal(allowedMock.allowMockAiInProduction, true);
  });

  it('emits safe startup diagnostics without leaking secret values', () => {
    const missingKeyEnv = parseEnv({
      ...VALID_PROD_BASE,
      TRUST_PROXY: '1',
      CORS_ORIGIN: 'http://krikbuzz.example.com',
      WS_MAX_CONNECTIONS: '5',
      WS_MAX_CONNECTIONS_PER_IP: '10',
    });
    const diagnostics = getStartupDiagnostics(missingKeyEnv);
    const codes = diagnostics.map((d) => d.code);
    assert.ok(codes.includes('GEMINI_API_KEY_MISSING'));
    assert.ok(codes.includes('TRUSTED_PROXY_IPS_EMPTY'));
    assert.ok(codes.includes('WS_LIMIT_PER_IP_EXCEEDS_TOTAL'));
    assert.ok(codes.includes('CORS_ORIGIN_INSECURE_HTTP'));

    const placeholderKeyEnv = parseEnv({
      ...VALID_PROD_BASE,
      GEMINI_API_KEY: 'replace_with_your_gemini_api_key',
    });
    const placeholderCodes = getStartupDiagnostics(placeholderKeyEnv).map((d) => d.code);
    assert.ok(placeholderCodes.includes('GEMINI_API_KEY_PLACEHOLDER'));

    const mockProdEnv = parseEnv({
      ...VALID_PROD_BASE,
      AI_PROVIDER: 'mock',
      ALLOW_MOCK_AI_IN_PRODUCTION: 'true',
      TRUST_PROXY: 'false',
      TRUSTED_PROXY_IPS: '127.0.0.1',
    });
    const mockDiagnostics = getStartupDiagnostics(mockProdEnv);
    const mockCodes = mockDiagnostics.map((d) => d.code);
    assert.ok(mockCodes.includes('AI_PROVIDER_MOCK'));
    assert.ok(mockCodes.includes('TRUST_PROXY_DISABLED_WITH_ALLOWLIST'));

    const serialized = JSON.stringify([...diagnostics, ...mockDiagnostics]);
    assert.doesNotMatch(serialized, /supersecret/);
    assert.doesNotMatch(serialized, /s3cr3t_random_prod_jwt_key/);
  });
});
