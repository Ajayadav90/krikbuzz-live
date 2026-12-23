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

  it('validates WS_MAX_CONNECTIONS and WS_MAX_CONNECTIONS_PER_IP defaults and bounds', () => {
    const defaults = parseEnv({});
    assert.equal(defaults.wsMaxConnections, 500);
    assert.equal(defaults.wsMaxConnectionsPerIp, 10);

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
});
