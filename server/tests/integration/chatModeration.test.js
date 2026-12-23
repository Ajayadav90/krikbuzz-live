import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { WebSocket } from 'ws';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createChatService } from '../../src/services/chatService.js';
import { createChatRateLimiter } from '../../src/utils/chatRateLimiter.js';
import { createGeminiModerationProvider } from '../../src/ai/geminiModerationProvider.js';
import { createPredictionService } from '../../src/services/predictionService.js';
import { buildChatMessage } from '../../src/ws/wsProtocol.js';
import { createWebSocketHub } from '../../src/ws/wsServer.js';
import { signAccessToken } from '../../src/utils/jwt.js';

function createTestEnv() {
  return parseEnv({
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    JWT_EXPIRES_IN: '1h',
    AI_PROVIDER: 'gemini',
  });
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

describe('Phase 5.5 chat moderation integration', () => {
  it('enforces order: rate limit -> Gemini moderation -> persist/broadcast; handles 201, 422, 503, and 429 cleanly', async () => {
    const env = createTestEnv();
    const jwtConfig = { jwtSecret: env.jwtSecret, jwtExpiresIn: env.jwtExpiresIn };
    const storedMessages = [];
    const sequenceQueue = [
      // 1: allowed
      async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: JSON.stringify({ allowed: true, category: null }) }] } }],
          };
        },
      }),
      // 2: harassment rejection -> 422
      async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: JSON.stringify({ allowed: false, category: 'harassment' }) }] } }],
          };
        },
      }),
      // 3: provider outage -> 503
      async () => ({
        ok: false,
        status: 429,
      }),
      // 4: allowed
      async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: JSON.stringify({ allowed: true, category: null }) }] } }],
          };
        },
      }),
      // 5: malformed provider JSON -> 503
      async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: 'corrupt-output' }] } }],
          };
        },
      }),
    ];
    let geminiCalls = 0;

    const moderator = createGeminiModerationProvider({
      apiKey: 'fake-key-never-exposed',
      fetchFn: async () => {
        const handler = sequenceQueue[geminiCalls];
        geminiCalls += 1;
        return handler();
      },
      logger: { error() {} },
    });

    const matchQueries = {
      async findMatchById(id) {
        return id === 'demo' ? { id: 'demo', title: 'Demo', status: 'live' } : null;
      },
    };
    let wsHub;
    let msgId = 1;

    const chatService = createChatService({
      matchQueries,
      rateLimiter: createChatRateLimiter({ maxAttempts: 5, windowMs: 10_000, nowFn: () => 10_000 }),
      moderateMessage: moderator.moderateMessage,
      chatQueries: {
        async insertChatMessage({ matchId, userId, text }) {
          const row = {
            id: `m-${msgId++}`,
            match_id: matchId,
            user_id: userId,
            author_name: 'Virat',
            text,
            created_at: '2026-12-22T00:00:00.000Z',
          };
          storedMessages.push(row);
          return row;
        },
        async getRecentMessagesForMatch(matchId, limit) {
          return storedMessages.filter((m) => m.match_id === matchId).slice(-limit);
        },
      },
      onMessagePersisted: ({ matchId, message }) => {
        if (wsHub) {
          wsHub.broadcastMatchEvent(matchId, buildChatMessage({ matchId, message }));
        }
      },
      logger: { log() {}, error() {} },
    });

    const predictionService = createPredictionService({
      matchQueries,
      predictionQueries: {
        async createPredictionTx() { return {}; },
        async getUserPredictionsForMatch() { return []; },
        async getLeaderboardForMatch() { return []; },
        async settleOverPredictions() { return []; },
      },
    });

    wsHub = createWebSocketHub({
      matchService: {
        async getMatch(id) {
          return { id, status: 'live' };
        },
        async getReplayBallsAfterSeq() {
          return [];
        },
      },
      logger: { log() {}, error() {} },
    });

    const app = createApp({
      env,
      dbHealthCheck: async () => ({ status: 'connected' }),
      predictionService,
      chatService,
    });

    const server = http.createServer(app);
    wsHub.attachToServer(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const token = signAccessToken({ id: 'u1', email: 'v@example.com', role: 'user' }, jwtConfig);

    try {
      const wsClient = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

      // Attempt 1: allowed -> 201
      const r1 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: 'Superb batting!' });
      assert.equal(r1.status, 201);
      assert.equal(r1.body.message.text, 'Superb batting!');

      // Attempt 2: harassment -> 422 MODERATION_REJECTED (not persisted, not broadcast, consumes slot!)
      const r2 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: 'abusive content placeholder' });
      assert.equal(r2.status, 422);
      assert.equal(r2.body.error.code, 'MODERATION_REJECTED');
      assert.equal(JSON.stringify(r2.body).includes('abusive content placeholder'), false);

      // Attempt 3: Gemini HTTP 429 -> 503 MODERATION_UNAVAILABLE (not persisted, not broadcast, consumes slot!)
      const r3 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: 'normal message during outage' });
      assert.equal(r3.status, 503);
      assert.equal(r3.body.error.code, 'MODERATION_UNAVAILABLE');
      assert.equal(JSON.stringify(r3.body).includes('fake-key'), false);

      // Attempt 4: allowed -> 201
      const r4 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: 'Six over long on!' });
      assert.equal(r4.status, 201);

      // Attempt 5: corrupt provider output -> 503 MODERATION_UNAVAILABLE (consumes 5th slot!)
      const r5 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: 'another message' });
      assert.equal(r5.status, 503);
      assert.equal(r5.body.error.code, 'MODERATION_UNAVAILABLE');

      // Attempt 6: MUST return 429 WITHOUT invoking Gemini again!
      const r6 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: 'sixth attempt' });
      assert.equal(r6.status, 429);
      assert.equal(r6.body.error.code, 'RATE_LIMITED');
      assert.ok(Number(r6.headers['retry-after']) >= 1);
      assert.equal(geminiCalls, 5);

      await new Promise((resolve) => setTimeout(resolve, 40));

      // Only attempts 1 and 4 were persisted and broadcast.
      assert.deepEqual(
        storedMessages.map((m) => m.text),
        ['Superb batting!', 'Six over long on!']
      );
      assert.deepEqual(
        wsClient.messages.filter((m) => m.type === 'chat').map((m) => m.message.text),
        ['Superb batting!', 'Six over long on!']
      );

      // Public history contract remains unchanged.
      const history = await request(app).get('/api/matches/demo/chat');
      assert.equal(history.status, 200);
      assert.equal(history.body.matchId, 'demo');
      assert.deepEqual(
        history.body.messages.map((m) => m.text),
        ['Superb batting!', 'Six over long on!']
      );

      wsClient.ws.close();
    } finally {
      await wsHub.close();
      if (server.listening) await new Promise((resolve) => server.close(() => resolve()));
    }
  });
});
