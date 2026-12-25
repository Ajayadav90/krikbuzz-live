import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';
import { createWebSocketHub } from '../../src/ws/wsServer.js';
import { createMatchService } from '../../src/services/matchService.js';
import { createMatchQueries } from '../../src/db/queries/matchQueries.js';
import { computeScore } from '../../src/domain/cricketRules.js';
import { formatScoreForWire } from '../../src/ws/wsProtocol.js';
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

      if (normalized.includes('AND round_number >= COALESCE(')) {
        return { rows: ballRows.filter(b => b.match_id === params[0]).sort((a,b) => a.seq-b.seq).map(b => ({ ...b })) };
      }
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
      if ((normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC') || normalized.includes('FROM balls WHERE match_id = $1 AND round_number ='))) {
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
          if ((normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC') || normalized.includes('FROM balls WHERE match_id = $1 AND round_number ='))) {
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
        q.sql.includes('AND round_number >= COALESCE(')
      );
      assert.equal(replayQueries.length, 2);
      assert.deepEqual(replayQueries[0].params, ['demo', 0]);
      assert.deepEqual(replayQueries[1].params, ['demo', 1]);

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

      for (let i = 0; i < client.messages.length; i += 1) {
        const msg = client.messages[i];
        const isLast = i === client.messages.length - 1;
        const expected = formatScoreForWire(computeScore(balls.slice(0, msg.seq)), {
          includeOverTotals: isLast,
        });
        assert.deepEqual(msg.score, expected);
        assert.equal('ordered_balls' in msg.score, false);
        assert.equal('overs_breakdown' in msg.score.innings[1], false);
        assert.equal('overs_breakdown' in msg.score.innings[2], false);
      }

      assert.equal('over_totals' in client.messages[0].score, false);
      assert.equal(client.messages[0].score.total_runs, 8);
      assert.equal(client.messages[0].score.wickets, 1);
      assert.equal(client.messages[0].score.extras, 2);
      assert.equal(client.messages[0].score.overs, '0.2');

      assert.equal(Array.isArray(client.messages[1].score.over_totals), true);
      assert.equal(client.messages[1].score.total_runs, 14);
      assert.equal(client.messages[1].score.wickets, 1);
      assert.equal(client.messages[1].score.overs, '0.3');

      // Live delivery after replay omits ordered_balls/overs_breakdown and retains authoritative over_totals.
      await matchService.recordBall('demo', { event_type: 'RUN', runs: 1, extras: 0 });
      await waitForCount(client.messages, 3);
      assert.equal(client.messages[2].seq, 6);
      assert.equal(client.messages[2].score.total_runs, 15);
      assert.equal(client.messages[2].score.overs, '0.4');
      assert.equal('ordered_balls' in client.messages[2].score, false);
      assert.equal('overs_breakdown' in client.messages[2].score.innings[1], false);
      assert.equal(client.messages[2].score.over_totals.length, 1);
      assert.equal(client.messages[2].score.over_totals[0].total_runs, 15);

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

  it('replays 800+ balls compactly (< 1 MB total), in strict order, with zero 1013 closes and complete final over_totals', async () => {
    const balls = [];
    let seq = 1;
    let over = 0;
    let ballNo = 1;
    for (let i = 0; i < 820; i += 1) {
      const eventType = i % 11 === 0 ? 'FOUR' : i % 7 === 0 ? 'DOT' : 'RUN';
      const runs = eventType === 'FOUR' ? 4 : eventType === 'DOT' ? 0 : 1;
      balls.push({
        id: `b${seq}`,
        match_id: 'demo',
        seq,
        innings: 1,
        over_number: over,
        ball_number: ballNo,
        runs,
        extras: 0,
        total_runs: runs,
        event_type: eventType,
        commentary: `${runs} runs`,
      });
      seq += 1;
      if (ballNo === 6) {
        over += 1;
        ballNo = 1;
      } else {
        ballNo += 1;
      }
    }

    const mock = createInMemoryMatchDb({ balls });
    const matchService = createMatchService({
      db: mock.db,
      logger: createSilentLogger(),
    });
    const hub = createWebSocketHub({
      matchService,
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      const rawSizes = [];
      const messages = [];
      let closeCode = null;

      await new Promise((resolve, reject) => {
        const ws = new WebSocket(`${baseUrl}/ws?matchId=demo`);
        ws.on('close', (code) => {
          closeCode = code;
        });
        ws.on('message', (data) => {
          const buf = Buffer.from(data);
          rawSizes.push(buf.length);
          messages.push(JSON.parse(buf.toString('utf8')));
          if (messages.length === balls.length) {
            ws.close(1000);
            resolve();
          }
        });
        ws.on('error', reject);
      });

      assert.equal(closeCode, null);
      assert.equal(messages.length, balls.length);
      assert.deepEqual(messages.map((m) => m.seq), balls.map((b) => b.seq));

      const totalBytes = rawSizes.reduce((sum, n) => sum + n, 0);
      assert.ok(totalBytes < 1024 * 1024, `Expected total replay < 1 MB, got ${totalBytes} bytes`);

      for (let i = 0; i < messages.length - 1; i += 1) {
        assert.ok(rawSizes[i] < 1200, `Intermediate frame ${i + 1} too large: ${rawSizes[i]} bytes`);
        assert.equal('over_totals' in messages[i].score, false);
        assert.equal('ordered_balls' in messages[i].score, false);
        assert.equal('overs_breakdown' in messages[i].score.innings[1], false);
      }

      const last = messages[messages.length - 1];
      const expectedLast = formatScoreForWire(computeScore(balls), { includeOverTotals: true });
      assert.deepEqual(last.score, expectedLast);
      assert.equal(last.score.over_totals.length, Math.ceil(balls.length / 6));

      // Reconnect with since=500 -> delivers only 501..820, compact intermediates + full final.
      const reconnectMessages = [];
      await new Promise((resolve, reject) => {
        const ws = new WebSocket(`${baseUrl}/ws?matchId=demo&since=500`);
        ws.on('message', (data) => {
          reconnectMessages.push(JSON.parse(data.toString()));
          if (reconnectMessages.length === balls.length - 500) {
            ws.close(1000);
            resolve();
          }
        });
        ws.on('error', reject);
      });
      assert.deepEqual(
        reconnectMessages.map((m) => m.seq),
        balls.slice(500).map((b) => b.seq)
      );
      assert.equal('over_totals' in reconnectMessages[0].score, false);
      assert.deepEqual(reconnectMessages[reconnectMessages.length - 1].score, expectedLast);
    } finally {
      await closeAll();
    }
  });

  it('preserves innings transition scalars and final over_totals across 10 wickets into innings 2', async () => {
    const balls = [];
    for (let i = 0; i < 10; i += 1) {
      balls.push({
        id: `i1-${i + 1}`,
        match_id: 'demo',
        seq: i + 1,
        innings: 1,
        over_number: Math.floor(i / 6),
        ball_number: (i % 6) + 1,
        runs: i === 0 ? 4 : 0,
        extras: 0,
        total_runs: i === 0 ? 4 : 0,
        event_type: 'WICKET',
      });
    }
    balls.push({
      id: 'i2-1',
      match_id: 'demo',
      seq: 11,
      innings: 2,
      over_number: 0,
      ball_number: 1,
      runs: 2,
      extras: 0,
      total_runs: 2,
      event_type: 'RUN',
    });
    balls.push({
      id: 'i2-2',
      match_id: 'demo',
      seq: 12,
      innings: 2,
      over_number: 0,
      ball_number: 2,
      runs: 4,
      extras: 0,
      total_runs: 4,
      event_type: 'FOUR',
    });

    const mock = createInMemoryMatchDb({ balls });
    const matchService = createMatchService({ db: mock.db, logger: createSilentLogger() });
    const hub = createWebSocketHub({ matchService, logger: createSilentLogger() });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      const client = await connectClient(`${baseUrl}/ws?matchId=demo`);
      await waitForCount(client.messages, 12);

      // 10th wicket (innings break): compact frame still has exact innings[1] scalars.
      const breakMsg = client.messages[9];
      assert.equal(breakMsg.seq, 10);
      assert.equal(breakMsg.score.current_innings, 1);
      assert.equal(breakMsg.score.innings[1].wickets, 10);
      assert.equal(breakMsg.score.innings[1].total_runs, 4);
      assert.equal(breakMsg.score.innings[2].total_deliveries, 0);
      assert.equal('over_totals' in breakMsg.score, false);

      // First innings 2 ball transitions cleanly.
      const i2Start = client.messages[10];
      assert.equal(i2Start.score.current_innings, 2);
      assert.equal(i2Start.score.innings[2].total_runs, 2);
      assert.equal('over_totals' in i2Start.score, false);

      // Final frame carries full over_totals across both innings.
      const finalMsg = client.messages[11];
      assert.deepEqual(finalMsg.score, formatScoreForWire(computeScore(balls), { includeOverTotals: true }));
      assert.equal(finalMsg.score.over_totals.length, 3);
      assert.equal(finalMsg.score.over_totals[2].innings, 2);
      client.ws.close();
    } finally {
      await closeAll();
    }
  });

  it('pauses slow replay on soft threshold, buffers live events during drain, resumes cleanly without 1013, and does not block fast clients', async () => {
    const makeBall = (seq) => ({
      id: `b${seq}`,
      match_id: 'demo',
      seq,
      innings: 1,
      over_number: Math.floor((seq - 1) / 6),
      ball_number: ((seq - 1) % 6) + 1,
      runs: 1,
      extras: 0,
      total_runs: 1,
      event_type: 'RUN',
    });
    const makeScore = (seq) => ({
      total_runs: seq,
      wickets: 0,
      overs: `0.${seq}`,
      over_totals: [{ innings: 1, over_number: 0, total_runs: seq }],
      ordered_balls: [{ seq }],
      innings: {
        1: { total_runs: seq, wickets: 0, overs: `0.${seq}`, overs_breakdown: [{ over_number: 0 }] },
      },
    });

    // Deterministic gated slow-client drain test:
    const replayGate = createDeferred();
    const replayStarted = createDeferred();
    const gatedHub = createWebSocketHub({
      matchService: {
        async getMatch(id) {
          return { id, status: 'live' };
        },
        async getReplayBallsAfterSeq(_id, since) {
          if (since === 2) return []; // fast client skips replay and waits for live seq 3+
          replayStarted.resolve();
          await replayGate.promise;
          return [1, 2, 3].map((seq) => ({ ball: makeBall(seq), score: makeScore(seq) }));
        },
      },
      maxBufferedBytes: 1000, // softBufferedBytes = 500
      drainTimeoutMs: 5000,
      logger: createSilentLogger(),
    });

    const srv = await startTestServer(gatedHub);
    try {
      const slowClient = await connectClient(`${srv.baseUrl}/ws?matchId=demo`);
      const fastClient = await connectClient(`${srv.baseUrl}/ws?matchId=demo&since=2`);
      await replayStarted.promise;

      let slowCloseCode = null;
      slowClient.ws.once('close', (code) => {
        slowCloseCode = code;
      });

      const serverClients = [...gatedHub._wss.clients];
      const slowServerWs = serverClients[0];
      let simulatedBuffered = 700; // >= soft (500), <= hard (1000)
      Object.defineProperty(slowServerWs, 'bufferedAmount', {
        get: () => simulatedBuffered,
        configurable: true,
      });

      const rawSocket = slowServerWs._socket;
      const drainCountBefore = rawSocket.listenerCount('drain');

      // Release replay: slow client sends NO frames yet because bufferedAmount >= soft.
      replayGate.resolve();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(slowClient.messages.length, 0);
      assert.equal(slowCloseCode, null);

      // While slow client is paused waiting for drain, live ball #3 (overlap) and #4 arrive.
      // Fast client MUST receive live broadcasts immediately without being blocked!
      gatedHub.broadcastBall({ matchId: 'demo', ball: makeBall(3), score: makeScore(3) });
      gatedHub.broadcastBall({ matchId: 'demo', ball: makeBall(4), score: makeScore(4) });
      await waitForCount(fastClient.messages, 2);
      assert.deepEqual(fastClient.messages.map((m) => m.seq), [3, 4]);
      assert.equal(slowClient.messages.length, 0);

      // Now simulate TCP socket draining -> slow client resumes, deduplicates #3, delivers #1..#4!
      simulatedBuffered = 0;
      rawSocket.emit('drain');
      await waitForCount(slowClient.messages, 4);

      assert.equal(slowCloseCode, null);
      assert.deepEqual(slowClient.messages.map((m) => m.seq), [1, 2, 3, 4]);
      // Intermediate frames (including #3 because #4 was buffered!) omit over_totals; only #4 carries it.
      assert.equal('over_totals' in slowClient.messages[0].score, false);
      assert.equal('over_totals' in slowClient.messages[1].score, false);
      assert.equal('over_totals' in slowClient.messages[2].score, false);
      assert.equal(Array.isArray(slowClient.messages[3].score.over_totals), true);
      assert.equal(slowClient.messages[3].score.total_runs, 4);

      // Verify drain listener was cleaned up with zero leaks.
      assert.equal(rawSocket.listenerCount('drain'), drainCountBefore);

      // Subsequent live event #5 arrives normally after syncing flipped to false.
      gatedHub.broadcastBall({ matchId: 'demo', ball: makeBall(5), score: makeScore(5) });
      await waitForCount(slowClient.messages, 5);
      assert.equal(slowClient.messages[4].seq, 5);

      slowClient.ws.close();
      fastClient.ws.close();
    } finally {
      await srv.closeAll();
    }
  });

  it('closes stalled clients with 1013 on drain timeout and cleans up listeners on mid-drain disconnect', async () => {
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

    const hub = createWebSocketHub({
      matchService: {
        async getMatch(id) {
          return { id, status: 'live' };
        },
        async getReplayBallsAfterSeq() {
          replayStarted.resolve();
          await replayGate.promise;
          return [{ ball: makeBall(1), score: { total_runs: 1, wickets: 0, overs: '0.1' } }];
        },
      },
      maxBufferedBytes: 1000,
      drainTimeoutMs: 60,
      logger: createSilentLogger(),
    });

    const { baseUrl, closeAll } = await startTestServer(hub);
    try {
      // Case 1: Stalled client times out -> 1013 and counters return to 0.
      const stalled = await connectClient(`${baseUrl}/ws?matchId=demo`);
      await replayStarted.promise;
      const stalledWs = [...hub._wss.clients][0];
      Object.defineProperty(stalledWs, 'bufferedAmount', { get: () => 700, configurable: true });
      const stalledRaw = stalledWs._socket;
      const initialDrainListeners = stalledRaw.listenerCount('drain');
      const stalledClose = new Promise((resolve) => stalled.ws.once('close', (code) => resolve(code)));

      replayGate.resolve();
      assert.equal(await stalledClose, 1013);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(hub.getClientCount('demo'), 0);
      assert.equal(hub.getTotalConnections(), 0);
      assert.equal(stalledRaw.listenerCount('drain'), initialDrainListeners);

      // Case 2: Client disconnects mid-drain -> instant cleanup, zero listener leak, counters 0.
      const dcGate = createDeferred();
      const dcStarted = createDeferred();
      const hub2 = createWebSocketHub({
        matchService: {
          async getMatch(id) {
            return { id, status: 'live' };
          },
          async getReplayBallsAfterSeq() {
            dcStarted.resolve();
            await dcGate.promise;
            return [{ ball: makeBall(1), score: { total_runs: 1, wickets: 0, overs: '0.1' } }];
          },
        },
        maxBufferedBytes: 1000,
        drainTimeoutMs: 5000,
        logger: createSilentLogger(),
      });
      const srv2 = await startTestServer(hub2);
      try {
        const dc = await connectClient(`${srv2.baseUrl}/ws?matchId=demo`);
        await dcStarted.promise;
        const dcWs = [...hub2._wss.clients][0];
        const dcRaw = dcWs._socket;
        const dcDrainBefore = dcRaw.listenerCount('drain');
        Object.defineProperty(dcWs, 'bufferedAmount', { get: () => 700, configurable: true });

        // Release replay so the client actually enters waitForSocketDrain().
        dcGate.resolve();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(dcRaw.listenerCount('drain'), dcDrainBefore + 1);

        // Disconnect client while genuinely waiting on drain.
        const dcClosed = new Promise((resolve) => dc.ws.once('close', resolve));
        dc.ws.close();
        await dcClosed;
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(hub2.getClientCount('demo'), 0);
        assert.equal(hub2.getTotalConnections(), 0);
        assert.equal(dcRaw.listenerCount('drain'), dcDrainBefore);
      } finally {
        await srv2.closeAll();
      }
    } finally {
      await closeAll();
    }
  });
});
