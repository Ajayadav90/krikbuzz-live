import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeScore } from '../../src/domain/cricketRules.js';
import {
  DEFAULT_SUMMARY_CACHE_MAX_ENTRIES,
  createInningsSummaryService,
  createSummaryCache,
} from '../../src/services/inningsSummaryService.js';
import { AppError } from '../../src/utils/errors.js';

function makeBalls(innings, runsList, startSeq = 1) {
  return runsList.map((runs, idx) => ({
    id: `b-${startSeq + idx}`,
    match_id: 'demo',
    seq: startSeq + idx,
    innings,
    over_number: Math.floor(idx / 6),
    ball_number: (idx % 6) + 1,
    runs,
    extras: 0,
    total_runs: runs,
    event_type: runs === 4 ? 'FOUR' : runs === 6 ? 'SIX' : runs === 0 ? 'DOT' : 'RUN',
    commentary: `Ball ${idx + 1}`,
  }));
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('createSummaryCache', () => {
  it('enforces max 100 entries, prunes expired entries before evicting active entries, and refreshes LRU order', () => {
    let now = 1_000;
    const cache = createSummaryCache({
      maxEntries: DEFAULT_SUMMARY_CACHE_MAX_ENTRIES,
      ttlMs: 10_000,
      nowFn: () => now,
    });

    assert.equal(DEFAULT_SUMMARY_CACHE_MAX_ENTRIES, 100);
    // Insert 100 entries: key-0 is in-progress (expires), others are terminal.
    cache.set('key-0', { summary: 's0', inningsStatus: 'in_progress' }, { isTerminal: false }, now);
    for (let i = 1; i < 100; i += 1) {
      cache.set(`key-${i}`, { summary: `s${i}`, inningsStatus: 'completed' }, { isTerminal: true }, now);
    }
    assert.equal(cache.getSize(), 100);

    // Expire key-0, insert key-100 -> key-0 pruned, key-1 stays intact.
    now = 12_000;
    cache.set('key-100', { summary: 's100', inningsStatus: 'completed' }, { isTerminal: true }, now);
    assert.equal(cache.getSize(), 100);
    assert.equal(cache.get('key-0', now), null);
    assert.ok(cache.get('key-1', now));

    // Read refreshed key-1, so next eviction removes key-2 instead of key-1.
    cache.set('key-101', { summary: 's101', inningsStatus: 'completed' }, { isTerminal: true }, now);
    assert.equal(cache.getSize(), 100);
    assert.equal(cache.get('key-2', now), null);
    assert.ok(cache.get('key-1', now));
  });
});

describe('createInningsSummaryService', () => {
  it('generates summaries separately for innings 1 and innings 2', async () => {
    const balls = [...makeBalls(1, [6, 4], 1), ...makeBalls(2, [6], 3)];
    const calls = [];
    const service = createInningsSummaryService({
      matchService: {
        async getMatchState(id) {
          return {
            match: { id, title: 'Demo', status: 'live' },
            score: computeScore(balls),
            balls,
          };
        },
      },
      summaryProvider: {
        async summarizeInnings({ context }) {
          calls.push(context.innings.innings);
          return `Innings ${context.innings.innings}: ${context.innings.total_runs} runs (${context.innings_status}).`;
        },
      },
      logger: { error() {} },
    });

    const s1 = await service.getInningsSummary({ matchId: 'demo', innings: 1 });
    const s2 = await service.getInningsSummary({ matchId: 'demo', innings: 2 });

    assert.equal(s1, 'Innings 1: 10 runs (completed).');
    assert.equal(s2, 'Innings 2: 6 runs (in_progress).');
    assert.deepEqual(calls, [1, 2]);
  });

  it('caches completed summaries indefinitely until evicted and refreshes in-progress summaries after TTL or completion', async () => {
    let now = 10_000;
    let status = 'live';
    let balls = makeBalls(1, [4, 2]);
    let providerCalls = 0;

    const service = createInningsSummaryService({
      matchService: {
        async getMatchState(id) {
          return {
            match: { id, title: 'Demo', status },
            score: computeScore(balls),
            balls,
          };
        },
      },
      summaryProvider: {
        async summarizeInnings({ context }) {
          providerCalls += 1;
          return `Call ${providerCalls}: ${context.innings.total_runs} (${context.innings_status})`;
        },
      },
      summaryCache: createSummaryCache({ ttlMs: 30_000, nowFn: () => now }),
      nowFn: () => now,
      logger: { error() {} },
    });

    // First call generates & caches in-progress summary.
    const first = await service.getInningsSummary({ matchId: 'demo', innings: 1 });
    assert.equal(first, 'Call 1: 6 (in_progress)');

    // Within TTL and unchanged lastSeq -> cache hit.
    now += 10_000;
    const hit = await service.getInningsSummary({ matchId: 'demo', innings: 1 });
    assert.equal(hit, first);
    assert.equal(providerCalls, 1);

    // New delivery within TTL -> immediately invalidates cached in-progress summary.
    now += 5_000;
    balls = makeBalls(1, [4, 2, 6]);
    const invalidatedBySeq = await service.getInningsSummary({ matchId: 'demo', innings: 1 });
    assert.equal(invalidatedBySeq, 'Call 2: 12 (in_progress)');
    assert.equal(providerCalls, 2);

    // After TTL with unchanged lastSeq -> refreshes.
    now += 35_000;
    const refreshed = await service.getInningsSummary({ matchId: 'demo', innings: 1 });
    assert.equal(refreshed, 'Call 3: 12 (in_progress)');
    assert.equal(providerCalls, 3);

    // Transitioning to completed invalidates old in-progress cache entry immediately.
    status = 'completed';
    const completed = await service.getInningsSummary({ matchId: 'demo', innings: 1 });
    assert.equal(completed, 'Call 4: 12 (completed)');
    assert.equal(providerCalls, 4);

    // Completed summary remains cached far beyond TTL.
    now += 10 * 60_000;
    const completedHit = await service.getInningsSummary({ matchId: 'demo', innings: 1 });
    assert.equal(completedHit, completed);
    assert.equal(providerCalls, 4);
  });

  it('deduplicates concurrent requests for the same cache key into a single provider call', async () => {
    const balls = makeBalls(1, [4, 4]);
    const deferred = createDeferred();
    let providerCalls = 0;

    const service = createInningsSummaryService({
      matchService: {
        async getMatchState(id) {
          return {
            match: { id, title: 'Demo', status: 'live' },
            score: computeScore(balls),
            balls,
          };
        },
      },
      summaryProvider: {
        async summarizeInnings() {
          providerCalls += 1;
          return deferred.promise;
        },
      },
      logger: { error() {} },
    });

    const p1 = service.getInningsSummary({ matchId: 'demo', innings: 1 });
    const p2 = service.getInningsSummary({ matchId: 'demo', innings: 1 });
    const p3 = service.getInningsSummary({ matchId: 'demo', innings: 1 });

    // Allow microtasks for getMatchState to resolve.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(providerCalls, 1);

    deferred.resolve('Shared summary result.');
    const results = await Promise.all([p1, p2, p3]);
    assert.deepEqual(results, [
      'Shared summary result.',
      'Shared summary result.',
      'Shared summary result.',
    ]);
    assert.equal(providerCalls, 1);
  });

  it('returns deterministic not-started summary without invoking provider or polluting cache', async () => {
    let providerCalls = 0;
    const cache = createSummaryCache();
    const service = createInningsSummaryService({
      matchService: {
        async getMatchState(id) {
          return {
            match: { id, title: 'Scheduled Match', status: 'scheduled' },
            score: computeScore([]),
            balls: [],
          };
        },
      },
      summaryProvider: {
        async summarizeInnings() {
          providerCalls += 1;
          return 'Should not be called';
        },
      },
      summaryCache: cache,
      logger: { error() {} },
    });

    const summary = await service.getInningsSummary({ matchId: 'demo', innings: 1 });
    assert.ok(summary.includes('has not started yet'));
    assert.equal(providerCalls, 0);
    assert.equal(cache.getSize(), 0);
  });

  it('does not cache provider failures and wraps unknown errors safely into 503 AI_UNAVAILABLE', async () => {
    const balls = makeBalls(1, [1]);
    let providerCalls = 0;
    const cache = createSummaryCache();
    const errors = [];

    const service = createInningsSummaryService({
      matchService: {
        async getMatchState(id) {
          return {
            match: { id, title: 'Demo', status: 'live' },
            score: computeScore(balls),
            balls,
          };
        },
      },
      summaryProvider: {
        async summarizeInnings() {
          providerCalls += 1;
          if (providerCalls === 1) {
            throw new Error('upstream secret boom');
          }
          if (providerCalls === 2) {
            return '   ';
          }
          return 'Recovered summary.';
        },
      },
      summaryCache: cache,
      logger: { error(msg) { errors.push(msg); } },
    });

    await assert.rejects(
      () => service.getInningsSummary({ matchId: 'demo', innings: 1 }),
      (err) => err instanceof AppError && err.statusCode === 503 && err.code === 'AI_UNAVAILABLE'
    );
    assert.equal(cache.getSize(), 0);
    assert.equal(errors[0].includes('secret boom'), false);

    await assert.rejects(
      () => service.getInningsSummary({ matchId: 'demo', innings: 1 }),
      (err) => err instanceof AppError && err.statusCode === 503 && err.code === 'AI_UNAVAILABLE'
    );
    assert.equal(cache.getSize(), 0);

    const recovered = await service.getInningsSummary({ matchId: 'demo', innings: 1 });
    assert.equal(recovered, 'Recovered summary.');
    assert.equal(cache.getSize(), 1);
  });
});
