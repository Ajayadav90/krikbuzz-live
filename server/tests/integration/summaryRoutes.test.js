import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { computeScore } from '../../src/domain/cricketRules.js';
import { createAssistantProvider } from '../../src/ai/assistantProvider.js';
import { createAiAssistantService } from '../../src/services/aiAssistantService.js';
import { createInningsSummaryService } from '../../src/services/inningsSummaryService.js';
import { createPredictionService } from '../../src/services/predictionService.js';
import { createChatService } from '../../src/services/chatService.js';
import { AppError } from '../../src/utils/errors.js';

function createTestEnv(overrides = {}) {
  return parseEnv({
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    JWT_EXPIRES_IN: '1h',
    AI_PROVIDER: 'mock',
    ...overrides,
  });
}

function makeSampleBalls() {
  return [
    {
      id: 'b-1',
      match_id: 'demo',
      seq: 1,
      innings: 1,
      over_number: 0,
      ball_number: 1,
      runs: 4,
      extras: 0,
      total_runs: 4,
      event_type: 'FOUR',
      commentary: 'Driven away for FOUR!',
    },
    {
      id: 'b-2',
      match_id: 'demo',
      seq: 2,
      innings: 1,
      over_number: 0,
      ball_number: 2,
      runs: 0,
      extras: 0,
      total_runs: 0,
      event_type: 'WICKET',
      commentary: 'WICKET! Big breakthrough.',
    },
    {
      id: 'b-3',
      match_id: 'demo',
      seq: 3,
      innings: 2,
      over_number: 0,
      ball_number: 1,
      runs: 6,
      extras: 0,
      total_runs: 6,
      event_type: 'SIX',
      commentary: 'Smoked over the rope for SIX!',
    },
  ];
}

function buildRig({
  envOverrides = {},
  providerOverride = null,
  onlySummary = false,
  ballsByMatch = { demo: makeSampleBalls(), empty: [] },
} = {}) {
  const env = createTestEnv(envOverrides);
  const matches = new Map([
    ['demo', { id: 'demo', title: 'Krikbuzz Demo Match', status: 'live' }],
    ['empty', { id: 'empty', title: 'Upcoming Match', status: 'scheduled' }],
  ]);

  let summaryProviderCalls = 0;

  const matchService = {
    async getMatchState(matchId) {
      const match = matches.get(matchId);
      if (!match) {
        throw AppError.notFound(`Match not found: ${matchId}`);
      }
      const balls = ballsByMatch[matchId] ?? [];
      return { match, score: computeScore(balls), balls };
    },
  };

  const baseProvider =
    providerOverride ?? createAssistantProvider({ env, logger: { error() {} } });

  const trackedProvider = {
    providerName: baseProvider.providerName,
    async answerQuestion(input) {
      return baseProvider.answerQuestion(input);
    },
    async summarizeInnings(input) {
      summaryProviderCalls += 1;
      return baseProvider.summarizeInnings(input);
    },
  };

  const inningsSummaryService = createInningsSummaryService({
    matchService,
    summaryProvider: trackedProvider,
    logger: { error() {} },
  });

  const matchQueries = {
    async findMatchById(id) {
      return matches.get(id) || null;
    },
  };

  const aiAssistantService = onlySummary
    ? undefined
    : createAiAssistantService({
        matchService,
        assistantProvider: trackedProvider,
        logger: { error() {} },
      });

  const predictionService = onlySummary
    ? undefined
    : createPredictionService({
        matchQueries,
        predictionQueries: {
          async createPredictionTx() { return {}; },
          async getUserPredictionsForMatch() { return []; },
          async getLeaderboardForMatch() {
            return [{ rank: 1, user_id: 'u-1', name: 'Asha', total_points: 10, predictions_count: 1, scored_count: 1, exact_hits: 1 }];
          },
          async settleOverPredictions() { return []; },
        },
      });

  const chatService = onlySummary
    ? undefined
    : createChatService({
        matchQueries,
        chatQueries: {
          async insertChatMessage() { return {}; },
          async getRecentMessagesForMatch() { return []; },
        },
        logger: { error() {} },
      });

  const app = createApp({
    env,
    dbHealthCheck: async () => ({ status: 'connected' }),
    predictionService,
    chatService,
    aiAssistantService,
    inningsSummaryService,
  });

  return {
    app,
    getSummaryProviderCalls: () => summaryProviderCalls,
  };
}

describe('GET /api/matches/:id/summary integration', () => {
  it('works publicly without JWT, defaults to innings 1, supports innings 2, and returns exact { innings, summary } shape', async () => {
    const { app } = buildRig();

    const defaultRes = await request(app).get('/api/matches/demo/summary');
    assert.equal(defaultRes.status, 200);
    assert.deepEqual(Object.keys(defaultRes.body).sort(), ['innings', 'summary']);
    assert.equal(defaultRes.body.innings, 1);
    assert.ok(defaultRes.body.summary.includes('Innings 1'));
    assert.ok(defaultRes.body.summary.includes('completed'));

    const i2Res = await request(app).get('/api/matches/demo/summary?innings=2');
    assert.equal(i2Res.status, 200);
    assert.deepEqual(Object.keys(i2Res.body).sort(), ['innings', 'summary']);
    assert.equal(i2Res.body.innings, 2);
    assert.ok(i2Res.body.summary.includes('Innings 2'));
    assert.ok(i2Res.body.summary.includes('6/0'));
  });

  it('mounts cleanly when only inningsSummaryService is configured', async () => {
    const { app } = buildRig({ onlySummary: true });
    const res = await request(app).get('/api/matches/demo/summary?innings=1');
    assert.equal(res.status, 200);
    assert.equal(res.body.innings, 1);
  });

  it('rejects invalid innings query values and invalid match IDs with 400 VALIDATION_ERROR', async () => {
    const { app, getSummaryProviderCalls } = buildRig();
    const invalidQueries = [
      'innings=0',
      'innings=3',
      'innings=1.5',
      'innings=1.0',
      'innings=abc',
      'innings=',
      'innings=1&innings=2',
    ];

    for (const qs of invalidQueries) {
      const res = await request(app).get(`/api/matches/demo/summary?${qs}`);
      assert.equal(res.status, 400, qs);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR', qs);
    }

    const longId = 'm'.repeat(101);
    const idRes = await request(app).get(`/api/matches/${longId}/summary`);
    assert.equal(idRes.status, 400);
    assert.equal(idRes.body.error.code, 'VALIDATION_ERROR');
    assert.equal(getSummaryProviderCalls(), 0);
  });

  it('returns 404 for unknown match without calling AI provider', async () => {
    const { app, getSummaryProviderCalls } = buildRig();
    const res = await request(app).get('/api/matches/unknown-match/summary');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
    assert.equal(getSummaryProviderCalls(), 0);
  });

  it('returns deterministic summary for not-started innings without invoking provider', async () => {
    const { app, getSummaryProviderCalls } = buildRig();
    const res = await request(app).get('/api/matches/empty/summary?innings=1');
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body).sort(), ['innings', 'summary']);
    assert.ok(res.body.summary.includes('has not started yet'));
    assert.equal(getSummaryProviderCalls(), 0);
  });

  it('returns 503 AI_UNAVAILABLE without leaking secrets when Gemini provider fails', async () => {
    const { app } = buildRig({
      envOverrides: { AI_PROVIDER: 'gemini', GEMINI_API_KEY: '' },
    });
    const res = await request(app).get('/api/matches/demo/summary');
    assert.equal(res.status, 503);
    assert.equal(res.body.error.code, 'AI_UNAVAILABLE');
    assert.equal(res.body.error.message.includes('GEMINI'), false);
  });

  it('keeps existing health, ask, leaderboard, and chat routes functional', async () => {
    const { app } = buildRig();

    const health = await request(app).get('/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { status: 'ok' });

    const ask = await request(app).post('/api/matches/demo/ask').send({ question: 'Score?' });
    assert.equal(ask.status, 200);
    assert.deepEqual(Object.keys(ask.body), ['answer']);

    const lb = await request(app).get('/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    assert.equal(lb.body.leaderboard.length, 1);

    const chat = await request(app).get('/api/matches/demo/chat');
    assert.equal(chat.status, 200);
    assert.deepEqual(chat.body.messages, []);
  });
});
