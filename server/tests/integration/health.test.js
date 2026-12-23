import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  CORS_ORIGIN: 'http://localhost:5173',
});

describe('HTTP foundation & /health', () => {
  it('GET /api/health returns 200 with exact body { status: "ok" }', async () => {
    const app = createApp({
      env: testEnv,
      dbHealthCheck: async () => ({ status: 'error', code: 'ECONNREFUSED' }),
    });

    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
    assert.deepEqual(Object.keys(res.body), ['status']);
  });

  it('returns 200 ok when database connectivity succeeds', async () => {
    const app = createApp({
      env: testEnv,
      dbHealthCheck: async () => ({ status: 'connected' }),
    });

    const res = await request(app).get('/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.body.database.status, 'connected');
    assert.equal(res.body.service, 'krikbuzz-live-api');
  });

  it('returns 503 degraded when database is unavailable', async () => {
    const app = createApp({
      env: testEnv,
      dbHealthCheck: async () => ({ status: 'error', code: 'ECONNREFUSED' }),
    });

    const res = await request(app).get('/health');
    assert.equal(res.status, 503);
    assert.equal(res.body.status, 'degraded');
    assert.equal(res.body.database.status, 'error');
  });

  it('returns 503 degraded when database is not configured and exposes no secrets', async () => {
    const app = createApp({
      env: testEnv,
      dbHealthCheck: async () => ({ status: 'not_configured' }),
    });

    const res = await request(app).get('/health');
    assert.equal(res.status, 503);
    assert.equal(res.body.status, 'degraded');
    assert.deepEqual(res.body.database, { status: 'not_configured' });
    assert.equal(res.body.database.url, undefined);
    assert.equal(res.body.database.connectionString, undefined);
  });

  it('keeps HTTP liveness /api/health at 200 even when database is not configured', async () => {
    const app = createApp({
      env: testEnv,
      dbHealthCheck: async () => ({ status: 'not_configured' }),
    });

    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
  });

  it('returns standardized 404 JSON for unknown routes', async () => {
    const app = createApp({
      env: testEnv,
      dbHealthCheck: async () => ({ status: 'connected' }),
    });

    const res = await request(app).get('/api/does-not-exist');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });

  it('returns 400 INVALID_JSON on malformed request bodies', async () => {
    const app = createApp({
      env: testEnv,
      dbHealthCheck: async () => ({ status: 'connected' }),
    });

    const res = await request(app)
      .post('/health')
      .set('Content-Type', 'application/json')
      .send('{bad-json');

    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'INVALID_JSON');
  });

  it('allows configured CORS origin and omits header for disallowed origin', async () => {
    const app = createApp({
      env: testEnv,
      dbHealthCheck: async () => ({ status: 'connected' }),
    });

    const allowed = await request(app)
      .get('/health')
      .set('Origin', 'http://localhost:5173');
    assert.equal(allowed.headers['access-control-allow-origin'], 'http://localhost:5173');

    const denied = await request(app)
      .get('/health')
      .set('Origin', 'https://evil.example.com');
    assert.equal(denied.headers['access-control-allow-origin'], undefined);
  });

  it('accepts JSON payloads within 100kb and rejects oversized payloads with 413 PAYLOAD_TOO_LARGE', async () => {
    let controllerReached = false;
    const app = createApp({
      env: testEnv,
      dbHealthCheck: async () => ({ status: 'connected' }),
      aiAssistantService: {
        async askQuestion() {
          controllerReached = true;
          return 'ok';
        },
      },
    });

    // Within 100kb: parses normally and reaches validation/handler.
    const withinLimit = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'How many runs?' });
    assert.equal(withinLimit.status, 200);
    assert.equal(controllerReached, true);

    // Over 100kb: rejected with 413 before reaching route controller.
    controllerReached = false;
    const oversized = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'x'.repeat(120 * 1024) });
    assert.equal(oversized.status, 413);
    assert.equal(oversized.body.error.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(controllerReached, false);
  });
});
