import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';
import { createWebSocketHub } from '../../src/ws/wsServer.js';
import { createMatchService } from '../../src/services/matchService.js';
import { createMatchQueries } from '../../src/db/queries/matchQueries.js';
import { computeScore } from '../../src/domain/cricketRules.js';
import { AppError } from '../../src/utils/errors.js';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createSilentLogger() {
  const errors = [];
  return {
    errors,
    error(msg) {
      errors.push(msg);
    },
    log() {},
  };
}

function createInMemoryMatchDb({
  matches = [
    { id: 'demo', title: 'Krikbuzz Demo Match', status: 'live' },
    { id: 'match-2', title: 'Second Match', status: 'live' },
  ],
  balls = [],
  failInsert = null,
} = {}) {
  const matchMap = new Map(matches.map((m) => [m.id, { ...m }]));
  const ballRows = balls.map((b) => ({ ...b }));
  const queriesSeen = [];
  let nextId = 1;

  const db = {
    async query(sql, params = []) {
      const normalized = sql.trim().replace(/\s+/g, ' ');
      queriesSeen.push({ sql: normalized, params });

      if (normalized.includes('FROM matches WHERE id = $1')) {
        const m = matchMap.get(params[0]);
        return { rows: m ? [{ ...m }] : [] };
      }
      if (normalized.includes('FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC')) {
        return {
          rows: ballRows
            .filter((b) => b.match_id === params[0] && b.seq > params[1])
            .sort((a, b) => a.seq - b.seq)
            .map((b) => ({ ...b })),
        };
      }
      if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC')) {
        return {
          rows: ballRows
            .filter((b) => b.match_id === params[0])
            .sort((a, b) => a.seq - b.seq)
            .map((b) => ({ ...b })),
        };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, params = []) {
          const normalized = sql.trim().replace(/\s+/g, ' ');
          if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
            return { rows: [] };
          }
          if (normalized.includes('FROM matches WHERE id = $1 FOR UPDATE')) {
            const m = matchMap.get(params[0]);
            return { rows: m ? [{ id: m.id, status: m.status }] : [] };
          }
          if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC')) {
            return {
              rows: ballRows
                .filter((b) => b.match_id === params[0])
                .sort((a, b) => a.seq - b.seq)
                .map((b) => ({ ...b })),
            };
          }
          if (normalized.startsWith('UPDATE matches SET status = $2')) {
            const m = matchMap.get(params[0]);
            if (!m) return { rows: [] };
            m.status = params[1];
            return { rows: [{ ...m }] };
          }
          if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1')) {
            const latest = ballRows
              .filter((b) => b.match_id === params[0])
              .sort((a, b) => b.seq - a.seq)[0];
            return { rows: latest ? [{ ...latest }] : [] };
          }
          if (normalized.startsWith('INSERT INTO balls')) {
            if (failInsert) throw failInsert;
            const [
              match_id,
              seq,
              innings,
              over_number,
              ball_number,
              runs,
              extras,
              total_runs,
              event_type,
              commentary,
            ] = params;
            const row = {
              id: `ball-${nextId++}`,
              match_id,
              seq,
              innings,
              over_number,
              ball_number,
              runs,
              extras,
              total_runs,
              event_type,
              commentary,
              created_at: new Date().toISOString(),
            };
            ballRows.push(row);
            return { rows: [{ ...row }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };

  return { db, ballRows, queriesSeen };
}

async function startTestServer(hub) {
  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  hub.attachToServer(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `ws://127.0.0.1:${port}`;

  async function closeAll() {
    await hub.close();
    if (server.listening) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
  }

  return { server, baseUrl, closeAll };
}

function connectClient(url, options = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, options);
    const messages = [];

    ws.on('message', (data) => {
      messages.push(JSON.parse(data.toString()));
    });

    const onOpen = () => {
      ws.off('error', onError);
      resolve({ ws, messages });
    };
    const onError = (err) => {
      ws.off('open', onOpen);
      reject(err);
    };

    ws.once('open', onOpen);
    ws.once('error', onError);
  });
}

function expectUpgradeRejection(url, expectedStatus, options = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, options);
    let settled = false;

    ws.once('unexpected-response', (_req, res) => {
      settled = true;
      res.resume();
      ws.terminate();
      try {
        assert.equal(res.statusCode, expectedStatus);
        resolve();
      } catch (err) {
        reject(err);
      }
    });

    ws.once('open', () => {
      if (!settled) {
        ws.terminate();
        reject(new Error(`Expected upgrade rejection ${expectedStatus}, but connection opened`));
      }
    });

    ws.once('error', (err) => {
      if (!settled) {
        reject(err);
      }
    });
  });
}

async function waitForCount(arr, count, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (arr.length < count) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${count} messages (got ${arr.length})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('wsServer integration', () => {
  it('replays all balls ascending when since is omitted, and only seq > since when provided', async () => {
    const mock = createInMemoryMatchDb({
      balls: [
        { id: 'b3', match_id: 'demo', seq: 3, innings: 1, over_number: 0, ball_number: 3, runs: 4, extras: 0, total_runs: 4, event_type: 'FOUR' },
        { id: 'b1', match_id: 'demo', seq: 1, innings: 1, over_number: 0, ball_number: 1, runs: 0, extras: 0, total_runs: 0, event_type: 'DOT' },
        { id: 'b2', match_id: 'demo', seq: 2, innings: 1, over_number: 0, ball_number: 2, runs: 1, extras: 0, total_runs: 1, event_type: 'RUN' },
        { id: 'o1', match_id: 'match-2', seq: 1, innings: 1, over_number: 0, ball_number: 1, runs: 6, extras: 0, total_runs: 6, event_type: 'SIX' },
      ],
    });
    const matchQueries = createMatchQueries({ db: mock.db });
    let hub;
    const matchService = createMatchService({
      db: mock.db,
      matchQueries,
      onBallPersisted: (evt) => hub.broadcastBall(evt),
      logger: createSilentLogger(),
    });
    hub = createWebSocketHub({
      matchService,
      allowedOrigins: ['http://localhost:5173'],
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      const cAll = await connectClient(`${baseUrl}/ws?matchId=demo`);
      await waitForCount(cAll.messages, 3);
      assert.deepEqual(cAll.messages.map((m) => m.seq), [1, 2, 3]);
      assert.equal(cAll.messages[0].type, 'ball');
      assert.equal(cAll.messages[0].matchId, 'demo');
      assert.deepEqual(Object.keys(cAll.messages[0]).sort(), ['ball', 'matchId', 'score', 'seq', 'type']);

      const cSince = await connectClient(`${baseUrl}/ws?matchId=demo&since=1`);
      await waitForCount(cSince.messages, 2);
      assert.deepEqual(cSince.messages.map((m) => m.seq), [2, 3]);

      // Confirm single consistent ordered history query was used per replay connection.
      const replayQueries = mock.queriesSeen.filter((q) =>
        q.sql.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC')
      );
      assert.equal(replayQueries.length, 2);
      assert.deepEqual(replayQueries[0].params, ['demo']);
      assert.deepEqual(replayQueries[1].params, ['demo']);

      cAll.ws.close();
      cSince.ws.close();
    } finally {
      await closeAll();
    }
  });

  it('delivers authoritative cumulative score snapshots for each replayed ball including wides, no-balls, and wickets', async () => {
    const balls = [
      { id: 'b1', match_id: 'demo', seq: 1, innings: 1, over_number: 0, ball_number: 1, runs: 0, extras: 1, total_runs: 1, event_type: 'WIDE' },
      { id: 'b2', match_id: 'demo', seq: 2, innings: 1, over_number: 0, ball_number: 1, runs: 2, extras: 1, total_runs: 3, event_type: 'NO_BALL' },
      { id: 'b3', match_id: 'demo', seq: 3, innings: 1, over_number: 0, ball_number: 1, runs: 0, extras: 0, total_runs: 0, event_type: 'WICKET' },
      { id: 'b4', match_id: 'demo', seq: 4, innings: 1, over_number: 0, ball_number: 2, runs: 4, extras: 0, total_runs: 4, event_type: 'FOUR' },
      { id: 'b5', match_id: 'demo', seq: 5, innings: 1, over_number: 0, ball_number: 3, runs: 6, extras: 0, total_runs: 6, event_type: 'SIX' },
    ];
    const mock = createInMemoryMatchDb({ balls });
    let hub;
    const matchService = createMatchService({
      db: mock.db,
      onBallPersisted: (evt) => hub.broadcastBall(evt),
      logger: createSilentLogger(),
    });
    hub = createWebSocketHub({
      matchService,
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      const client = await connectClient(`${baseUrl}/ws?matchId=demo&since=3`);
      await waitForCount(client.messages, 2);

      assert.deepEqual(client.messages.map((m) => m.seq), [4, 5]);

      for (const msg of client.messages) {
        const expected = computeScore(balls.slice(0, msg.seq));
        const { ordered_balls: _omitted, ...expectedScore } = expected;
        assert.deepEqual(msg.score, expectedScore);
      }

      assert.equal(client.messages[0].score.total_runs, 8);
      assert.equal(client.messages[0].score.wickets, 1);
      assert.equal(client.messages[0].score.extras, 2);
      assert.equal(client.messages[0].score.overs, '0.2');

      assert.equal(client.messages[1].score.total_runs, 14);
      assert.equal(client.messages[1].score.wickets, 1);
      assert.equal(client.messages[1].score.overs, '0.3');

      // Live delivery after replay retains full authoritative score from matchService.
      await matchService.recordBall('demo', { event_type: 'RUN', runs: 1, extras: 0 });
      await waitForCount(client.messages, 3);
      assert.equal(client.messages[2].seq, 6);
      assert.equal(client.messages[2].score.total_runs, 15);
      assert.equal(client.messages[2].score.overs, '0.4');
      assert.equal(client.messages[2].score.ordered_balls.length, 6);

      client.ws.close();
    } finally {
      await closeAll();
    }
  });

  it('handles empty replay cleanly (no balls or since >= latestSeq) and delivers subsequent live balls', async () => {
    const mock = createInMemoryMatchDb({
      balls: [
        { id: 'b1', match_id: 'demo', seq: 1, innings: 1, over_number: 0, ball_number: 1, runs: 4, extras: 0, total_runs: 4, event_type: 'FOUR' },
      ],
    });
    let hub;
    const matchService = createMatchService({
      db: mock.db,
      onBallPersisted: (evt) => hub.broadcastBall(evt),
      logger: createSilentLogger(),
    });
    hub = createWebSocketHub({
      matchService,
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      const client = await connectClient(`${baseUrl}/ws?matchId=demo&since=1`);
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(client.messages.length, 0);

      await matchService.recordBall('demo', { event_type: 'RUN', runs: 2, extras: 0 });
      await waitForCount(client.messages, 1);
      assert.equal(client.messages[0].seq, 2);
      assert.equal(client.messages[0].score.total_runs, 6);
      assert.equal(client.messages[0].score.overs, '0.2');

      client.ws.close();
    } finally {
      await closeAll();
    }
  });

  it('broadcasts live persisted balls to multiple clients and isolates different matches', async () => {
    const mock = createInMemoryMatchDb();
    let hub;
    const matchService = createMatchService({
      db: mock.db,
      onBallPersisted: (evt) => hub.broadcastBall(evt),
      logger: createSilentLogger(),
    });
    hub = createWebSocketHub({
      matchService,
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      const d1 = await connectClient(`${baseUrl}/ws?matchId=demo`);
      const d2 = await connectClient(`${baseUrl}/ws?matchId=demo`);
      const m2 = await connectClient(`${baseUrl}/ws?matchId=match-2`);

      await matchService.recordBall('demo', { event_type: 'SIX', runs: 6, extras: 0 });
      await matchService.recordBall('match-2', { event_type: 'FOUR', runs: 4, extras: 0 });

      await waitForCount(d1.messages, 1);
      await waitForCount(d2.messages, 1);
      await waitForCount(m2.messages, 1);

      // Give a tiny window to confirm zero cross-match leakage.
      await new Promise((resolve) => setTimeout(resolve, 30));

      assert.equal(d1.messages.length, 1);
      assert.equal(d2.messages.length, 1);
      assert.equal(m2.messages.length, 1);

      assert.equal(d1.messages[0].matchId, 'demo');
      assert.equal(d1.messages[0].ball.event_type, 'SIX');
      assert.equal(d1.messages[0].score.total_runs, 6);
      assert.equal(d2.messages[0].seq, 1);
      assert.equal(m2.messages[0].matchId, 'match-2');
      assert.equal(m2.messages[0].ball.event_type, 'FOUR');

      d1.ws.close();
      d2.ws.close();
      m2.ws.close();
    } finally {
      await closeAll();
    }
  });

  it('guarantees zero gaps and zero duplicates during replay/live overlap race', async () => {
    const replayGate = createDeferred();
    const replayStarted = createDeferred();

    const makeBall = (seq) => ({
      id: `b${seq}`,
      match_id: 'demo',
      seq,
      innings: 1,
      over_number: 0,
      ball_number: seq,
      runs: 1,
      extras: 0,
      total_runs: 1,
      event_type: 'RUN',
    });

    const matchService = {
      async getMatch(id) {
        return { id, status: 'live' };
      },
      async getReplayBallsAfterSeq(_id, _since) {
        replayStarted.resolve();
        await replayGate.promise;
        // Replay contains seq 2 and overlaps live seq 3 with authoritative score snapshots.
        return [
          { ball: makeBall(2), score: { total_runs: 2, last_seq: 2 } },
          { ball: makeBall(3), score: { total_runs: 3, last_seq: 3 } },
        ];
      },
    };

    const hub = createWebSocketHub({
      matchService,
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      const client = await connectClient(`${baseUrl}/ws?matchId=demo&since=1`);
      await replayStarted.promise;

      // While replay query is still pending, live commits 3 (overlap) and 4 (new).
      hub.broadcastBall({ matchId: 'demo', ball: makeBall(3), score: { total_runs: 3, last_seq: 3, live: true } });
      hub.broadcastBall({ matchId: 'demo', ball: makeBall(4), score: { total_runs: 4, last_seq: 4, live: true } });

      // Now release replay -> buffer drains synchronously and deduplicates seq 3.
      replayGate.resolve();

      await waitForCount(client.messages, 3);
      // Confirm subsequent live event 5 arrives cleanly after switching to live mode.
      hub.broadcastBall({ matchId: 'demo', ball: makeBall(5), score: { total_runs: 5, last_seq: 5, live: true } });
      await waitForCount(client.messages, 4);

      assert.deepEqual(client.messages.map((m) => m.seq), [2, 3, 4, 5]);
      assert.deepEqual(client.messages.map((m) => m.score.total_runs), [2, 3, 4, 5]);
      assert.equal(client.messages[2].score.live, true);
      assert.equal(client.messages[3].score.live, true);
      client.ws.close();
    } finally {
      await closeAll();
    }
  });

  it('never broadcasts when database persistence fails', async () => {
    const mock = createInMemoryMatchDb({ failInsert: new Error('insert failed') });
    let hub;
    const matchService = createMatchService({
      db: mock.db,
      onBallPersisted: (evt) => hub.broadcastBall(evt),
      logger: createSilentLogger(),
    });
    hub = createWebSocketHub({
      matchService,
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      const client = await connectClient(`${baseUrl}/ws?matchId=demo`);
      await assert.rejects(() =>
        matchService.recordBall('demo', { event_type: 'FOUR', runs: 4, extras: 0 })
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal(client.messages.length, 0);
      client.ws.close();
    } finally {
      await closeAll();
    }
  });

  it('rejects invalid path (404), bad params (400), disallowed origin (403), and unknown match (404)', async () => {
    const matchService = {
      async getMatch(id) {
        if (id === 'demo') return { id: 'demo', status: 'live' };
        throw AppError.notFound('Match not found');
      },
      async getBallsAfterSeq() {
        return [];
      },
    };
    const hub = createWebSocketHub({
      matchService,
      allowedOrigins: ['http://localhost:5173'],
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      await expectUpgradeRejection(`${baseUrl}/badpath?matchId=demo`, 404);
      await expectUpgradeRejection(`${baseUrl}/ws`, 400);
      await expectUpgradeRejection(`${baseUrl}/ws?matchId=demo&since=-2`, 400);
      await expectUpgradeRejection(`${baseUrl}/ws?matchId=demo&since=abc`, 400);
      await expectUpgradeRejection(`${baseUrl}/ws?matchId=unknown`, 404);
      await expectUpgradeRejection(`${baseUrl}/ws?matchId=demo`, 403, {
        headers: { Origin: 'https://evil.example.com' },
      });

      const okOrigin = await connectClient(`${baseUrl}/ws?matchId=demo`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      okOrigin.ws.close();
    } finally {
      await closeAll();
    }
  });

  it('closes slow clients with code 1013 when replay buffer exceeds maxBufferSize', async () => {
    const replayGate = createDeferred();
    const replayStarted = createDeferred();
    const matchService = {
      async getMatch(id) {
        return { id, status: 'live' };
      },
      async getBallsAfterSeq() {
        replayStarted.resolve();
        await replayGate.promise;
        return [];
      },
    };

    const hub = createWebSocketHub({
      matchService,
      maxBufferSize: 2,
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      const client = await connectClient(`${baseUrl}/ws?matchId=demo`);
      await replayStarted.promise;

      const closeCodePromise = new Promise((resolve) => {
        client.ws.once('close', (code) => resolve(code));
      });

      hub.broadcastBall({ matchId: 'demo', ball: { seq: 1 }, score: {} });
      hub.broadcastBall({ matchId: 'demo', ball: { seq: 2 }, score: {} });
      hub.broadcastBall({ matchId: 'demo', ball: { seq: 3 }, score: {} }); // overflows maxBufferSize=2

      const closeCode = await closeCodePromise;
      assert.equal(closeCode, 1013);
      assert.equal(hub.getClientCount('demo'), 0);
      assert.equal(hub.getRoomCount(), 0);
      replayGate.resolve();
    } finally {
      await closeAll();
    }
  });

  it('cleans up rooms on disconnect, terminates dead sockets on heartbeat, and closes cleanly with 1001', async () => {
    const matchService = {
      async getMatch(id) {
        return { id, status: 'live' };
      },
      async getBallsAfterSeq() {
        return [];
      },
    };

    const hub = createWebSocketHub({
      matchService,
      heartbeatIntervalMs: 30,
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      const c1 = await connectClient(`${baseUrl}/ws?matchId=demo`);
      const c2 = await connectClient(`${baseUrl}/ws?matchId=demo`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(hub.getClientCount('demo'), 2);

      // Disconnect c1 normally -> room count stays 1, client count drops to 1.
      const c1Closed = new Promise((resolve) => c1.ws.once('close', resolve));
      c1.ws.close();
      await c1Closed;
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(hub.getClientCount('demo'), 1);

      // Verify remaining client c2 receives shutdown code 1001 on hub.close().
      const c2CloseCodePromise = new Promise((resolve) => c2.ws.once('close', (code) => resolve(code)));
      await closeAll();
      assert.equal(await c2CloseCodePromise, 1001);
      assert.equal(hub.getRoomCount(), 0);
      assert.equal(hub.getClientCount(), 0);
    } finally {
      await closeAll();
    }
  });

  it('terminates unresponsive clients during heartbeat tick', async () => {
    const matchService = {
      async getMatch(id) {
        return { id, status: 'live' };
      },
      async getBallsAfterSeq() {
        return [];
      },
    };

    const hub = createWebSocketHub({
      matchService,
      heartbeatIntervalMs: 25,
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      // Connect a raw WebSocket client whose pong response is suppressed.
      const ws = new WebSocket(`${baseUrl}/ws?matchId=demo`);
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      // Override socket pong emission so the server sees a dead/unresponsive client.
      const serverClients = [...hub._wss.clients];
      assert.equal(serverClients.length, 1);
      serverClients[0].removeAllListeners('pong');

      const closed = new Promise((resolve) => ws.once('close', resolve));
      await closed;
      assert.equal(hub.getClientCount('demo'), 0);
      assert.equal(hub.getRoomCount(), 0);
    } finally {
      await closeAll();
    }
  });
});
