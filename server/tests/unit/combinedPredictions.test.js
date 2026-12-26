import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createPredictionQueries } from '../../src/db/queries/predictionQueries.js';
import { createCombinedPredictionSchema } from '../../src/validators/matchFeatureSchemas.js';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { signAccessToken } from '../../src/utils/jwt.js';

const body = { innings:1, over:0, bucket:'6-10', event:'SIX', roundNumber:2 };
const pick = { ...body, matchId:'demo', userId:'fan' };

function mockDb({ failEvent = false, round = 2 } = {}) {
  const calls = [];
  const committed = [];
  let pending = [];
  const client = {
    async query(sql, params) {
      calls.push([sql, params]);
      if (sql.includes('FOR UPDATE')) return { rows:[{ id:'demo', status:'live', max_overs:20, round_number:round }] };
      if (sql.includes('FROM balls')) return { rows:[] };
      if (sql.includes('INSERT INTO predictions')) {
        const row = { id:'r', bucket:params[4] }; pending.push(row); return { rows:[row] };
      }
      if (sql.includes('INSERT INTO event_predictions')) {
        if (failEvent) throw Object.assign(new Error('duplicate'), { code:'23505' });
        const row = { id:'e', event_type:params[4] }; pending.push(row); return { rows:[row] };
      }
      if (sql === 'COMMIT') { committed.push(...pending); pending = []; }
      if (sql === 'ROLLBACK') pending = [];
      return { rows:[] };
    },
    release() {},
  };
  return { db:{ query:client.query, connect:async()=>client }, calls, committed };
}

test('combined entry atomically saves two choices under the same lock, and optional event may be skipped', async () => {
  const both = mockDb();
  assert.deepEqual(await createPredictionQueries({ db:both.db }).createCombinedPredictionTx(pick),
    { prediction:{ id:'r', bucket:'6-10' }, eventPrediction:{ id:'e', event_type:'SIX' } });
  assert.equal(both.calls[0][0], 'BEGIN');
  assert.match(both.calls[1][0], /FOR UPDATE/);
  assert.match(both.calls[3][0], /INSERT INTO predictions/);
  assert.match(both.calls[4][0], /INSERT INTO event_predictions/);
  assert.equal(both.calls[5][0], 'COMMIT');
  assert.equal(both.committed.length, 2);
  const skipped = mockDb();
  const result = await createPredictionQueries({ db:skipped.db }).createCombinedPredictionTx({ ...pick, event:null });
  assert.equal(result.eventPrediction, null);
  assert.equal(skipped.committed.length, 1);
});

test('event insert failure rolls back runs; old round cannot save either prediction', async () => {
  for (const options of [{ failEvent:true }, { round:3 }]) {
    const mock = mockDb(options);
    await assert.rejects(createPredictionQueries({ db:mock.db }).createCombinedPredictionTx(pick), e=>e.statusCode===409);
    assert.deepEqual(mock.committed, []);
    assert.equal(mock.calls.at(-1)[0], 'ROLLBACK');
  }
});

test('combined schema validates both choices, fixture, and identity', () => {
  for (const event of ['WICKET','WIDE','NO_BALL','FOUR','SIX',null,undefined]) {
    assert.equal(createCombinedPredictionSchema.safeParse({ ...body, event }).success,true);
  }
  for (const invalid of [{ ...body, event:'RUN' }, { ...body, bucket:'12' }, { ...body, roundNumber:0 }, { ...body, points:100 }, { ...body, userId:'other' }]) {
    assert.equal(createCombinedPredictionSchema.safeParse(invalid).success,false);
  }
});

test('combined routes require auth for writes and history, and leave official leaderboard and prediction contract intact', async () => {
  const config = { jwtSecret:'unit-test-combined-prediction-secret-not-production', jwtExpiresIn:'1h' };
  const env = parseEnv({ NODE_ENV:'test', JWT_SECRET:config.jwtSecret });
  const app = createApp({ env, predictionService:{
    submitPrediction:async input=>({ bucket:input.bucket }),
    getUserPredictions:async()=>({ predictions:[] }),
    getLeaderboard:async()=>({ leaderboard:[{ total_points:10 }] }),
    submitCombinedPrediction:async input=>{ assert.deepEqual(input,pick); return { prediction:{ points:0 }, eventPrediction:{ points:0 } }; },
    getUserCombinedPredictions:async input=>{ assert.deepEqual(input,{ matchId:'demo', userId:'fan' }); return { predictions:[],eventPredictions:[],roundNumber:2 }; },
    getCombinedLeaderboard:async()=>({ leaderboard:[{ run_points:10,event_points:5,total_points:15 }] }),
  } });
  const auth = 'Bearer '+signAccessToken({ id:'fan',role:'fan',email:'fan@example.test' },config);
  const base = '/api/matches/demo';
  assert.equal((await request(app).post(base+'/combined-predictions').send(body)).status,401);
  assert.equal((await request(app).get(base+'/combined-predictions/me')).status,401);
  assert.equal((await request(app).post(base+'/combined-predictions').set('Authorization',auth).send({ ...body,points:50 })).status,400);
  assert.equal((await request(app).post(base+'/combined-predictions').set('Authorization',auth).send(body)).status,201);
  assert.equal((await request(app).get(base+'/combined-predictions/me').set('Authorization',auth)).status,200);
  assert.equal((await request(app).get(base+'/combined-leaderboard')).body.leaderboard[0].total_points,15);
  assert.equal((await request(app).get(base+'/leaderboard')).body.leaderboard[0].total_points,10);
  assert.equal((await request(app).post(base+'/predictions').set('Authorization',auth).send({ innings:1,over:0,bucket:'6-10' })).status,201);
});
