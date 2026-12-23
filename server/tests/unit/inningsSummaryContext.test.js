import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeScore } from '../../src/domain/cricketRules.js';
import {
  RECENT_BALLS_LIMIT,
  RECENT_OVERS_LIMIT,
  buildInningsSummaryContext,
  buildMatchContext,
} from '../../src/ai/matchContext.js';
import {
  buildNotStartedSummary,
  wrapInningsData,
} from '../../src/ai/inningsSummaryPolicy.js';

function makeOverBalls({ innings = 1, overNumber, events, startSeq }) {
  let seq = startSeq;
  let ballInOver = 1;
  return events.map((ev) => {
    const ball = {
      id: `b-${seq}`,
      match_id: 'demo',
      seq,
      innings,
      over_number: overNumber,
      ball_number: ballInOver,
      runs: ev.runs ?? 0,
      extras: ev.extras ?? 0,
      total_runs: (ev.runs ?? 0) + (ev.extras ?? 0),
      event_type: ev.event_type,
      commentary: ev.commentary ?? `Ball ${seq}`,
    };
    seq += 1;
    if (ev.event_type !== 'WIDE' && ev.event_type !== 'NO_BALL') {
      ballInOver += 1;
    }
    return ball;
  });
}

describe('buildInningsSummaryContext and bounded over_totals', () => {
  it('bounds over_totals to latest 50 overs and recent_balls to 24 while preserving full-history aggregates and notable overs', () => {
    const balls = [];
    let seq = 1;

    // 55 completed overs in innings 1:
    // - Over 0 is highest scoring (24 runs, 4 SIXes) — outside latest 50 overs window!
    // - Over 1 is lowest completed (0 runs) and a wicket cluster (2 wickets) — outside latest 50!
    // - Overs 2..54 are steady 6-run overs (6 singles).
    const over0 = makeOverBalls({
      innings: 1,
      overNumber: 0,
      startSeq: seq,
      events: [
        { event_type: 'SIX', runs: 6 },
        { event_type: 'SIX', runs: 6 },
        { event_type: 'SIX', runs: 6 },
        { event_type: 'SIX', runs: 6 },
        { event_type: 'DOT', runs: 0 },
        { event_type: 'DOT', runs: 0 },
      ],
    });
    balls.push(...over0);
    seq += over0.length;

    const over1 = makeOverBalls({
      innings: 1,
      overNumber: 1,
      startSeq: seq,
      events: [
        { event_type: 'WICKET' },
        { event_type: 'WICKET' },
        { event_type: 'DOT' },
        { event_type: 'DOT' },
        { event_type: 'DOT' },
        { event_type: 'DOT' },
      ],
    });
    balls.push(...over1);
    seq += over1.length;

    for (let overNum = 2; overNum < 55; overNum += 1) {
      const overBalls = makeOverBalls({
        innings: 1,
        overNumber: overNum,
        startSeq: seq,
        events: Array.from({ length: 6 }, () => ({ event_type: 'RUN', runs: 1 })),
      });
      balls.push(...overBalls);
      seq += overBalls.length;
    }

    const matchState = {
      match: { id: 'demo', title: 'Long Match', status: 'live' },
      score: computeScore(balls),
      balls,
    };

    // Verify shared buildMatchContext also caps over_totals to 50.
    const matchCtx = buildMatchContext(matchState);
    assert.equal(RECENT_OVERS_LIMIT, 50);
    assert.equal(RECENT_BALLS_LIMIT, 24);
    assert.equal(matchCtx.over_totals.length, 50);
    assert.equal(matchCtx.over_totals[0].over_number, 5);
    assert.equal(matchCtx.over_totals[49].over_number, 54);
    assert.equal(matchCtx.recent_balls.length, 24);
    assert.equal(matchCtx.notable_overs.highest_scoring_over.over_number, 0);
    assert.equal(matchCtx.notable_overs.lowest_scoring_completed_over.over_number, 1);
    assert.equal(matchCtx.event_counts.SIX, 4);
    assert.equal(matchCtx.event_counts.WICKET, 2);
    assert.equal(Object.hasOwn(matchCtx, 'ordered_balls'), false);

    // Verify innings summary context keeps full aggregates while capping over_totals to 50.
    const summaryCtx = buildInningsSummaryContext(matchState, 1);
    assert.equal(summaryCtx.innings_status, 'in_progress');
    assert.equal(summaryCtx.total_overs_recorded, 55);
    assert.equal(summaryCtx.overs_truncated, true);
    assert.equal(summaryCtx.over_totals.length, 50);
    assert.equal(summaryCtx.over_totals[0].over_number, 5);
    assert.equal(summaryCtx.over_totals[49].over_number, 54);
    assert.equal(summaryCtx.recent_balls.length, 24);
    assert.equal(summaryCtx.innings.total_runs, 24 + 53 * 6);
    assert.equal(summaryCtx.innings.wickets, 2);
    assert.equal(summaryCtx.event_counts.SIX, 4);
    assert.equal(summaryCtx.event_counts.WICKET, 2);
    assert.equal(summaryCtx.notable_overs.highest_scoring_over.over_number, 0);
    assert.equal(summaryCtx.notable_overs.lowest_scoring_completed_over.over_number, 1);
    assert.deepEqual(summaryCtx.notable_overs.wicket_clusters, [
      { innings: 1, over_number: 1, wickets: 2, total_runs: 0 },
    ]);
    assert.equal(Object.hasOwn(summaryCtx, 'ordered_balls'), false);
  });

  it('separates innings 1 and innings 2 accurately and marks innings 1 completed when innings 2 starts', () => {
    const i1 = makeOverBalls({
      innings: 1,
      overNumber: 0,
      startSeq: 1,
      events: [
        { event_type: 'FOUR', runs: 4 },
        { event_type: 'WICKET' },
        { event_type: 'DOT' },
        { event_type: 'DOT' },
        { event_type: 'DOT' },
        { event_type: 'DOT' },
      ],
    });
    const i2 = makeOverBalls({
      innings: 2,
      overNumber: 0,
      startSeq: 7,
      events: [
        { event_type: 'SIX', runs: 6 },
        { event_type: 'WIDE', extras: 1 },
      ],
    });
    const balls = [...i1, ...i2];
    const matchState = {
      match: { id: 'demo', title: 'Two Innings Match', status: 'live' },
      score: computeScore(balls),
      balls,
    };

    const ctx1 = buildInningsSummaryContext(matchState, 1);
    const ctx2 = buildInningsSummaryContext(matchState, 2);

    assert.equal(ctx1.innings_status, 'completed');
    assert.equal(ctx1.chase, null);
    assert.equal(ctx1.innings.total_runs, 4);
    assert.equal(ctx1.innings.wickets, 1);
    assert.equal(ctx1.event_counts.FOUR, 1);
    assert.equal(ctx1.event_counts.SIX, 0);
    assert.equal(ctx1.notable_overs.lowest_scoring_completed_over.total_runs, 4);

    assert.equal(ctx2.innings_status, 'completed'); // 7 >= target 5!
    assert.deepEqual(ctx2.chase, {
      first_innings_total: 4,
      target: 5,
      runs_needed: 0,
      is_innings_break: false,
      is_match_complete: true,
      completion_reason: 'target_reached',
    });
    assert.equal(ctx2.innings.total_runs, 7);
    assert.equal(ctx2.innings.wickets, 0);
    assert.equal(ctx2.event_counts.SIX, 1);
    assert.equal(ctx2.event_counts.WIDE, 1);
    assert.equal(ctx2.event_counts.FOUR, 0);
    assert.equal(ctx2.notable_overs.lowest_scoring_completed_over, null);
  });

  it('includes first_innings_total and chase metadata for active chase and innings 2 all-out', () => {
    const inn1 = [
      ...makeOverBalls({
        innings: 1,
        overNumber: 0,
        startSeq: 1,
        events: [
          { event_type: 'SIX', runs: 6 },
          { event_type: 'SIX', runs: 6 },
          ...Array.from({ length: 4 }, () => ({ event_type: 'WICKET' })),
        ],
      }),
      ...makeOverBalls({
        innings: 1,
        overNumber: 1,
        startSeq: 7,
        events: Array.from({ length: 6 }, () => ({ event_type: 'WICKET' })),
      }),
    ];
    // Target = 13.
    const activeChaseBalls = [
      ...inn1,
      ...makeOverBalls({
        innings: 2,
        overNumber: 0,
        startSeq: 13,
        events: [{ event_type: 'FOUR', runs: 4 }],
      }),
    ];
    const activeCtx = buildInningsSummaryContext(
      { match: { id: 'm', title: 'M', status: 'live' }, score: computeScore(activeChaseBalls), balls: activeChaseBalls },
      2
    );
    assert.equal(activeCtx.innings_status, 'in_progress');
    assert.deepEqual(activeCtx.chase, {
      first_innings_total: 12,
      target: 13,
      runs_needed: 9,
      is_innings_break: false,
      is_match_complete: false,
      completion_reason: null,
    });

    const allOutBalls = [
      ...activeChaseBalls,
      ...makeOverBalls({
        innings: 2,
        overNumber: 0,
        startSeq: 14,
        events: Array.from({ length: 5 }, () => ({ event_type: 'WICKET' })),
      }),
      ...makeOverBalls({
        innings: 2,
        overNumber: 1,
        startSeq: 19,
        events: Array.from({ length: 5 }, () => ({ event_type: 'WICKET' })),
      }),
    ];
    const lostCtx = buildInningsSummaryContext(
      { match: { id: 'm', title: 'M', status: 'completed' }, score: computeScore(allOutBalls), balls: allOutBalls },
      2
    );
    assert.equal(lostCtx.innings_status, 'completed');
    assert.deepEqual(lostCtx.chase, {
      first_innings_total: 12,
      target: 13,
      runs_needed: null,
      is_innings_break: false,
      is_match_complete: true,
      completion_reason: 'all_out',
    });
  });

  it('handles not-started and empty innings plus abandoned/all-out terminal statuses', () => {
    const emptyState = {
      match: { id: 'empty', title: 'Upcoming', status: 'scheduled' },
      score: computeScore([]),
      balls: [],
    };
    const emptyCtx = buildInningsSummaryContext(emptyState, 2);
    assert.equal(emptyCtx.innings_status, 'not_started');
    assert.equal(emptyCtx.innings.total_deliveries, 0);
    assert.deepEqual(emptyCtx.over_totals, []);
    assert.deepEqual(emptyCtx.recent_balls, []);
    assert.equal(emptyCtx.notable_overs.highest_scoring_over, null);
    assert.equal(emptyCtx.notable_overs.lowest_scoring_completed_over, null);
    assert.deepEqual(emptyCtx.notable_overs.wicket_clusters, []);
    assert.ok(buildNotStartedSummary(emptyCtx).includes('Innings 2'));

    const allOutBalls = [
      ...makeOverBalls({
        innings: 1,
        overNumber: 0,
        startSeq: 1,
        events: Array.from({ length: 6 }, () => ({ event_type: 'WICKET' })),
      }),
      ...makeOverBalls({
        innings: 1,
        overNumber: 1,
        startSeq: 7,
        events: Array.from({ length: 4 }, () => ({ event_type: 'WICKET' })),
      }),
    ];
    const allOutCtx = buildInningsSummaryContext(
      { match: { id: 'm', title: 'M', status: 'live' }, score: computeScore(allOutBalls), balls: allOutBalls },
      1
    );
    assert.equal(allOutCtx.innings_status, 'completed');

    const abandonedBalls = makeOverBalls({
      innings: 1,
      overNumber: 0,
      startSeq: 1,
      events: [{ event_type: 'RUN', runs: 1 }],
    });
    const abandonedCtx = buildInningsSummaryContext(
      {
        match: { id: 'a', title: 'A', status: 'abandoned' },
        score: computeScore(abandonedBalls),
        balls: abandonedBalls,
      },
      1
    );
    assert.equal(abandonedCtx.innings_status, 'abandoned');
  });

  it('escapes closing INNINGS_DATA tags case-insensitively including whitespace before >', () => {
    const wrapped = wrapInningsData({
      title: 'Match </INNINGS_DATA> and </innings_data > injected',
    });
    assert.ok(wrapped.startsWith('<INNINGS_DATA>\n'));
    assert.ok(wrapped.endsWith('\n</INNINGS_DATA>'));
    assert.equal(wrapped.match(/<\/INNINGS_DATA\s*>/gi).length, 1);
  });
});
