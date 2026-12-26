import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

// Opt-in real PostgreSQL integration. Only a local dedicated test database
// is allowed. Each test owns a random schema, leaving previous runs untouched.
async function createIsolatedTestPool() {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.equal(url.pathname, '/krikbuzz_test');
  assert(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Use only local PostgreSQL');
  const root = new pg.Pool({ connectionString: url.toString() });
  const schema = 'krikbuzz_test_' + randomUUID().replaceAll('-', '');
  try {
    await root.query(`CREATE SCHEMA "${schema}"`);
  } catch (err) {
    await root.end();
    throw err;
  }
  url.searchParams.set('options', `-c search_path=${schema}`);
  const pool = new pg.Pool({ connectionString: url.toString() });
  return { pool, cleanup: async () => {
    try {
      await pool.end();
      // Drop only the brand-new schema owned by this test, never public or previous data.
      await root.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await root.end();
    }
  } };
}

test('real PostgreSQL: migration, round rollover, predictions, REST and 50-client replay/fanout', { skip: !process.env.TEST_DATABASE_URL, timeout: 30000 }, async () => {
  const { pool, cleanup } = await createIsolatedTestPool();
  let engine, hub, server;
  const sockets = [];
  try {
    const migration = await runMigrations({ pool, logger });
    assert.equal(migration.applied.length, 8);
    assert.equal((await runMigrations({ pool, logger })).skipped.length, 8);
    let settle;
    engine = createLiveEngine({
      pool, intervalMs: 60, loopDemo: true, rng: () => 0.84, logger,
      onBallPersisted: async event => { hub?.broadcastBall(event); await settle?.(event); },
    });
    const m = engine.matchService;
    const predictionService = createPredictionService({ db: pool, matchQueries: engine.matchQueries });
    settle = createOverSettlementHandler({ predictionService, logger });
    const authService = createAuthService({ db: pool, jwtConfig: config });
    const fan = await authService.signup({ name: 'Test Fan', email: 'fan@example.test', password: 'Maple-river-dusk-orbit' });
    assert.equal(fan.role, 'fan');
    await m.setMatchStatus('demo', 'live');
    await predictionService.submitPrediction({ matchId: 'demo', userId: fan.id, innings: 1, over: 0, bucket: '0-5' });
    const eventPick = { matchId: 'demo', userId: fan.id, innings: 1, over: 0, roundNumber: 1, event: 'WICKET' };
    await predictionService.submitEventPrediction(eventPick);
    await assert.rejects(predictionService.submitEventPrediction(eventPick), e => e.statusCode === 409);
    await assert.rejects(predictionService.submitPrediction({ matchId: 'demo', userId: fan.id, innings: 1, over: 0, bucket: '0-5' }), e => e.statusCode === 409);
    for (let i=0;i<10;i++) await m.recordBall('demo', wicket);
    for (let i=0;i<10;i++) await m.recordBall('demo', wicket);
    assert.equal((await m.getMatch('demo')).status, 'completed');
    assert.equal((await predictionService.getLeaderboard('demo')).leaderboard[0].total_points, 10);
    const eventRows = (await predictionService.getUserEventPredictions(eventPick)).predictions;
    assert.equal(eventRows[0].points, 5);
    assert.ok(eventRows[0].scored_at);
    assert.equal((await predictionService.settleCompletedEventOver({ matchId: 'demo', innings: 1, overNumber: 0, roundNumber: 1 })).length, 0);
    // Startup restarts a completed demo and keeps all previous sequence IDs.
    await m.restartDemoRound();
    const empty = await m.getMatchState('demo', { includePreviousResult: true });
    assert.equal(empty.match.round_number, 2);
    assert.equal(empty.lastSeq, 20);
    assert.equal(empty.match.max_overs, 20);
    assert.equal(empty.match.fixture_index, 1);
    assert.equal(empty.score.fixture[0].name, 'Chennai Kingsmen');
    assert.equal(empty.previousResult.roundNumber, 1);
    assert.equal(empty.previousResult.text, 'Match tied.');
    assert.equal(empty.previousResult.teams[0].name, 'Hyderabad Hawks');
    assert.equal(empty.balls.length, 0);
    await predictionService.submitPrediction({ matchId: 'demo', userId: fan.id, innings: 1, over: 0, bucket: '0-5' });
    await assert.rejects(predictionService.submitEventPrediction(eventPick), e => e.statusCode === 409);
    assert.deepEqual((await predictionService.getUserEventPredictions(eventPick)).predictions, []);
    const first = await m.recordBall('demo', dot);
    await assert.rejects(predictionService.submitEventPrediction({ ...eventPick, roundNumber: 2 }), e => e.statusCode === 409);
    assert.equal(first.ball.seq, 21);
    assert.equal(first.ball.round_number, 2);
    assert.equal(first.ball.max_overs, 20);
    assert.equal(first.ball.fixture_index, 1);
    assert.equal(first.score.max_overs, 20);
    assert.equal(first.score.wickets, 0);
    assert.equal(first.score.total_deliveries, 1);
    const replay = await m.getReplayBallsAfterSeq('demo', 19);
    assert.deepEqual(replay.map(e=>e.ball.seq), [20,21]);
    assert.equal(replay[0].score.total_deliveries, 20);
    assert.equal(replay[0].score.result.roundNumber, 1);
    assert.equal(replay[0].score.fixture[0].name, 'Hyderabad Hawks');
    assert.equal(replay[1].score.fixture[0].name, 'Chennai Kingsmen');
    assert.equal(replay[1].score.total_deliveries, 1);
    const app = createApp({ env, authService, matchService: m, predictionService, startSimulation: engine.startSimulation, dbHealthCheck: async()=>({status:'connected'}) });
    const state = await request(app).get('/api/matches/demo/state');
    assert.equal(state.status, 200);
    assert.equal(state.body.lastSeq, 21);
    assert.equal(state.body.previousResult.roundNumber, 1);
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
    await cleanup();
  }
});

test('real PostgreSQL: upgrade an ongoing legacy round, preserve replay, then enforce the T20 cap and final-over settlement', { skip: !process.env.TEST_DATABASE_URL, timeout: 30000 }, async () => {
  const { pool, cleanup } = await createIsolatedTestPool();
  let legacyDir, engine;
  try {
    legacyDir = await mkdtemp(join(tmpdir(), 'krikbuzz-legacy-'));
    const migrations = fileURLToPath(new URL('../../src/db/migrations/', import.meta.url));
    for (const file of await readdir(migrations)) {
      if (/^00[1-4]_.*\.sql$/.test(file)) await copyFile(join(migrations, file), join(legacyDir, file));
    }
    assert.equal((await runMigrations({ pool, migrationsDir: legacyDir, logger })).applied.length, 4);
    // Simulate an already-started legacy round (including more than 20 overs).
    await pool.query("UPDATE matches SET status = 'live' WHERE id = 'demo'");
    await pool.query(`INSERT INTO balls (match_id, seq, innings, over_number, ball_number, runs, extras, total_runs, event_type, commentary)
      SELECT 'demo', n, 1, (n-1)/6, (n-1)%6+1, 0, 0, 0, 'DOT', 'Dot ball.'
      FROM generate_series(1, 125) n`);
    assert.deepEqual((await runMigrations({ pool, logger })).applied, ['005_demo_t20_format.sql', '006_demo_league_fixtures.sql', '007_event_predictions.sql', '008_email_verification.sql']);
    let predictionService, settle;
    engine = createLiveEngine({ pool, logger, onBallPersisted: event => settle?.(event) });
    const m = engine.matchService;
    predictionService = createPredictionService({ db: pool, matchQueries: engine.matchQueries });
    settle = createOverSettlementHandler({ predictionService, logger });
    assert.equal((await m.getMatch('demo')).max_overs, null);
    const legacy = await m.recordBall('demo', dot);
    assert.equal(legacy.ball.seq, 126);
    assert.equal(legacy.ball.over_number, 20);
    assert.equal(legacy.score.max_overs, undefined);
    for (let i=0;i<10;i++) await m.recordBall('demo', wicket);
    await m.recordBall('demo', { event_type: 'RUN', runs: 1, extras: 0, commentary: 'Single.' });
    assert.equal((await m.getMatch('demo')).status, 'completed');
    await m.restartDemoRound();
    const fan = await createAuthService({ db: pool, jwtConfig: config })
      .signup({ name: 'T20 Fan', email: 't20@example.test', password: 'Maple-river-dusk-orbit' });
    const submit = (innings, over) => predictionService.submitPrediction({ matchId:'demo', userId:fan.id, innings, over, bucket:'0-5' });
    // 19 overs, then predict the final over.
    for (let i=0;i<114;i++) await m.recordBall('demo', dot);
    await submit(1, 19);
    const challenge = { matchId: 'demo', userId: fan.id, innings: 1, over: 19, roundNumber: 2, event: 'WIDE' };
    await predictionService.submitEventPrediction(challenge);
    const wide = { event_type: 'WIDE', runs: 0, extras: 1, commentary: 'Wide.' };
    await m.recordBall('demo', wide);
    await assert.rejects(submit(1, 19), e => e.statusCode === 409);
    await assert.rejects(submit(1, 20), e => e.statusCode === 409);
    for (let i=0;i<6;i++) await m.recordBall('demo', dot);
    const first = await m.getMatchState('demo');
    assert.equal(first.score.innings[1].legal_balls, 120);
    assert.equal(first.score.innings[1].total_deliveries, 121);
    assert.equal(first.match.status, 'live');
    let events = (await predictionService.getUserEventPredictions(challenge)).predictions;
    assert.equal(events[0].points, 5);
    assert.ok(events[0].scored_at);
    await submit(2, 0);
    await predictionService.submitEventPrediction({ ...challenge, innings: 2, over: 0, event: 'NO_BALL' });
    const firstChase = await m.recordBall('demo', dot);
    assert.equal(firstChase.ball.innings, 2);
    assert.equal(firstChase.ball.over_number, 0);
    for (let i=0;i<119;i++) await m.recordBall('demo', dot);
    const result = await m.getMatchState('demo');
    assert.equal(result.match.status, 'completed');
    assert.equal(result.score.innings[2].legal_balls, 120);
    assert.equal((await predictionService.getLeaderboard('demo')).leaderboard[0].total_points, 20);
    events = (await predictionService.getUserEventPredictions(challenge)).predictions;
    assert.deepEqual(events.map(e => e.points), [5, 0]);
    assert.ok(events.every(e => e.scored_at));
    await assert.rejects(m.recordBall('demo', dot), e => e.statusCode === 409);
    const replay = await m.getReplayBallsAfterSeq('demo', 136);
    assert.equal(replay[0].ball.seq, 137);
    assert.equal(replay[0].score.max_overs, undefined);
    assert.equal(replay[1].ball.seq, 138);
    assert.equal(replay[1].score.max_overs, 20);
    assert.equal(replay.at(-1).score.innings[2].legal_balls, 120);
    await m.restartDemoRound();
    const next = await m.recordBall('demo', dot);
    assert.equal(next.ball.seq, result.lastSeq + 1);
    assert.equal(next.ball.round_number, 3);
    assert.equal(next.ball.fixture_index, 2);
    assert.equal(next.score.fixture[0].name, 'Bengaluru Titans');
    const afterRollover = await m.getMatchState('demo', { includePreviousResult: true });
    assert.equal(afterRollover.previousResult.text, 'Chennai Kingsmen won by 1 run.');
    assert.equal(next.score.max_overs, 20);
  } finally {
    await engine?.stop();
    if (legacyDir) await rm(legacyDir, { recursive: true, force: true });
    await cleanup();
  }
});

test('real PostgreSQL: exact event predictions count extras once, wrong events earn zero, and runs leaderboard stays separate', { skip: !process.env.TEST_DATABASE_URL, timeout: 30000 }, async () => {
  const { pool, cleanup } = await createIsolatedTestPool();
  let engine;
  try {
    await runMigrations({ pool, logger });
    let settle;
    engine = createLiveEngine({ pool, logger, onBallPersisted: event => settle?.(event) });
    const m = engine.matchService;
    const predictionService = createPredictionService({ db: pool, matchQueries: engine.matchQueries });
    settle = createOverSettlementHandler({ predictionService, logger });
    await m.setMatchStatus('demo', 'live');
    const choices = ['WICKET', 'WIDE', 'NO_BALL', 'FOUR', 'SIX'];
    const users = [];
    for (const event of choices) {
      const { rows: [user] } = await pool.query(
        "INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,'test-only','fan') RETURNING id",
        [event, event.toLowerCase() + '@example.test']
      );
      users.push(user);
      await predictionService.submitEventPrediction({
        matchId: 'demo', userId: user.id, innings: 1, over: 0, roundNumber: 1, event,
      });
    }
    // Extras do not use up legal deliveries, and multiple wide events earn only one award.
    await m.recordBall('demo', { event_type: 'WIDE', runs: 0, extras: 1 });
    await m.recordBall('demo', { event_type: 'WIDE', runs: 0, extras: 1 });
    await m.recordBall('demo', { event_type: 'NO_BALL', runs: 0, extras: 1 });
    await m.recordBall('demo', wicket);
    await m.recordBall('demo', { event_type: 'FOUR', runs: 4, extras: 0 });
    for (let i = 0; i < 3; i++) await m.recordBall('demo', dot);
    const pending = await predictionService.getUserEventPredictions({ matchId: 'demo', userId: users[0].id });
    assert.equal(pending.predictions[0].scored_at, null);
    await m.recordBall('demo', dot);
    const points = [];
    for (const user of users) {
      const { predictions: [prediction] } = await predictionService.getUserEventPredictions({ matchId: 'demo', userId: user.id });
      assert.ok(prediction.scored_at);
      points.push(prediction.points);
    }
    assert.deepEqual(points, [5, 5, 5, 5, 0]);
    assert.deepEqual((await predictionService.getLeaderboard('demo')).leaderboard, []);
    await predictionService.submitEventPrediction({
      matchId: 'demo', userId: users[4].id, innings: 1, over: 1, roundNumber: 1, event: 'SIX',
    });
    await m.recordBall('demo', { event_type: 'SIX', runs: 6, extras: 0 });
    for (let i = 0; i < 5; i++) await m.recordBall('demo', dot);
    const { predictions } = await predictionService.getUserEventPredictions({ matchId: 'demo', userId: users[4].id });
    assert.deepEqual(predictions.map(p => p.points), [0, 5]);
  } finally {
    await engine?.stop();
    await cleanup();
  }
});

test('real PostgreSQL: unified entries roll back together and rank by combined points without changing contest totals', { skip: !process.env.TEST_DATABASE_URL, timeout: 30000 }, async () => {
  const { pool, cleanup } = await createIsolatedTestPool();
  let engine;
  try {
    await runMigrations({ pool, logger });
    let settle;
    engine = createLiveEngine({ pool, logger, onBallPersisted: event => settle?.(event) });
    const matchService = engine.matchService;
    const service = createPredictionService({ db:pool, matchQueries:engine.matchQueries });
    settle = createOverSettlementHandler({ predictionService:service, logger });
    await matchService.setMatchStatus('demo','live');
    const ids = {};
    for (const name of ['Exact','Near','RunsOnly','Legacy']) {
      const { rows:[u] } = await pool.query("INSERT INTO users (name,email,password_hash,role) VALUES ($1,$2,'test-only','fan') RETURNING id", [name,name+'@example.test']);
      ids[name] = u.id;
    }
    const base = { matchId:'demo', innings:1, over:0, roundNumber:1 };
    const combined = (name,bucket,event) => service.submitCombinedPrediction({ ...base,userId:ids[name],bucket,event });
    await combined('Exact','6-10','SIX');
    await combined('Near','0-5','NO_BALL');
    await combined('RunsOnly','6-10',null);
    await service.submitEventPrediction({ ...base, userId:ids.Legacy, event:'WIDE' });
    // The legacy event entry already exists; the second INSERT fails.
    await assert.rejects(combined('Legacy','6-10','SIX'),e=>e.statusCode===409);
    const legacyHistory = await service.getUserCombinedPredictions({ matchId:'demo',userId:ids.Legacy });
    assert.equal(legacyHistory.roundNumber,1);
    assert.equal(legacyHistory.predictions.length,0);
    assert.equal(legacyHistory.eventPredictions.length,1);
    await matchService.recordBall('demo',{ event_type:'SIX',runs:6,extras:0 });
    await assert.rejects(combined('Legacy','6-10',null),e=>e.statusCode===409);
    for (let i=0;i<5;i++) await matchService.recordBall('demo',dot);
    const board = (await service.getCombinedLeaderboard('demo')).leaderboard;
    assert.deepEqual(board.map(r=>[r.name,r.run_points,r.event_points,r.total_points,r.rank]),[
      ['Exact',10,5,15,1],['RunsOnly',10,0,10,2],['Near',3,0,3,3],['Legacy',0,0,0,4],
    ]);
    const official = (await service.getLeaderboard('demo')).leaderboard;
    assert.deepEqual(official.map(r=>[r.name,r.total_points,r.rank]),[
      ['Exact',10,1],['RunsOnly',10,1],['Near',3,2],
    ]);
    const history = await service.getUserCombinedPredictions({ matchId:'demo',userId:ids.Exact });
    assert.equal(history.predictions[0].points,10);
    assert.equal(history.eventPredictions[0].points,5);
    // Second over: ensure leaderboard aggregation does not multiply matching rows.
    await service.submitCombinedPrediction({ ...base, over:1, userId:ids.Exact, bucket:'0-5',event:'WIDE' });
    await matchService.recordBall('demo',{ event_type:'WIDE',runs:0,extras:1 });
    for (let i=0;i<6;i++) await matchService.recordBall('demo',dot);
    const leader = (await service.getCombinedLeaderboard('demo')).leaderboard[0];
    assert.deepEqual([leader.run_points,leader.event_points,leader.total_points],[20,10,30]);
  } finally {
    await engine?.stop();
    await cleanup();
  }
});
