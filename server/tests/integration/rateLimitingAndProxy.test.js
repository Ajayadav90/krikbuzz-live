import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createBoundedRateLimiter } from '../../src/utils/boundedRateLimiter.js';
import { createInningsSummaryService, createSummaryCache } from '../../src/services/inningsSummaryService.js';
import { computeScore } from '../../src/domain/cricketRules.js';
import {
  DEFAULT_AUTH_WINDOW_MS,
  DEFAULT_LOGIN_MAX_REQUESTS,
  DEFAULT_SIGNUP_MAX_REQUESTS,
} from '../../src/routes/authRoutes.js';
import {
  DEFAULT_SUMMARY_MAX_REQUESTS,
  DEFAULT_SUMMARY_RATE_WINDOW_MS,
} from '../../src/routes/matchRoutes.js';

function createTestEnv(overrides = {}) {
  return parseEnv({
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    JWT_EXPIRES_IN: '1h',
    AI_PROVIDER: 'mock',
    ...overrides,
  });
}

describe('Phase 9.2 rate limiting & TRUST_PROXY integration', () => {
  it('enforces independent bounded per-IP limiters on signup and login before authService runs', async () => {
    assert.equal(DEFAULT_AUTH_WINDOW_MS, 15 * 60_000);
    assert.equal(DEFAULT_SIGNUP_MAX_REQUESTS, 10);
    assert.equal(DEFAULT_LOGIN_MAX_REQUESTS, 20);

    let now = 1_000;
    let signupCalls = 0;
    let loginCalls = 0;

    const signupRateLimiter = createBoundedRateLimiter({
      maxAttempts: 2,
      windowMs: 60_000,
      maxKeys: 2,
      nowFn: () => now,
    });
    const loginRateLimiter = createBoundedRateLimiter({
      maxAttempts: 3,
      windowMs: 60_000,
      maxKeys: 2,
      nowFn: () => now,
    });

    const app = createApp({
      env: createTestEnv({ TRUST_PROXY: '1', TRUSTED_PROXY_IPS: '127.0.0.1,::1' }),
      dbHealthCheck: async () => ({ status: 'connected' }),
      signupRateLimiter,
      loginRateLimiter,
      authService: {
        async signup({ name, email }) {
          signupCalls += 1;
          return { id: 'u1', name, email, role: 'user' };
        },
        async login({ email }) {
          loginCalls += 1;
          return {
            token: 'unused-mock-token',
            user: { id: 'u1', name: 'Test', email, role: 'user' },
          };
        },
      },
      signAccessTokenFn: () => 'mock-jwt',
    });

    // Exhaust signup bucket for IP 1.2.3.4 (2 allowed, 3rd returns 429 before authService).
    for (let i = 0; i < 2; i += 1) {
      const ok = await request(app)
        .post('/api/auth/signup')
        .set('X-Forwarded-For', '1.2.3.4')
        .send({ name: 'Fan', email: `fan${i}@example.com`, password: 'Maple-river-dusk-orbit' });
      assert.equal(ok.status, 201);
    }
    const blockedSignup = await request(app)
      .post('/api/auth/signup')
      .set('X-Forwarded-For', '1.2.3.4')
      .send({ name: 'Fan', email: 'fan3@example.com', password: 'Maple-river-dusk-orbit' });

    assert.equal(blockedSignup.status, 429);
    assert.equal(blockedSignup.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(blockedSignup.headers['retry-after']) >= 1);
    assert.equal(JSON.stringify(blockedSignup.body).includes('Maple-river-dusk-orbit'), false);
    assert.equal(JSON.stringify(blockedSignup.body).includes('fan3@example.com'), false);
    assert.equal(signupCalls, 2);

    // Exhausting signup MUST NOT consume login capacity for the same IP.
    for (let i = 0; i < 3; i += 1) {
      const ok = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '1.2.3.4')
        .send({ email: 'fan0@example.com', password: 'Maple-river-dusk-orbit' });
      assert.equal(ok.status, 200);
    }
    const blockedLogin = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '1.2.3.4')
      .send({ email: 'fan0@example.com', password: 'Maple-river-dusk-orbit' });

    assert.equal(blockedLogin.status, 429);
    assert.equal(blockedLogin.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(blockedLogin.headers['retry-after']) >= 1);
    assert.equal(loginCalls, 3);

    // Verify bounded key storage (maxKeys = 2).
    await request(app)
      .post('/api/auth/signup')
      .set('X-Forwarded-For', '5.6.7.8')
      .send({ name: 'Other', email: 'other@example.com', password: 'Maple-river-dusk-orbit' });
    await request(app)
      .post('/api/auth/signup')
      .set('X-Forwarded-For', '9.10.11.12')
      .send({ name: 'Third', email: 'third@example.com', password: 'Maple-river-dusk-orbit' });
    assert.equal(signupRateLimiter.getTrackedKeyCount(), 2);

    // After window expires, IP 1.2.3.4 recovers cleanly.
    now += 61_000;
    const recoveredLogin = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '1.2.3.4')
      .send({ email: 'fan0@example.com', password: 'Maple-river-dusk-orbit' });
    assert.equal(recoveredLogin.status, 200);
  });

  it('enforces bounded per-IP rate limit on GET /summary before cache, DB, or AI work', async () => {
    assert.equal(DEFAULT_SUMMARY_MAX_REQUESTS, 30);
    assert.equal(DEFAULT_SUMMARY_RATE_WINDOW_MS, 60_000);

    let now = 5_000;
    let getMatchStateCalls = 0;
    let providerCalls = 0;

    const sampleBalls = [
      {
        id: 'b1',
        match_id: 'demo',
        seq: 1,
        innings: 1,
        over_number: 0,
        ball_number: 1,
        runs: 4,
        extras: 0,
        total_runs: 4,
        event_type: 'FOUR',
      },
    ];

    const summaryRateLimiter = createBoundedRateLimiter({
      maxAttempts: 2,
      windowMs: 60_000,
      maxKeys: 10,
      nowFn: () => now,
    });

    const inningsSummaryService = createInningsSummaryService({
      matchService: {
        async getMatchState(id) {
          getMatchStateCalls += 1;
          return {
            match: { id, title: 'Demo', status: 'completed' },
            score: computeScore(sampleBalls),
            balls: sampleBalls,
          };
        },
      },
      summaryProvider: {
        async summarizeInnings() {
          providerCalls += 1;
          return 'Completed summary text.';
        },
      },
      summaryCache: createSummaryCache({ nowFn: () => now }),
      nowFn: () => now,
      logger: { error() {} },
    });

    const app = createApp({
      env: createTestEnv({ TRUST_PROXY: '1', TRUSTED_PROXY_IPS: '127.0.0.1,::1' }),
      dbHealthCheck: async () => ({ status: 'connected' }),
      inningsSummaryService,
      summaryRateLimiter,
    });

    // 1st request: cache miss (calls DB + provider).
    const r1 = await request(app)
      .get('/api/matches/demo/summary?innings=1')
      .set('X-Forwarded-For', '203.0.113.10');
    assert.equal(r1.status, 200);
    assert.equal(providerCalls, 1);
    assert.equal(getMatchStateCalls, 1);

    // 2nd request: cache hit (still consumes rate-limit quota!).
    const r2 = await request(app)
      .get('/api/matches/demo/summary?innings=1')
      .set('X-Forwarded-For', '203.0.113.10');
    assert.equal(r2.status, 200);
    assert.equal(providerCalls, 1);
    assert.equal(getMatchStateCalls, 2);

    // 3rd request from same IP: blocked BEFORE getMatchState, cache, or provider.
    const r3 = await request(app)
      .get('/api/matches/demo/summary?innings=1')
      .set('X-Forwarded-For', '203.0.113.10');
    assert.equal(r3.status, 429);
    assert.equal(r3.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(r3.headers['retry-after']) >= 1);
    assert.equal(getMatchStateCalls, 2);
    assert.equal(providerCalls, 1);

    // Different client IP has an independent bucket.
    const rOther = await request(app)
      .get('/api/matches/demo/summary?innings=1')
      .set('X-Forwarded-For', '203.0.113.20');
    assert.equal(rOther.status, 200);
    assert.equal(providerCalls, 1);
  });

  it('ignores spoofed X-Forwarded-For when TRUST_PROXY=false and trusts only configured hop count when TRUST_PROXY=1', async () => {
    // TRUST_PROXY=false: rotating X-Forwarded-For MUST NOT bypass rate limit.
    const directLimiter = createBoundedRateLimiter({ maxAttempts: 2, windowMs: 60_000 });
    const directApp = createApp({
      env: createTestEnv({ TRUST_PROXY: 'false' }),
      dbHealthCheck: async () => ({ status: 'connected' }),
      loginRateLimiter: directLimiter,
      authService: {
        async signup() { return {}; },
        async login({ email }) {
          return { token: 't', user: { id: 'u1', name: 'A', email, role: 'user' } };
        },
      },
      signAccessTokenFn: () => 't',
    });

    assert.equal(
      (await request(directApp)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '198.51.100.1')
        .send({ email: 'a@example.com', password: 'pw' })).status,
      200
    );
    assert.equal(
      (await request(directApp)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '198.51.100.2')
        .send({ email: 'a@example.com', password: 'pw' })).status,
      200
    );
    // 3rd request with a brand-new fake X-Forwarded-For header is STILL blocked!
    const spoofBlocked = await request(directApp)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.3')
      .send({ email: 'a@example.com', password: 'pw' });
    assert.equal(spoofBlocked.status, 429);
    assert.equal(directLimiter.getTrackedKeyCount(), 1);

    // TRUST_PROXY=1 with allowlisted 127.0.0.1/::1: Express takes ONLY rightmost proxy-appended IP.
    const proxyLimiter = createBoundedRateLimiter({ maxAttempts: 2, windowMs: 60_000 });
    const proxyApp = createApp({
      env: createTestEnv({ TRUST_PROXY: '1', TRUSTED_PROXY_IPS: '127.0.0.1,::1' }),
      dbHealthCheck: async () => ({ status: 'connected' }),
      loginRateLimiter: proxyLimiter,
      authService: {
        async signup() { return {}; },
        async login({ email }) {
          return { token: 't', user: { id: 'u1', name: 'A', email, role: 'user' } };
        },
      },
      signAccessTokenFn: () => 't',
    });

    assert.equal(
      (await request(proxyApp)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '10.0.0.1, 203.0.113.50')
        .send({ email: 'a@example.com', password: 'pw' })).status,
      200
    );
    assert.equal(
      (await request(proxyApp)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '10.0.0.2, 203.0.113.50')
        .send({ email: 'a@example.com', password: 'pw' })).status,
      200
    );
    // Spoofing leftmost IP while rightmost trusted hop stays 203.0.113.50 MUST still hit 429.
    const leftmostSpoofBlocked = await request(proxyApp)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '10.0.0.3, 203.0.113.50')
      .send({ email: 'a@example.com', password: 'pw' });
    assert.equal(leftmostSpoofBlocked.status, 429);
    assert.equal(proxyLimiter.getTrackedKeyCount(), 1);

    // TRUST_PROXY=1 with EMPTY TRUSTED_PROXY_IPS MUST trust NO peers (ignores X-Forwarded-For).
    const emptyAllowlistLimiter = createBoundedRateLimiter({ maxAttempts: 1, windowMs: 60_000 });
    const emptyAllowlistApp = createApp({
      env: createTestEnv({ TRUST_PROXY: '1', TRUSTED_PROXY_IPS: '' }),
      dbHealthCheck: async () => ({ status: 'connected' }),
      loginRateLimiter: emptyAllowlistLimiter,
      authService: {
        async signup() { return {}; },
        async login({ email }) {
          return { token: 't', user: { id: 'u1', name: 'A', email, role: 'user' } };
        },
      },
      signAccessTokenFn: () => 't',
    });
    assert.equal(
      (await request(emptyAllowlistApp)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.70')
        .send({ email: 'a@example.com', password: 'pw' })).status,
      200
    );
    assert.equal(
      (await request(emptyAllowlistApp)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.71')
        .send({ email: 'a@example.com', password: 'pw' })).status,
      429
    );
    assert.equal(emptyAllowlistLimiter.getTrackedKeyCount(), 1);
  });
});
