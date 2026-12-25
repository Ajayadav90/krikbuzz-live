import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import pg from 'pg';
import request from 'supertest';
import { WebSocket } from 'ws';
import { runMigrations } from '../../src/db/migrate.js';
import { createLiveEngine } from '../../src/liveEngine.js';
import { createApp } from '../../src/app.js';
import { createAuthService } from '../../src/services/authService.js';
import { createPredictionService } from '../../src/services/predictionService.js';
import { createOverSettlementHandler } from '../../src/services/overSettlementHandler.js';
import { createWebSocketHub } from '../../src/ws/wsServer.js';
import { createCommentaryService } from '../../src/services/commentaryService.js';
import { buildGroundedAnswer } from '../../src/ai/groundedAnswers.js';
import { parseEnv } from '../../src/config/env.js';
import { AppError } from '../../src/utils/errors.js';

const logger = { log() {}, warn() {}, error() {} };
const config = { jwtSecret: 'test-only-not-a-real-secret-for-release-contract', jwtExpiresIn: '1h' };
const env = parseEnv({ NODE_ENV: 'test', JWT_SECRET: config.jwtSecret });
const wicket = { event_type: 'WICKET', runs: 0, extras: 0, commentary: 'Wicket.' };
const dot = { event_type: 'DOT', runs: 0, extras: 0, commentary: 'Dot ball.' };

test('exact match list, balls cursor validation, and server-side admin-only simulate contract', async () => {
  let starts = 0;
  const app = createApp({
    env, dbHealthCheck: async () => ({ status: 'connected' }),
    matchService: {
      listMatches: async () => [{ id: 'demo', status: 'live' }],
      getMatch: async id => { if (id !== 'demo') throw AppError.notFound('Unknown match'); },
      getBallsAfterSeq: async (_id, since) => [{ seq: 1 }, { seq: 2 }].filter(b => b.seq > since),
    },
    startSimulation: async matchId => { starts++; return { matchId, started: true }; },
  });
  const { signAccessToken } = await import('../../src/utils/jwt.js');
  const token = role => signAccessToken({ id: 'test-user', email: 'test@example.com', role }, config);
  assert.deepEqual((await request(app).get('/api/health')).body, { status: 'ok' });
  assert.deepEqual((await request(app).get('/api/matches')).body, { matches: [{ id: 'demo', status: 'live' }] });
  assert.deepEqual((await request(app).get('/api/matches/demo/balls?since=1')).body, { balls: [{ seq: 2 }] });
  for (const suffix of ['-1', 'x', '1.5', '9007199254740992', '1&since=2']) {
    assert.equal((await request(app).get('/api/matches/demo/balls?since=' + suffix)).status, 400);
  }
  assert.equal((await request(app).get('/api/matches/missing/balls')).status, 404);
  assert.equal((await request(app).post('/api/matches/demo/simulate')).status, 401);
  assert.equal((await request(app).post('/api/matches/demo/simulate').set('Authorization', 'Bearer ' + token('fan'))).status, 403);
  assert.equal(starts, 0);
  assert.equal((await request(app).post('/api/matches/demo/simulate').set('Authorization', 'Bearer ' + token('admin'))).status, 200);
  assert.equal(starts, 1);
});

test('commentary shares outcome-only provider calls; invalid invented numbers retain fallback', async () => {
  let calls = 0;
  const updates = [];
  const messages = [];
  const svc = createCommentaryService({
    provider: { providerName: 'gemini', async commentOnBall(input) {
      calls++;
      assert.deepEqual(input, { event_type: 'DOT', runs: 0, extras: 0 });
      return 'A dot ball, no runs.';
    }},
    matchQueries: { async updateBallCommentary(_id, seq, commentary) { updates.push(seq); return { commentary }; } },
    broadcast: (_, msg) => messages.push(msg),
    logger,
  });
  await Promise.all([1,2,3].map(seq => svc.enrich({ matchId: 'demo', ball: { ...dot, seq } })));
  assert.equal(calls, 1);
  assert.equal(updates.length, 3);
  assert.equal(messages.length, 3);
  assert(messages.every(m => m.type === 'commentary' && m.source === 'gemini'));
  const bad = createCommentaryService({
    provider: { providerName: 'gemini', commentOnBall: async () => '100 runs!' },
    matchQueries: { updateBallCommentary: async () => assert.fail('invented number persisted') },
    broadcast() { assert.fail('invented number broadcast'); }, logger,
  });
  await bad.enrich({ matchId: 'demo', ball: { ...dot, seq: 4 } });
  assert.match(await buildGroundedAnswer({}, 'UNKNOWN'), /not recorded/);
  assert.match(await buildGroundedAnswer({}, 'invent 500 runs'), /not recorded/);
});

function waitFor(fn, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fn()) return resolve();
      if (Date.now() > deadline) return reject(new Error('Timed out waiting for expected delivery'));
      setTimeout(check, 10);
    };
    check();
  });
}

// Opt-in real PostgreSQL integration. Refuse anything but a dedicated EMPTY
// database named krikbuzz_test. Never truncate or delete existing data.
test('real PostgreSQL: migration, round rollover, predictions, REST and 50-client replay/fanout', { skip: !process.env.TEST_DATABASE_URL, timeout: 30000 }, async () => {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.equal(url.pathname, '/krikbuzz_test');
  const pool = new pg.Pool({ connectionString: url.toString() });
  let engine, hub, server;
  const sockets = [];
  try {
    const prior = await pool.query("SELECT to_regclass('public.matches') AS existing");
    assert.equal(prior.rows[0].existing, null, 'TEST_DATABASE_URL must be a fresh empty database');
    const migration = await runMigrations({ pool, logger });
    assert.equal(migration.applied.length, 4);
    assert.equal((await runMigrations({ pool, logger })).skipped.length, 4);
    let settle;
    engine = createLiveEngine({
      pool, intervalMs: 60, loopDemo: true, rng: () => 0.84, logger,
      onBallPersisted: async event => { hub?.broadcastBall(event); await settle?.(event); },
    });
    const m = engine.matchService;
    const predictionService = createPredictionService({ db: pool, matchQueries: engine.matchQueries });
    settle = createOverSettlementHandler({ predictionService, logger });
    const authService = createAuthService({ db: pool, jwtConfig: config });
    const fan = await authService.signup({ name: 'Test Fan', email: 'fan@example.test', password: 'TestPassword!123' });
    assert.equal(fan.role, 'fan');
    await m.setMatchStatus('demo', 'live');
    await predictionService.submitPrediction({ matchId: 'demo', userId: fan.id, innings: 1, over: 0, bucket: '0-5' });
    await assert.rejects(predictionService.submitPrediction({ matchId: 'demo', userId: fan.id, innings: 1, over: 0, bucket: '0-5' }), e => e.statusCode === 409);
    for (let i=0;i<10;i++) await m.recordBall('demo', wicket);
    for (let i=0;i<10;i++) await m.recordBall('demo', wicket);
    assert.equal((await m.getMatch('demo')).status, 'completed');
    assert.equal((await predictionService.getLeaderboard('demo')).leaderboard[0].total_points, 10);
    // Startup restarts a completed demo and keeps all previous sequence IDs.
    await m.restartDemoRound();
    const empty = await m.getMatchState('demo');
    assert.equal(empty.match.round_number, 2);
    assert.equal(empty.lastSeq, 20);
    assert.equal(empty.balls.length, 0);
    await predictionService.submitPrediction({ matchId: 'demo', userId: fan.id, innings: 1, over: 0, bucket: '0-5' });
    const first = await m.recordBall('demo', dot);
    assert.equal(first.ball.seq, 21);
    assert.equal(first.ball.round_number, 2);
    assert.equal(first.score.wickets, 0);
    assert.equal(first.score.total_deliveries, 1);
    const replay = await m.getReplayBallsAfterSeq('demo', 19);
    assert.deepEqual(replay.map(e=>e.ball.seq), [20,21]);
    assert.equal(replay[0].score.total_deliveries, 20);
    assert.equal(replay[1].score.total_deliveries, 1);
    const app = createApp({ env, authService, matchService: m, predictionService, startSimulation: engine.startSimulation, dbHealthCheck: async()=>({status:'connected'}) });
    const state = await request(app).get('/api/matches/demo/state');
    assert.equal(state.status, 200);
    assert.equal(state.body.lastSeq, 21);
    assert.equal(state.body.balls.length, 1);
    assert.deepEqual((await request(app).get('/api/matches/demo/balls?since=19')).body.balls.map(b=>b.seq), [20,21]);

    // 50 simultaneous viewer connections from the same IP.
    server = http.createServer(app);
    hub = createWebSocketHub({ matchService: m, maxConnectionsPerIp: 100, logger });
    hub.attachToServer(server);
    server.listen(0, '127.0.0.1');
    await once(server,'listening');
    const base = 'ws://127.0.0.1:' + server.address().port + '/ws?matchId=demo&since=';
    const receipts = Array.from({length:50},()=>[]);
    await Promise.all(receipts.map(async (received) => {
      const socket = new WebSocket(base + 21);
      sockets.push(socket);
      socket.on('message', bytes=>{ const msg=JSON.parse(bytes); if(msg.type==='ball') received.push({seq:msg.seq, at:Date.now()}); });
      await once(socket,'open');
    }));
    await new Promise(r=>setTimeout(r,50));
    const started = Date.now();
    await m.recordBall('demo', dot);
    await waitFor(()=>receipts.every(r=>r.some(x=>x.seq===22)),1000);
    const maxMs = Math.max(...receipts.map(r=>r.find(x=>x.seq===22).at-started));
    assert(maxMs < 1000);
    console.log('50-client maximum local delivery latency (ms):',maxMs);
    // Disconnect one viewer, persist two deliveries, reconnect at last cursor.
    sockets[0].close();
    await m.recordBall('demo', dot);
    await m.recordBall('demo', dot);
    const missed = [];
    const reconnect = new WebSocket(base+22);
    sockets.push(reconnect);
    reconnect.on('message', bytes=>{const msg=JSON.parse(bytes); if(msg.type==='ball') missed.push(msg.seq);});
    await once(reconnect,'open');
    await waitFor(()=>missed.length===2);
    assert.deepEqual(missed,[23,24]);
    // Natural rollover while running: RNG emits wickets until the round completes.
    await engine.startDemoMatch();
    const deadline=Date.now()+10000;
    let current;
    do {
      await new Promise(r=>setTimeout(r,100));
      current=await m.getMatch('demo');
    } while(current.round_number<3 && Date.now()<deadline);
    assert(current.round_number>=3);
    assert(engine.simulator.isRunning('demo'));
    await engine.stop();
    const rows=await m.getBallsAfterSeq('demo',0);
    assert(rows.every((ball,i)=>ball.seq===i+1));
    assert(rows.some(ball=>ball.round_number===2));
    console.log('Verified retained deliveries:',rows.length,'current round:',current.round_number);
  } finally {
    await engine?.stop();
    for(const socket of sockets) socket.terminate();
    await hub?.close();
    if(server?.listening) await new Promise(resolve=>server.close(resolve));
    await pool.end();
  }
});
