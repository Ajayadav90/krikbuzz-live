import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';
import { createWebSocketHub } from '../../src/ws/wsServer.js';
import { createMatchService } from '../../src/services/matchService.js';
import {
  createPredictionService,
  scorePrediction,
} from '../../src/services/predictionService.js';
import { createOverSettlementHandler } from '../../src/services/overSettlementHandler.js';

function createDeferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createSilentLogger() {
  return { log() {}, error() {} };
}

function createIntegratedMockDb() {
  const matches = new Map([
    ['demo', { id: 'demo', title: 'Demo', status: 'live' }],
    ['other', { id: 'other', title: 'Other', status: 'live' }],
  ]);
  const users = new Map([
    ['u1', { id: 'u1', name: 'Virat', email: 'v@example.com', password_hash: 'secret' }],
    ['u2', { id: 'u2', name: 'Smriti', email: 's@example.com', password_hash: 'secret' }],
  ]);
  const balls = [];
  const predictions = [];
  let nextBallId = 1;
  let nextPredId = 1;

  const db = {
    async query(sql, params = []) {
      const normalized = sql.trim().replace(/\s+/g, ' ');
      if (normalized.includes('AND round_number >= COALESCE(')) {
        return { rows: balls.filter(b => b.match_id === params[0]).sort((a,b) => a.seq-b.seq).map(b => ({ ...b })) };
      }
      if (normalized.includes('FROM matches WHERE id = $1') && !normalized.includes('(SELECT round_number FROM matches')) {
        const m = matches.get(params[0]);
        return { rows: m ? [{ ...m }] : [] };
      }
      if ((normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC') || normalized.includes('FROM balls WHERE match_id = $1 AND round_number ='))) {
        return {
          rows: balls
            .filter((b) => b.match_id === params[0])
            .sort((a, b) => a.seq - b.seq)
            .map((b) => ({ ...b })),
        };
      }
      if (normalized.startsWith('UPDATE predictions SET points = CASE')) {
        const [matchId, innings, overNumber, actualBucket, actualRuns] = params;
        const updated = [];
        for (const p of predictions) {
          if (
            p.match_id === matchId &&
            p.innings === innings &&
            p.over_number === overNumber &&
            p.scored_at === null
          ) {
            p.points = scorePrediction(p.bucket, actualBucket);
            p.actual_runs = actualRuns;
            p.actual_bucket = actualBucket;
            p.scored_at = new Date().toISOString();
            updated.push({ ...p });
          }
        }
        return { rows: updated };
      }
      if (normalized.includes('DENSE_RANK() OVER')) {
        const matchId = params[0];
        const grouped = new Map();
        for (const p of predictions.filter((r) => r.match_id === matchId)) {
          const u = users.get(p.user_id);
          let entry = grouped.get(u.id);
          if (!entry) {
            entry = {
              user_id: u.id,
              name: u.name,
              total_points: 0,
              predictions_count: 0,
              scored_count: 0,
              exact_hits: 0,
            };
            grouped.set(u.id, entry);
          }
          entry.total_points += p.points;
          entry.predictions_count += 1;
          if (p.scored_at !== null) entry.scored_count += 1;
          if (p.points === 10) entry.exact_hits += 1;
        }
        const sorted = [...grouped.values()].sort(
          (a, b) =>
            b.total_points - a.total_points ||
            b.exact_hits - a.exact_hits ||
            a.name.localeCompare(b.name)
        );
        let rank = 0;
        let prev = null;
        return {
          rows: sorted.map((e) => {
            if (prev === null || e.total_points !== prev) {
              rank += 1;
              prev = e.total_points;
            }
            return { ...e, rank };
          }),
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
            const m = matches.get(params[0]);
            return { rows: m ? [{ id: m.id, status: m.status }] : [] };
          }
          if (normalized.includes('SELECT 1 FROM balls WHERE match_id = $1')) {
            const found = balls.some(
              (b) => b.match_id === params[0] && b.innings === params[1] && b.over_number === params[2]
            );
            return { rows: found ? [{ '?column?': 1 }] : [] };
          }
          if (normalized.includes('SELECT innings, over_number FROM balls WHERE match_id = $1')) {
            const latest = balls
              .filter((b) => b.match_id === params[0])
              .sort((a, b) => b.seq - a.seq)[0];
            return { rows: latest ? [{ innings: latest.innings, over_number: latest.over_number }] : [] };
          }
          if ((normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq ASC') || normalized.includes('FROM balls WHERE match_id = $1 AND round_number ='))) {
            return {
              rows: balls
                .filter((b) => b.match_id === params[0])
                .sort((a, b) => a.seq - b.seq)
                .map((b) => ({ ...b })),
            };
          }
          if (normalized.startsWith('UPDATE matches SET status = $2')) {
            const m = matches.get(params[0]);
            if (!m) return { rows: [] };
            m.status = params[1];
            return { rows: [{ ...m }] };
          }
          if (normalized.includes('FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1')) {
            const latest = balls
              .filter((b) => b.match_id === params[0])
              .sort((a, b) => b.seq - a.seq)[0];
            return { rows: latest ? [{ ...latest }] : [] };
          }
          if (normalized.startsWith('INSERT INTO predictions')) {
            const [user_id, match_id, innings, over_number, bucket] = params;
            const row = {
              id: `p-${nextPredId++}`,
              user_id,
              match_id,
              innings,
              over_number,
              bucket,
              points: 0,
              scored_at: null,
              actual_runs: null,
              actual_bucket: null,
              created_at: new Date().toISOString(),
            };
            predictions.push(row);
            return { rows: [{ ...row }] };
          }
          if (normalized.startsWith('INSERT INTO balls')) {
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
              id: `b-${nextBallId++}`,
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
            balls.push(row);
            return { rows: [{ ...row }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };

  return { db, predictions, balls };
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
      throw new Error('Timed out waiting for WebSocket condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('Phase 5.3 over settlement & leaderboard WebSocket integration', () => {
  it('settles predictions on the 6th legal ball (ignoring wides), updates leaderboard, isolates rooms, and never exposes private fields', async () => {
    const mock = createIntegratedMockDb();
    let wsHub;
    let settlementHandler;

    const matchService = createMatchService({
      db: mock.db,
      onBallPersisted: async (event) => {
        wsHub.broadcastBall(event);
        await settlementHandler(event);
      },
      logger: createSilentLogger(),
    });
    const predictionService = createPredictionService({ db: mock.db });
    wsHub = createWebSocketHub({
      matchService,
      logger: createSilentLogger(),
    });
    settlementHandler = createOverSettlementHandler({
      predictionService,
      broadcastEvent: (matchId, msg) => wsHub.broadcastMatchEvent(matchId, msg),
      logger: createSilentLogger(),
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    wsHub.attachToServer(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `ws://127.0.0.1:${server.address().port}`;

    try {
      // Submit predictions for over 0 before any ball is bowled.
      await predictionService.submitPrediction({
        matchId: 'demo',
        userId: 'u1',
        innings: 1,
        over: 0,
        bucket: '6-10', // exact for 8 runs -> 10 pts
      });
      await predictionService.submitPrediction({
        matchId: 'demo',
        userId: 'u2',
        innings: 1,
        over: 0,
        bucket: '0-5', // adjacent for 8 runs -> 3 pts
      });

      const demoClient = await connectWs(`${baseUrl}/ws?matchId=demo&since=0`);
      const otherClient = await connectWs(`${baseUrl}/ws?matchId=other&since=0`);

      // 5 legal balls + 1 wide = 6 deliveries, only 5 legal -> must NOT settle yet!
      await matchService.recordBall('demo', { event_type: 'DOT', runs: 0, extras: 0 });
      await matchService.recordBall('demo', { event_type: 'WIDE', runs: 0, extras: 1 });
      await matchService.recordBall('demo', { event_type: 'RUN', runs: 1, extras: 0 });
      await matchService.recordBall('demo', { event_type: 'FOUR', runs: 4, extras: 0 });
      await matchService.recordBall('demo', { event_type: 'RUN', runs: 2, extras: 0 });
      await matchService.recordBall('demo', { event_type: 'DOT', runs: 0, extras: 0 });

      await waitFor(() => demoClient.messages.length === 6);
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(demoClient.messages.filter((m) => m.type === 'leaderboard').length, 0);

      // 6th legal ball (total runs for over 0 = 0 + 1 + 1 + 4 + 2 + 0 + 0 = 8 -> '6-10').
      await matchService.recordBall('demo', { event_type: 'DOT', runs: 0, extras: 0 });

      await waitFor(
        () => demoClient.messages.filter((m) => m.type === 'leaderboard').length === 1
      );

      const lbEvents = demoClient.messages.filter((m) => m.type === 'leaderboard');
      assert.equal(lbEvents.length, 1);
      assert.equal(lbEvents[0].matchId, 'demo');
      assert.equal(lbEvents[0].innings, 1);
      assert.equal(lbEvents[0].over, 0);
      assert.equal(lbEvents[0].actualRuns, 8);
      assert.equal(lbEvents[0].actualBucket, '6-10');
      assert.equal(lbEvents[0].scoredCount, 2);
      assert.deepEqual(
        lbEvents[0].leaderboard.map((r) => ({ name: r.name, total_points: r.total_points, rank: r.rank })),
        [
          { name: 'Virat', total_points: 10, rank: 1 },
          { name: 'Smriti', total_points: 3, rank: 2 },
        ]
      );
      assert.ok(lbEvents[0].leaderboard.every((r) => !('email' in r) && !('password_hash' in r)));

      // Match isolation: 'other' room must receive ZERO events.
      assert.equal(otherClient.messages.length, 0);

      // Ball messages stay in exact ascending seq 1..7 with untouched envelope.
      const ballMsgs = demoClient.messages.filter((m) => m.type === 'ball');
      assert.deepEqual(ballMsgs.map((m) => m.seq), [1, 2, 3, 4, 5, 6, 7]);
      assert.deepEqual(Object.keys(ballMsgs[0]).sort(), ['ball', 'matchId', 'score', 'seq', 'type']);

      // Next over ball must NOT produce a duplicate leaderboard event.
      await matchService.recordBall('demo', { event_type: 'FOUR', runs: 4, extras: 0 });
      await waitFor(() => demoClient.messages.filter((m) => m.type === 'ball').length === 8);
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(demoClient.messages.filter((m) => m.type === 'leaderboard').length, 1);

      demoClient.ws.close();
      otherClient.ws.close();
    } finally {
      await wsHub.close();
      if (server.listening) {
        await new Promise((resolve) => server.close(() => resolve()));
      }
    }
  });

  it('broadcastMatchEvent does not touch lastSentSeq, ball replay buffers, or break other clients on send failure', async () => {
    const replayGate = createDeferred();
    const replayStarted = createDeferred();
    const matchService = {
      async getMatch(id) {
        return { id, status: 'live' };
      },
      async getReplayBallsAfterSeq() {
        replayStarted.resolve();
        await replayGate.promise;
        return [
          {
            ball: { id: 'b1', match_id: 'demo', seq: 1, innings: 1, over_number: 0, ball_number: 1, runs: 4, extras: 0, total_runs: 4, event_type: 'FOUR' },
            score: { total_runs: 4, last_seq: 1 },
          },
        ];
      },
    };

    const wsHub = createWebSocketHub({
      matchService,
      logger: createSilentLogger(),
    });
    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    wsHub.attachToServer(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `ws://127.0.0.1:${server.address().port}`;

    try {
      const c1 = await connectWs(`${baseUrl}/ws?matchId=demo&since=0`);
      const c2 = await connectWs(`${baseUrl}/ws?matchId=demo&since=0`);
      await replayStarted.promise;

      // Send leaderboard event while clients are still syncing replay.
      // It must NOT enter the ball replay buffer or alter lastSentSeq.
      wsHub.broadcastMatchEvent('demo', {
        type: 'leaderboard',
        matchId: 'demo',
        innings: 1,
        over: 0,
        actualRuns: 8,
        actualBucket: '6-10',
        scoredCount: 1,
        leaderboard: [],
      });

      // Release replay: ball seq 1 must still arrive cleanly!
      replayGate.resolve();
      await waitFor(() => c1.messages.some((m) => m.type === 'ball' && m.seq === 1));
      await waitFor(() => c2.messages.some((m) => m.type === 'ball' && m.seq === 1));

      // Inject a send failure on the first server socket and verify c2 still receives broadcastMatchEvent.
      const serverClients = [...wsHub._wss.clients];
      serverClients[0].send = () => {
        throw new Error('broken socket');
      };

      wsHub.broadcastMatchEvent('demo', {
        type: 'leaderboard',
        matchId: 'demo',
        innings: 1,
        over: 1,
        actualRuns: 12,
        actualBucket: '11+',
        scoredCount: 1,
        leaderboard: [],
      });

      await waitFor(
        () =>
          c2.messages.filter((m) => m.type === 'leaderboard' && m.over === 1).length === 1
      );

      c1.ws.close();
      c2.ws.close();
    } finally {
      await wsHub.close();
      if (server.listening) {
        await new Promise((resolve) => server.close(() => resolve()));
      }
    }
  });
});
