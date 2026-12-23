import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeScore } from '../../src/domain/cricketRules.js';
import { RECENT_BALLS_LIMIT, buildMatchContext } from '../../src/ai/matchContext.js';

function makeBallsFromEvents(events) {
  let seq = 1;
  let over = 0;
  let ballInOver = 1;

  return events.map((ev) => {
    const ball = {
      id: `b-${seq}`,
      match_id: 'demo',
      seq,
      innings: ev.innings ?? 1,
      over_number: ev.over_number ?? over,
      ball_number: ev.ball_number ?? ballInOver,
      runs: ev.runs ?? 0,
      extras: ev.extras ?? 0,
      total_runs: (ev.runs ?? 0) + (ev.extras ?? 0),
      event_type: ev.event_type,
      commentary: ev.commentary ?? `Ball ${seq}`,
    };

    seq += 1;
    if (ev.event_type !== 'WIDE' && ev.event_type !== 'NO_BALL') {
      if (ballInOver === 6) {
        over += 1;
        ballInOver = 1;
      } else {
        ballInOver += 1;
      }
    }
    return ball;
  });
}

describe('buildMatchContext', () => {
  it('computes exact event counts over full history while capping recent_balls to 24 and omitting ordered_balls', () => {
    const events = [
      // Over 0 (12 runs, 1 wicket, complete) — older than recent 24 window!
      { event_type: 'SIX', runs: 6 },
      { event_type: 'FOUR', runs: 4 },
      { event_type: 'WICKET', runs: 0 },
      { event_type: 'RUN', runs: 1 },
      { event_type: 'WIDE', extras: 1 },
      { event_type: 'DOT', runs: 0 },
      { event_type: 'DOT', runs: 0 },
      // Over 1 (3 runs, complete — lowest completed over)
      { event_type: 'RUN', runs: 1 },
      { event_type: 'DOT', runs: 0 },
      { event_type: 'BYE', extras: 1 },
      { event_type: 'DOT', runs: 0 },
      { event_type: 'LEG_BYE', extras: 1 },
      { event_type: 'DOT', runs: 0 },
      // Over 2 (10 runs, complete)
      { event_type: 'FOUR', runs: 4 },
      { event_type: 'RUN', runs: 2 },
      { event_type: 'NO_BALL', runs: 1, extras: 1 },
      { event_type: 'DOT', runs: 0 },
      { event_type: 'RUN', runs: 2 },
      { event_type: 'DOT', runs: 0 },
      { event_type: 'DOT', runs: 0 },
      // Over 3 (12 runs, complete — ties highest; over 0 wins tie-break)
      { event_type: 'RUN', runs: 2 },
      { event_type: 'RUN', runs: 2 },
      { event_type: 'RUN', runs: 2 },
      { event_type: 'RUN', runs: 2 },
      { event_type: 'RUN', runs: 2 },
      { event_type: 'RUN', runs: 2 },
      // Over 4 (1 run, incomplete — must NOT become lowest_scoring_completed_over)
      { event_type: 'RUN', runs: 1 },
      { event_type: 'DOT', runs: 0 },
      { event_type: 'DOT', runs: 0 },
      { event_type: 'DOT', runs: 0 },
      { event_type: 'DOT', runs: 0 },
    ];
    // Total deliveries: 31 (> 24).
    const balls = makeBallsFromEvents(events);
    const score = computeScore(balls);
    const ctx = buildMatchContext({
      match: { id: 'demo', title: 'Krikbuzz Demo Match', status: 'live' },
      score,
      balls,
    });

    assert.deepEqual(ctx.match, {
      id: 'demo',
      title: 'Krikbuzz Demo Match',
      status: 'live',
    });
    assert.equal(Object.hasOwn(ctx, 'ordered_balls'), false);
    assert.equal(Object.hasOwn(ctx.score, 'ordered_balls'), false);
    assert.equal(Object.hasOwn(ctx.innings[1], 'overs_breakdown'), false);

    assert.equal(ctx.score.total_runs, score.total_runs);
    assert.equal(ctx.score.wickets, 1);
    assert.equal(ctx.score.total_deliveries, 31);
    assert.equal(ctx.innings[1].total_runs, score.total_runs);
    assert.equal(ctx.innings[2].total_deliveries, 0);

    // Recent window capped at 24 latest balls.
    assert.equal(RECENT_BALLS_LIMIT, 24);
    assert.equal(ctx.recent_balls.length, 24);
    assert.equal(ctx.recent_balls[0].seq, 8);
    assert.equal(ctx.recent_balls[23].seq, 31);

    // Full-history event counts include early SIX, FOUR, WICKET, WIDE from seq 1..7.
    assert.deepEqual(ctx.event_counts, {
      DOT: 12,
      RUN: 11,
      FOUR: 2,
      SIX: 1,
      WICKET: 1,
      WIDE: 1,
      NO_BALL: 1,
      BYE: 1,
      LEG_BYE: 1,
    });

    // Notable overs
    assert.equal(ctx.notable_overs.highest_scoring_over.over_number, 0);
    assert.equal(ctx.notable_overs.highest_scoring_over.total_runs, 12);
    assert.equal(ctx.notable_overs.lowest_scoring_completed_over.over_number, 1);
    assert.equal(ctx.notable_overs.lowest_scoring_completed_over.total_runs, 3);
    assert.deepEqual(ctx.notable_overs.wicket_overs, [
      {
        innings: 1,
        over_number: 0,
        wickets: 1,
        total_runs: 12,
        legal_balls: 6,
        is_complete: true,
      },
    ]);
  });

  it('produces identical deterministic output regardless of input ball order', () => {
    const balls = makeBallsFromEvents([
      { event_type: 'FOUR', runs: 4 },
      { event_type: 'WICKET', runs: 0 },
      { event_type: 'RUN', runs: 2 },
      { event_type: 'WIDE', extras: 1 },
    ]);
    const match = { id: 'demo', title: 'Demo', status: 'live' };

    const a = buildMatchContext({ match, balls });
    const b = buildMatchContext({ match, balls: [...balls].reverse() });

    assert.equal(JSON.stringify(a), JSON.stringify(b));
  });

  it('handles an empty match (0 deliveries) safely', () => {
    const ctx = buildMatchContext({
      match: { id: 'empty', title: 'Upcoming Match', status: 'scheduled' },
      score: computeScore([]),
      balls: [],
    });

    assert.equal(ctx.score.total_deliveries, 0);
    assert.equal(ctx.score.total_runs, 0);
    assert.equal(ctx.score.overs, '0.0');
    assert.equal(ctx.score.run_rate, 0);
    assert.deepEqual(ctx.over_totals, []);
    assert.deepEqual(ctx.recent_balls, []);
    assert.deepEqual(ctx.notable_overs, {
      highest_scoring_over: null,
      lowest_scoring_completed_over: null,
      wicket_overs: [],
    });
    assert.equal(ctx.event_counts.DOT, 0);
    assert.equal(ctx.event_counts.SIX, 0);
  });
});
