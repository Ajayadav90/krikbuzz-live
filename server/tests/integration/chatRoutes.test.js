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
  });
}

function createDeferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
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

async function waitFor(predicate, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function buildIntegrationRig({ failInsert = false, replayHook = null } = {}) {
  const env = createTestEnv();
  const jwtConfig = { jwtSecret: env.jwtSecret, jwtExpiresIn: env.jwtExpiresIn };
  const matches = new Map([
    ['demo', { id: 'demo', title: 'Krikbuzz Demo Match', status: 'live' }],
    ['other', { id: 'other', title: 'Other Match', status: 'live' }],
  ]);
  const users = new Map([
    ['user-1', { id: 'user-1', name: 'Virat', email: 'v@example.com', password_hash: 'hash' }],
    ['user-2', { id: 'user-2', name: 'Smriti', email: 's@example.com', password_hash: 'hash' }],
  ]);
  const storedMessages = [];
  let seq = 1;
  let now = 10_000;
  let wsHub;

  const matchQueries = {
    async findMatchById(id) {
      return matches.get(id) || null;
    },
  };

  const predictionService = createPredictionService({
    matchQueries,
    predictionQueries: {
      async createPredictionTx() { return {}; },
      async getUserPredictionsForMatch() { return []; },
      async getLeaderboardForMatch() { return []; },
      async settleOverPredictions() { return []; },
    },
  });

  const chatService = createChatService({
    matchQueries,
    rateLimiter: createChatRateLimiter({ nowFn: () => now }),
    chatQueries: {
      async insertChatMessage({ matchId, userId, text }) {
        if (failInsert) {
          throw new Error('db failure');
        }
        const row = {
          id: `msg-${seq++}`,
          match_id: matchId,
          user_id: userId,
          author_name: users.get(userId).name,
          text,
          created_at: new Date(now + seq * 1000).toISOString(),
        };
        storedMessages.push(row);
        return row;
      },
      async getRecentMessagesForMatch(matchId, limit) {
        return storedMessages
          .filter((m) => m.match_id === matchId)
          .slice(-limit);
      },
    },
    onMessagePersisted: ({ matchId, message }) => {
      if (wsHub) {
        wsHub.broadcastMatchEvent(matchId, buildChatMessage({ matchId, message }));
      }
    },
    logger: { log() {}, error() {} },
  });

  wsHub = createWebSocketHub({
    matchService: {
      async getMatch(id) {
        const m = matches.get(id);
        if (!m) throw Object.assign(new Error('not found'), { statusCode: 404 });
        return m;
      },
      async getReplayBallsAfterSeq(id, since) {
        if (replayHook) return replayHook(id, since);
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

  const token1 = signAccessToken({ id: 'user-1', email: 'v@example.com', role: 'user' }, jwtConfig);
  const token2 = signAccessToken({ id: 'user-2', email: 's@example.com', role: 'user' }, jwtConfig);

  return {
    app,
    wsHub,
    storedMessages,
    token1,
    token2,
    advanceTime: (ms) => {
      now += ms;
    },
  };
}

describe('chat API & WebSocket integration', () => {
  it('enforces auth, strict validation, unknown match, safe projection, and chronological history limit', async () => {
    const rig = buildIntegrationRig();

    // Unauthenticated POST rejected.
    const unauth = await request(rig.app)
      .post('/api/matches/demo/chat')
      .send({ text: 'Hello' });
    assert.equal(unauth.status, 401);

    // Invalid / spoofed / blank / oversized bodies -> 400.
    for (const badBody of [
      {},
      { text: '   ' },
      { text: 'x'.repeat(1001) },
      { text: 'hi', user_id: 'user-2' },
    ]) {
      const res = await request(rig.app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${rig.token1}`)
        .send(badBody);
      assert.equal(res.status, 400);
    }

    // Unknown match -> 404 on both POST and GET.
    const postMissing = await request(rig.app)
      .post('/api/matches/missing/chat')
      .set('Authorization', `Bearer ${rig.token1}`)
      .send({ text: 'Hello' });
    assert.equal(postMissing.status, 404);

    const getMissing = await request(rig.app).get('/api/matches/missing/chat');
    assert.equal(getMissing.status, 404);

    // Valid POSTs use req.user.id and return safe public fields only.
    const m1 = await request(rig.app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${rig.token1}`)
      .send({ text: '  First message  ' });
    const m2 = await request(rig.app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${rig.token2}`)
      .send({ text: 'Second message' });
    const m3 = await request(rig.app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${rig.token1}`)
      .send({ text: 'Third message' });

    assert.equal(m1.status, 201);
    assert.equal(m2.status, 201);
    assert.equal(m3.status, 201);
    assert.deepEqual(Object.keys(m1.body.message).sort(), [
      'author_name',
      'created_at',
      'id',
      'match_id',
      'text',
      'user_id',
    ]);
    assert.equal(m1.body.message.user_id, 'user-1');
    assert.equal(m1.body.message.author_name, 'Virat');
    assert.equal(m1.body.message.text, 'First message');

    // Public GET history returns chronological order and respects limit.
    const history = await request(rig.app).get('/api/matches/demo/chat?limit=2');
    assert.equal(history.status, 200);
    assert.equal(history.body.matchId, 'demo');
    assert.deepEqual(
      history.body.messages.map((m) => m.text),
      ['Second message', 'Third message']
    );
    assert.ok(history.body.messages.every((m) => !('email' in m) && !('password_hash' in m)));

    // Invalid limit rejected with 400.
    const badLimit = await request(rig.app).get('/api/matches/demo/chat?limit=999');
    assert.equal(badLimit.status, 400);
  });

  it('enforces 5 messages per 10 seconds per user under concurrent bursts and does not persist or broadcast rejected messages', async () => {
    const rig = buildIntegrationRig();
    const server = http.createServer(rig.app);
    rig.wsHub.attachToServer(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      const wsClient = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

      const burst = await Promise.all(
        Array.from({ length: 8 }, (_, idx) =>
          request(rig.app)
            .post('/api/matches/demo/chat')
            .set('Authorization', `Bearer ${rig.token1}`)
            .send({ text: `Msg ${idx + 1}` })
        )
      );

      assert.equal(burst.filter((r) => r.status === 201).length, 5);
      const limited = burst.filter((r) => r.status === 429);
      assert.equal(limited.length, 3);
      assert.ok(limited.every((r) => Number(r.headers['retry-after']) >= 1));
      assert.equal(rig.storedMessages.length, 5);

      // User 2 is unaffected by User 1's limit.
      const u2Res = await request(rig.app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${rig.token2}`)
        .send({ text: 'User 2 message' });
      assert.equal(u2Res.status, 201);

      await waitFor(() => wsClient.messages.length === 6);
      assert.equal(wsClient.messages.filter((m) => m.type === 'chat').length, 6);

      // Window expiry allows User 1 to send again.
      rig.advanceTime(10_001);
      const afterWindow = await request(rig.app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${rig.token1}`)
        .send({ text: 'Back again' });
      assert.equal(afterWindow.status, 201);

      wsClient.ws.close();
    } finally {
      await rig.wsHub.close();
      if (server.listening) await new Promise((resolve) => server.close(() => resolve()));
    }
  });

  it('broadcasts persisted chat only to target room, isolates broken clients, skips failed inserts, and preserves ball replay state', async () => {
    const replayGate = createDeferred();
    const replayStarted = createDeferred();
    const rig = buildIntegrationRig({
      replayHook: async (id) => {
        if (id !== 'demo') {
          return [];
        }
        replayStarted.resolve();
        await replayGate.promise;
        return [
          {
            ball: { id: 'b1', match_id: 'demo', seq: 1, innings: 1, over_number: 0, ball_number: 1, runs: 4, extras: 0, total_runs: 4, event_type: 'FOUR' },
            score: { total_runs: 4, last_seq: 1 },
          },
        ];
      },
    });
    const server = http.createServer(rig.app);
    rig.wsHub.attachToServer(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      const demo1 = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const demo2 = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const other = await connectWs(`ws://127.0.0.1:${port}/ws?matchId=other&since=0`);
      await replayStarted.promise;

      // Send chat while replay is still in progress: ball seq 1 must still replay cleanly afterward.
      await request(rig.app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${rig.token1}`)
        .send({ text: 'Chat during replay' });

      replayGate.resolve();
      await waitFor(() => demo1.messages.some((m) => m.type === 'ball' && m.seq === 1));
      await waitFor(() => demo2.messages.some((m) => m.type === 'ball' && m.seq === 1));
      await waitFor(() => demo1.messages.some((m) => m.type === 'chat'));
      assert.equal(other.messages.length, 0);

      // Break first socket's send() and verify demo2 still gets next chat event.
      const serverClients = [...rig.wsHub._wss.clients];
      serverClients[0].send = () => {
        throw new Error('simulated broken client');
      };

      await request(rig.app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${rig.token2}`)
        .send({ text: 'Second chat' });

      await waitFor(() => demo2.messages.some((m) => m.type === 'chat' && m.message.text === 'Second chat'));
      assert.equal(other.messages.length, 0);

      demo1.ws.close();
      demo2.ws.close();
      other.ws.close();
    } finally {
      await rig.wsHub.close();
      if (server.listening) await new Promise((resolve) => server.close(() => resolve()));
    }

    // Separate rig verifying DB failure never broadcasts.
    const failRig = buildIntegrationRig({ failInsert: true });
    const failServer = http.createServer(failRig.app);
    failRig.wsHub.attachToServer(failServer);
    await new Promise((resolve) => failServer.listen(0, '127.0.0.1', resolve));
    const failPort = failServer.address().port;

    try {
      const client = await connectWs(`ws://127.0.0.1:${failPort}/ws?matchId=demo&since=0`);
      const res = await request(failRig.app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${failRig.token1}`)
        .send({ text: 'Should fail' });
      assert.equal(res.status, 500);
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(client.messages.filter((m) => m.type === 'chat').length, 0);
      client.ws.close();
    } finally {
      await failRig.wsHub.close();
      if (failServer.listening) await new Promise((resolve) => failServer.close(() => resolve()));
    }
  });
});
