import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_BUFFER_SIZE,
  MAX_MATCH_ID_LENGTH,
  WS_CLOSE_GOING_AWAY,
  WS_CLOSE_TRY_AGAIN_LATER,
  buildBallMessage,
  isAllowedOrigin,
  parseUpgradeRequest,
} from '../../src/ws/wsProtocol.js';

describe('wsProtocol', () => {
  it('exports expected protocol constants', () => {
    assert.equal(MAX_MATCH_ID_LENGTH, 100);
    assert.equal(MAX_BUFFER_SIZE, 500);
    assert.equal(WS_CLOSE_GOING_AWAY, 1001);
    assert.equal(WS_CLOSE_TRY_AGAIN_LATER, 1013);
  });

  describe('parseUpgradeRequest', () => {
    it('parses valid /ws URLs and defaults omitted since to 0', () => {
      assert.deepEqual(parseUpgradeRequest('/ws?matchId=demo'), {
        ok: true,
        matchId: 'demo',
        since: 0,
      });
      assert.deepEqual(parseUpgradeRequest('/ws?matchId=%20demo%20&since=0'), {
        ok: true,
        matchId: 'demo',
        since: 0,
      });
      assert.deepEqual(parseUpgradeRequest('/ws?matchId=match-2&since=42'), {
        ok: true,
        matchId: 'match-2',
        since: 42,
      });
    });

    it('rejects unsupported paths with 404', () => {
      for (const badPath of ['/other?matchId=demo', '/ws/extra?matchId=demo', '/api/health']) {
        const res = parseUpgradeRequest(badPath);
        assert.equal(res.ok, false);
        assert.equal(res.status, 404);
      }
    });

    it('rejects missing, blank, duplicated, or oversized matchId with 400', () => {
      const oversized = 'm'.repeat(MAX_MATCH_ID_LENGTH + 1);
      for (const badUrl of [
        '/ws',
        '/ws?matchId=',
        '/ws?matchId=%20%20',
        '/ws?matchId=a&matchId=b',
        `/ws?matchId=${oversized}`,
      ]) {
        const res = parseUpgradeRequest(badUrl);
        assert.equal(res.ok, false);
        assert.equal(res.status, 400);
      }
    });

    it('rejects negative, decimal, non-numeric, duplicated, and unsafe since values with 400', () => {
      const unsafe = String(Number.MAX_SAFE_INTEGER) + '9';
      for (const badUrl of [
        '/ws?matchId=demo&since=-1',
        '/ws?matchId=demo&since=1.5',
        '/ws?matchId=demo&since=abc',
        '/ws?matchId=demo&since=NaN',
        '/ws?matchId=demo&since=1e3',
        '/ws?matchId=demo&since=+5',
        '/ws?matchId=demo&since=',
        '/ws?matchId=demo&since=1&since=2',
        `/ws?matchId=demo&since=${unsafe}`,
      ]) {
        const res = parseUpgradeRequest(badUrl);
        assert.equal(res.ok, false);
        assert.equal(res.status, 400);
      }
    });
  });

  describe('isAllowedOrigin', () => {
    it('allows requests with no Origin header and allowlisted origins, rejects others', () => {
      const allowed = ['http://localhost:5173', 'https://krikbuzz.example.com'];
      assert.equal(isAllowedOrigin(undefined, allowed), true);
      assert.equal(isAllowedOrigin('', allowed), true);
      assert.equal(isAllowedOrigin('http://localhost:5173', allowed), true);
      assert.equal(isAllowedOrigin('https://krikbuzz.example.com', allowed), true);
      assert.equal(isAllowedOrigin('https://evil.example.com', allowed), false);
    });
  });

  describe('buildBallMessage', () => {
    it('builds the exact approved envelope { type, matchId, seq, ball, score }', () => {
      const ball = { id: 'b1', match_id: 'demo', seq: 12, event_type: 'FOUR', runs: 4, extras: 0, total_runs: 4 };
      const score = { total_runs: 42, wickets: 1, overs: '5.2' };

      const msg = buildBallMessage({ matchId: 'demo', ball, score });
      assert.deepEqual(msg, {
        type: 'ball',
        matchId: 'demo',
        seq: 12,
        ball,
        score,
      });
      assert.deepEqual(Object.keys(msg).sort(), ['ball', 'matchId', 'score', 'seq', 'type']);
    });

    it('defaults score to {} when omitted and rejects invalid matchId or ball.seq', () => {
      const msg = buildBallMessage({ matchId: 'demo', ball: { seq: 1 } });
      assert.deepEqual(msg.score, {});

      assert.throws(() => buildBallMessage({ matchId: '', ball: { seq: 1 } }), /matchId/);
      assert.throws(() => buildBallMessage({ matchId: 'demo', ball: {} }), /seq/);
    });
  });
});
