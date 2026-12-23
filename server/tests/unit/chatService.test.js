import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CHAT_MAX_TRACKED_USERS,
  DEFAULT_CHAT_WINDOW_MS,
  DEFAULT_MAX_CHAT_MESSAGES,
  createChatRateLimiter,
} from '../../src/utils/chatRateLimiter.js';
import {
  DEFAULT_CHAT_HISTORY_LIMIT,
  MAX_CHAT_HISTORY_LIMIT,
  MAX_CHAT_TEXT_LENGTH,
  chatHistoryQuerySchema,
  createChatMessageSchema,
} from '../../src/validators/matchFeatureSchemas.js';
import { createChatQueries } from '../../src/db/queries/chatQueries.js';
import { createChatService } from '../../src/services/chatService.js';
import { buildChatMessage } from '../../src/ws/wsProtocol.js';
import { AppError } from '../../src/utils/errors.js';

function createSilentLogger() {
  const errors = [];
  return {
    errors,
    error(msg) {
      errors.push(msg);
    },
  };
}

describe('createChatRateLimiter', () => {
  it('allows 5 attempts per 10 seconds, rejects 6th, expires old attempts, and isolates users', () => {
    assert.equal(DEFAULT_MAX_CHAT_MESSAGES, 5);
    assert.equal(DEFAULT_CHAT_WINDOW_MS, 10_000);

    let now = 1_000;
    const limiter = createChatRateLimiter({ nowFn: () => now });

    for (let i = 0; i < 5; i += 1) {
      const res = limiter.consume('u1');
      assert.equal(res.allowed, true);
      assert.equal(res.remaining, 4 - i);
      now += 1_000;
    }

    // t = 6_000: all 5 attempts still inside [t-10_000, t].
    const blocked = limiter.consume('u1');
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
    assert.ok(blocked.retryAfterSeconds >= 1);

    // Different user has an independent window.
    const otherUser = limiter.consume('u2');
    assert.equal(otherUser.allowed, true);
    assert.equal(otherUser.remaining, 4);

    // Advance past the first attempt (t = 1_000 + 10_000 = 11_000): 1 slot reopens.
    now = 11_000;
    const reopened = limiter.consume('u1');
    assert.equal(reopened.allowed, true);
    assert.equal(reopened.remaining, 0);
    assert.equal(limiter.consume('u1').allowed, false);
  });

  it('prevents concurrent bursts from exceeding the limit and cleans up expired entries', async () => {
    let now = 0;
    const limiter = createChatRateLimiter({
      maxAttempts: 5,
      windowMs: 10_000,
      cleanupIntervalMs: 5_000,
      nowFn: () => now,
    });

    const results = await Promise.all(
      Array.from({ length: 12 }, async () => limiter.consume('u1'))
    );
    assert.equal(results.filter((r) => r.allowed).length, 5);
    assert.equal(results.filter((r) => !r.allowed).length, 7);

    // Advance past expiry -> explicit cleanup removes tracked user entry.
    now = 15_000;
    assert.equal(limiter.getTrackedUserCount(), 1);
    const removed = limiter.cleanup();
    assert.equal(removed, 1);
    assert.equal(limiter.getTrackedUserCount(), 0);

    // Lazy cleanup triggers during consume() after cleanupIntervalMs.
    limiter.consume('stale-user');
    assert.equal(limiter.getTrackedUserCount(), 1);
    now = 30_000;
    limiter.consume('fresh-user');
    assert.equal(limiter.getTrackedUserCount(), 1);
  });

  it('validates limiter config and userId', () => {
    assert.throws(() => createChatRateLimiter({ maxAttempts: 0 }), /positive integer/);
    assert.throws(() => createChatRateLimiter({ windowMs: -1 }), /positive integer/);
    const limiter = createChatRateLimiter();
    assert.throws(() => limiter.consume(''), /non-empty string/);
  });

  it('bounds tracked users with maxKeys and prunes expired entries before evicting active users', () => {
    assert.equal(DEFAULT_CHAT_MAX_TRACKED_USERS, 10_000);
    let now = 0;
    const limiter = createChatRateLimiter({
      maxAttempts: 5,
      windowMs: 10_000,
      cleanupIntervalMs: 60_000,
      maxKeys: 3,
      nowFn: () => now,
    });

    assert.equal(limiter.consume('expired-user').allowed, true);
    now = 11_000; // expired-user is now stale, though cleanupInterval has not fired yet
    assert.equal(limiter.consume('active-1').allowed, true);
    assert.equal(limiter.consume('active-2').allowed, true);
    assert.equal(limiter.getTrackedUserCount(), 3);

    // Exhaust active-1 while active-2 has 1 attempt.
    for (let i = 0; i < 4; i += 1) {
      assert.equal(limiter.consume('active-1').allowed, true);
    }
    assert.equal(limiter.consume('active-1').allowed, false);

    // Adding active-3 must prune expired-user rather than evicting active-1 or active-2.
    assert.equal(limiter.consume('active-3').allowed, true);
    assert.equal(limiter.getTrackedUserCount(), 3);
    assert.equal(limiter.consume('active-1').allowed, false);
    assert.equal(limiter.consume('active-2').remaining, 3);

    // When all 3 slots are active, adding active-4 keeps map bounded at maxKeys=3.
    assert.equal(limiter.consume('active-4').allowed, true);
    assert.equal(limiter.getTrackedUserCount(), 3);
  });
});

describe('chat Zod schemas & WS envelope builder', () => {
  it('validates strict chat text bodies and rejects spoofed user_id, blank, and oversized text', () => {
    assert.equal(MAX_CHAT_TEXT_LENGTH, 1000);
    assert.deepEqual(createChatMessageSchema.parse({ text: '  Great shot!  ' }), {
      text: 'Great shot!',
    });

    for (const invalid of [
      {},
      { text: '' },
      { text: '   ' },
      { text: 'a'.repeat(1001) },
      { text: 'hi', user_id: 'other' },
      { text: 'hi', author_name: 'spoof' },
    ]) {
      assert.equal(createChatMessageSchema.safeParse(invalid).success, false);
    }
  });

  it('validates chat history limit query parameter with default 50 and max 100', () => {
    assert.equal(DEFAULT_CHAT_HISTORY_LIMIT, 50);
    assert.equal(MAX_CHAT_HISTORY_LIMIT, 100);
    assert.deepEqual(chatHistoryQuerySchema.parse({}), { limit: 50 });
    assert.deepEqual(chatHistoryQuerySchema.parse({ limit: '25' }), { limit: 25 });

    for (const invalid of [{ limit: '0' }, { limit: '-1' }, { limit: '101' }, { limit: 'abc' }, { limit: '1.5' }]) {
      assert.equal(chatHistoryQuerySchema.safeParse(invalid).success, false);
    }
  });

  it('buildChatMessage emits only safe public fields', () => {
    const evt = buildChatMessage({
      matchId: 'demo',
      message: {
        id: 'm1',
        match_id: 'demo',
        user_id: 'u1',
        author_name: 'Virat',
        text: 'What a cover drive!',
        created_at: '2026-12-22T00:00:00.000Z',
        email: 'must-not-leak@example.com',
        password_hash: 'secret',
      },
    });

    assert.deepEqual(evt, {
      type: 'chat',
      matchId: 'demo',
      message: {
        id: 'm1',
        match_id: 'demo',
        user_id: 'u1',
        author_name: 'Virat',
        text: 'What a cover drive!',
        created_at: '2026-12-22T00:00:00.000Z',
      },
    });
  });
});

describe('chatQueries', () => {
  it('inserts with parameterized SQL, strips private columns, and returns history chronologically', async () => {
    const seen = [];
    const db = {
      async query(sql, params) {
        const normalized = sql.trim().replace(/\s+/g, ' ');
        seen.push({ sql: normalized, params });
        if (normalized.startsWith('WITH inserted AS')) {
          return {
            rows: [
              {
                id: 'm3',
                match_id: params[1],
                user_id: params[0],
                author_name: 'Virat',
                text: params[2],
                created_at: '2026-12-22T00:00:03.000Z',
                email: 'never-expose@example.com',
              },
            ],
          };
        }
        // Simulate DESC order returned by SQL.
        return {
          rows: [
            { id: 'm2', match_id: 'demo', user_id: 'u1', author_name: 'Virat', text: 'Second', created_at: '2026-12-22T00:00:02.000Z' },
            { id: 'm1', match_id: 'demo', user_id: 'u2', author_name: 'Smriti', text: 'First', created_at: '2026-12-22T00:00:01.000Z' },
          ],
        };
      },
    };

    const queries = createChatQueries({ db });
    const inserted = await queries.insertChatMessage({
      matchId: 'demo',
      userId: 'u1',
      text: '  Hello  ',
    });
    assert.equal(inserted.text, 'Hello');
    assert.equal(inserted.author_name, 'Virat');
    assert.equal('email' in inserted, false);
    assert.deepEqual(seen[0].params, ['u1', 'demo', 'Hello']);

    const history = await queries.getRecentMessagesForMatch('demo', 2);
    assert.deepEqual(history.map((m) => m.id), ['m1', 'm2']); // reversed to chronological
    assert.match(seen[1].sql, /ORDER BY cm\.created_at DESC, cm\.id DESC LIMIT \$2/i);
    assert.deepEqual(seen[1].params, ['demo', 2]);
  });
});

describe('chatService moderation & error isolation', () => {
  it('reserves rate limit BEFORE moderation so 422 rejections still count and skip DB + broadcast', async () => {
    const order = [];
    let dbInserts = 0;
    let broadcasts = 0;
    const limiter = createChatRateLimiter({ maxAttempts: 2, windowMs: 10_000, nowFn: () => 1000 });

    const service = createChatService({
      matchQueries: {
        async findMatchById(id) {
          return { id, status: 'live' };
        },
      },
      chatQueries: {
        async insertChatMessage() {
          dbInserts += 1;
          return { id: 'm1', match_id: 'demo', user_id: 'u1', author_name: 'Virat', text: 'ok', created_at: 'now' };
        },
        async getRecentMessagesForMatch() {
          return [];
        },
      },
      rateLimiter: {
        consume(userId) {
          order.push('rate_limit');
          return limiter.consume(userId);
        },
      },
      moderateMessage: async () => {
        order.push('moderate');
        return { allowed: false, reason: 'abusive' };
      },
      onMessagePersisted: () => {
        broadcasts += 1;
      },
      logger: createSilentLogger(),
    });

    await assert.rejects(
      () => service.postMessage({ matchId: 'demo', userId: 'u1', text: 'bad 1' }),
      (err) => err instanceof AppError && err.statusCode === 422 && err.code === 'MODERATION_REJECTED'
    );
    await assert.rejects(
      () => service.postMessage({ matchId: 'demo', userId: 'u1', text: 'bad 2' }),
      (err) => err instanceof AppError && err.statusCode === 422
    );
    // 3rd attempt hits 429 even though the first two were rejected by moderation.
    await assert.rejects(
      () => service.postMessage({ matchId: 'demo', userId: 'u1', text: 'bad 3' }),
      (err) => err instanceof AppError && err.statusCode === 429
    );

    assert.deepEqual(order, ['rate_limit', 'moderate', 'rate_limit', 'moderate', 'rate_limit']);
    assert.equal(dbInserts, 0);
    assert.equal(broadcasts, 0);
  });

  it('does not broadcast when persistence fails and keeps committed write when broadcast throws', async () => {
    let broadcasts = 0;
    const logger = createSilentLogger();

    const failPersistService = createChatService({
      matchQueries: { async findMatchById(id) { return { id, status: 'live' }; } },
      chatQueries: {
        async insertChatMessage() {
          throw new Error('sensitive db text secret');
        },
        async getRecentMessagesForMatch() {
          return [];
        },
      },
      onMessagePersisted: () => {
        broadcasts += 1;
      },
      logger,
    });

    await assert.rejects(
      () => failPersistService.postMessage({ matchId: 'demo', userId: 'u1', text: 'private message content' }),
      (err) => err instanceof AppError && err.statusCode === 500 && !err.message.includes('sensitive db')
    );
    assert.equal(broadcasts, 0);

    const failBroadcastService = createChatService({
      matchQueries: { async findMatchById(id) { return { id, status: 'live' }; } },
      chatQueries: {
        async insertChatMessage({ matchId, userId, text }) {
          return { id: 'm1', match_id: matchId, user_id: userId, author_name: 'Virat', text, created_at: 'now' };
        },
        async getRecentMessagesForMatch() {
          return [];
        },
      },
      onMessagePersisted: () => {
        throw new Error('socket failure secret text');
      },
      logger,
    });

    const saved = await failBroadcastService.postMessage({
      matchId: 'demo',
      userId: 'u1',
      text: 'Hello room!',
    });
    assert.equal(saved.id, 'm1');
    assert.equal(logger.errors.length, 1);
    assert.equal(logger.errors[0].includes('Hello room!'), false);
    assert.equal(logger.errors[0].includes('secret text'), false);
  });
});
