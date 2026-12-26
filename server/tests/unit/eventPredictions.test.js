import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createPredictionQueries } from '../../src/db/queries/predictionQueries.js';
import { createOverSettlementHandler } from '../../src/services/overSettlementHandler.js';
import { createEventPredictionSchema } from '../../src/validators/matchFeatureSchemas.js';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { signAccessToken } from '../../src/utils/jwt.js';

const pick = { matchId: 'demo', userId: 'fan', innings: 1, over: 0, roundNumber: 2, event: 'WIDE' };
const wide = { seq: 1, innings: 1, over_number: 0, ball_number: 1, runs: 0, extras: 1, total_runs: 1, event_type: 'WIDE' };

function mockDb({ balls = [], round = 2, duplicate = false } = {}) {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push([sql, params]);
      if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'demo', status: 'live', round_number: round, max_overs: 20 }] };
      if (sql.includes('FROM balls')) return { rows: balls };
      if (sql.includes('INSERT INTO event_predictions')) {
        if (duplicate) throw Object.assign(new Error('duplicate'), { code: '23505' });
        return { rows: [{ event_type: params[4] }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  return { db: { query: client.query, connect: async () => client }, calls };
}

test('event prediction uses existing transaction lock and rejects stale rounds, duplicate picks and a started over including a wide', async () => {
  const { db, calls } = mockDb();
  assert.deepEqual(await createPredictionQueries({ db }).createEventPredictionTx(pick), { event_type: 'WIDE' });
  assert.equal(calls[0][0], 'BEGIN');
  assert.match(calls[1][0], /FOR UPDATE/);
  assert.match(calls[3][0], /INSERT INTO event_predictions/);
  assert.deepEqual(calls[3][1], ['fan', 'demo', 1, 0, 'WIDE']);
  assert.equal(calls[4][0], 'COMMIT');
  for (const options of [{ balls: [wide] }, { round: 3 }, { duplicate: true }]) {
    const mock = mockDb(options);
    await assert.rejects(createPredictionQueries({ db: mock.db }).createEventPredictionTx(pick), e => e.statusCode === 409);
    assert.equal(mock.calls.at(-1)[0], 'ROLLBACK');
  }
});

test('event options are strict; caller cannot submit arbitrary points or another user', () => {
  const body = { innings: 1, over: 0, roundNumber: 2 };
  for (const event of ['WICKET', 'WIDE', 'NO_BALL', 'FOUR', 'SIX']) {
    assert.equal(createEventPredictionSchema.safeParse({ ...body, event }).success, true);
  }
  for (const invalid of [{ ...body, event:'RUN' }, { ...body, event:'WIDE', points: 5 }, { ...body, event:'WIDE', userId:'other' }, { ...body, event:'WIDE', roundNumber:0 }]) {
    assert.equal(createEventPredictionSchema.safeParse(invalid).success, false);
  }
});

test('only completed over or innings settles an event; broadcast has no private user details', async () => {
  let calls = 0;
  const events = [];
  const handler = createOverSettlementHandler({
    predictionService: {
      settleCompletedEventOver: async input => {
        calls++;
        assert.deepEqual(input, { matchId: 'demo', innings: 1, overNumber: 0, roundNumber: 2 });
        return [{ id: 'private-pick' }];
      },
      settleCompletedOver: async () => ({ scored: [] }),
      getLeaderboard: async () => ({ leaderboard: [] }),
    },
    broadcastEvent: (_id, msg) => events.push(msg),
  });
  const ball = { ...wide, round_number: 2 };
  const score = { over_totals: [{ innings: 1, over_number: 0, legal_balls: 5, total_runs: 1, is_complete: false }] };
  await handler({ matchId: 'demo', ball, score });
  assert.equal(calls, 0);
  await handler({ matchId: 'demo', ball: { ...ball, event_type: 'DOT' }, score: { over_totals: [{ ...score.over_totals[0], legal_balls: 6, is_complete: true }] } });
  assert.equal(calls, 1);
  assert.deepEqual(events, [{ type: 'event_predictions', matchId: 'demo', roundNumber: 2, innings: 1, over: 0 }]);
});

test('event APIs require authentication and use the token identity while retaining official routes', async () => {
  const config = { jwtSecret: 'unit-test-event-prediction-secret-not-for-production', jwtExpiresIn: '1h' };
  const env = parseEnv({ NODE_ENV: 'test', JWT_SECRET: config.jwtSecret });
  const app = createApp({
    env,
    predictionService: {
      submitPrediction: async () => ({ bucket: '0-5' }),
      getUserPredictions: async () => ({ predictions: [] }),
      getLeaderboard: async () => ({ leaderboard: [] }),
      submitEventPrediction: async input => { assert.deepEqual(input, pick); return { event_type: input.event }; },
      getUserEventPredictions: async input => { assert.deepEqual(input, { matchId: 'demo', userId: 'fan' }); return { predictions: [] }; },
    },
  });
  const bearer = 'Bearer ' + signAccessToken({ id: 'fan', role: 'fan', email: 'fan@example.test' }, config);
  const path = '/api/matches/demo/event-predictions';
  const body = { innings: 1, over: 0, roundNumber: 2, event: 'WIDE' };
  assert.equal((await request(app).post(path).send(body)).status, 401);
  assert.equal((await request(app).get(path + '/me')).status, 401);
  assert.equal((await request(app).post(path).set('Authorization', bearer).send({ ...body, points: 500 })).status, 400);
  assert.equal((await request(app).post(path).set('Authorization', bearer).send(body)).status, 201);
  assert.equal((await request(app).get(path + '/me').set('Authorization', bearer)).status, 200);
  assert.equal((await request(app).get('/api/matches/demo/leaderboard')).status, 200);
  assert.equal((await request(app).post('/api/matches/demo/predictions').set('Authorization', bearer).send({ innings: 1, over: 0, bucket: '0-5' })).status, 201);
});
