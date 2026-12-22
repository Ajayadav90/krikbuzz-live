import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createPredictionService } from '../../src/services/predictionService.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import { AppError } from '../../src/utils/errors.js';

function createTestEnv() {
  return parseEnv({
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    JWT_EXPIRES_IN: '1h',
  });
}

function buildApp() {
  const env = createTestEnv();
  const jwtConfig = { jwtSecret: env.jwtSecret, jwtExpiresIn: env.jwtExpiresIn };
  const matches = new Map([
    ['demo', { id: 'demo', title: 'Krikbuzz Demo Match', status: 'live' }],
    ['done', { id: 'done', title: 'Completed Match', status: 'completed' }],
  ]);
  const predictions = [];
  const startedOvers = new Set(['demo:1:0']);
  const users = new Map([
    ['user-1', { id: 'user-1', name: 'Virat', email: 'v@example.com' }],
    ['user-2', { id: 'user-2', name: 'Smriti', email: 's@example.com' }],
  ]);
  let seq = 1;

  const predictionService = createPredictionService({
    matchQueries: {
      async findMatchById(id) {
        return matches.get(id) || null;
      },
    },
    predictionQueries: {
      async createPredictionTx({ matchId, userId, innings, over, bucket }) {
        const match = matches.get(matchId);
        if (!match) throw AppError.notFound('Match not found');
        if (match.status === 'completed' || match.status === 'abandoned') {
          throw AppError.conflict('Predictions are closed for completed match');
        }
        if (startedOvers.has(`${matchId}:${innings}:${over}`)) {
          throw AppError.conflict('Predictions are locked because this over has already started');
        }
        const dup = predictions.some(
          (p) =>
            p.match_id === matchId &&
            p.user_id === userId &&
            p.innings === innings &&
            p.over_number === over
        );
        if (dup) {
          throw AppError.conflict('Prediction already submitted for this over');
        }
        const row = {
          id: `pred-${seq++}`,
          match_id: matchId,
          user_id: userId,
          innings,
          over_number: over,
          bucket,
          points: 0,
          scored_at: null,
          actual_runs: null,
          actual_bucket: null,
          created_at: new Date().toISOString(),
        };
        predictions.push(row);
        return row;
      },
      async getUserPredictionsForMatch(matchId, userId) {
        return predictions.filter((p) => p.match_id === matchId && p.user_id === userId);
      },
      async getLeaderboardForMatch(matchId) {
        return [
          {
            rank: 1,
            user_id: 'user-1',
            name: users.get('user-1').name,
            total_points: 10,
            predictions_count: 1,
            scored_count: 1,
            exact_hits: 1,
          },
          {
            rank: 1,
            user_id: 'user-2',
            name: users.get('user-2').name,
            total_points: 10,
            predictions_count: 1,
            scored_count: 1,
            exact_hits: 1,
          },
        ].filter(() => matchId === 'demo');
      },
      async settleOverPredictions() {
        return [];
      },
    },
  });

  const app = createApp({
    env,
    dbHealthCheck: async () => ({ status: 'connected' }),
    predictionService,
  });

  const tokenUser1 = signAccessToken(
    { id: 'user-1', email: 'v@example.com', role: 'user' },
    jwtConfig
  );
  const tokenUser2 = signAccessToken(
    { id: 'user-2', email: 's@example.com', role: 'user' },
    jwtConfig
  );

  return { app, tokenUser1, tokenUser2 };
}

describe('match prediction & leaderboard API routes', () => {
  it('requires authentication on POST /predictions and GET /predictions/me', async () => {
    const { app } = buildApp();

    const postRes = await request(app)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 2, bucket: '6-10' });
    assert.equal(postRes.status, 401);

    const getRes = await request(app).get('/api/matches/demo/predictions/me');
    assert.equal(getRes.status, 401);
  });

  it('submits a valid prediction for req.user.id, rejects spoofed user_id, duplicates, started over, terminal & unknown matches', async () => {
    const { app, tokenUser1, tokenUser2 } = buildApp();

    // Valid submission -> 201
    const created = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenUser1}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });

    assert.equal(created.status, 201);
    assert.equal(created.body.prediction.user_id, 'user-1');
    assert.equal(created.body.prediction.match_id, 'demo');
    assert.equal(created.body.prediction.over_number, 2);
    assert.equal(created.body.prediction.bucket, '6-10');

    // Spoofed user_id -> 400
    const spoofed = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenUser1}`)
      .send({ innings: 1, over: 3, bucket: '0-5', user_id: 'user-2' });
    assert.equal(spoofed.status, 400);
    assert.equal(spoofed.body.error.code, 'VALIDATION_ERROR');

    // Duplicate prediction -> 409
    const dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenUser1}`)
      .send({ innings: 1, over: 2, bucket: '11+' });
    assert.equal(dup.status, 409);

    // Started over -> 409
    const locked = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenUser1}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    assert.equal(locked.status, 409);

    // Terminal match -> 409
    const terminal = await request(app)
      .post('/api/matches/done/predictions')
      .set('Authorization', `Bearer ${tokenUser1}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    assert.equal(terminal.status, 409);

    // Unknown match -> 404
    const missing = await request(app)
      .post('/api/matches/missing/predictions')
      .set('Authorization', `Bearer ${tokenUser1}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    assert.equal(missing.status, 404);

    // GET /predictions/me returns ONLY the authenticated user's predictions
    const me1 = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${tokenUser1}`);
    assert.equal(me1.status, 200);
    assert.equal(me1.body.matchId, 'demo');
    assert.equal(me1.body.predictions.length, 1);

    const me2 = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${tokenUser2}`);
    assert.equal(me2.status, 200);
    assert.equal(me2.body.predictions.length, 0);
  });

  it('serves GET /api/matches/:id/leaderboard publicly without email or password_hash and returns 404 for unknown match', async () => {
    const { app } = buildApp();

    const ok = await request(app).get('/api/matches/demo/leaderboard');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.matchId, 'demo');
    assert.equal(ok.body.leaderboard.length, 2);
    assert.equal(ok.body.leaderboard[0].rank, 1);
    assert.equal(ok.body.leaderboard[1].rank, 1);
    assert.ok(ok.body.leaderboard.every((r) => !('email' in r) && !('password_hash' in r)));

    const missing = await request(app).get('/api/matches/unknown/leaderboard');
    assert.equal(missing.status, 404);
  });

  it('preserves existing /api/health contract', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
  });
});
