import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_EVENT_TYPES,
  BALLS_PER_OVER,
  EVENT_TYPES,
  MAX_WICKETS_PER_INNINGS,
  PREDICTION_BUCKETS,
  assertValidEventType,
  calculateRunRate,
  computeScore,
  computeScoreSnapshots,
  deriveMatchInningsState,
  formatOvers,
  getNextDeliveryPosition,
  getNextPosition,
  getPredictionBucket,
  isLegalDelivery,
  isWicket,
} from '../../src/domain/cricketRules.js';

function makeBall(overrides = {}) {
  const runs = overrides.runs ?? 0;
  const extras = overrides.extras ?? 0;
  return {
    seq: 1,
    innings: 1,
    over_number: 0,
    ball_number: 1,
    runs,
    extras,
    total_runs: overrides.total_runs ?? runs + extras,
    event_type: EVENT_TYPES.DOT,
    ...overrides,
  };
}

describe('cricketRules event types and predicates', () => {
  it('exports all 9 canonical event types', () => {
    assert.deepEqual(ALL_EVENT_TYPES, [
      'DOT',
      'RUN',
      'FOUR',
      'SIX',
      'WICKET',
      'WIDE',
      'NO_BALL',
      'BYE',
      'LEG_BYE',
    ]);
    assert.equal(BALLS_PER_OVER, 6);
  });

  it('classifies WIDE and NO_BALL as illegal and all other event types as legal', () => {
    assert.equal(isLegalDelivery(EVENT_TYPES.WIDE), false);
    assert.equal(isLegalDelivery(EVENT_TYPES.NO_BALL), false);

    for (const legalType of [
      EVENT_TYPES.DOT,
      EVENT_TYPES.RUN,
      EVENT_TYPES.FOUR,
      EVENT_TYPES.SIX,
      EVENT_TYPES.WICKET,
      EVENT_TYPES.BYE,
      EVENT_TYPES.LEG_BYE,
    ]) {
      assert.equal(isLegalDelivery(legalType), true, `${legalType} should be legal`);
    }
  });

  it('classifies only WICKET as a wicket event', () => {
    assert.equal(isWicket(EVENT_TYPES.WICKET), true);
    for (const type of ALL_EVENT_TYPES) {
      if (type !== EVENT_TYPES.WICKET) {
        assert.equal(isWicket(type), false, `${type} should not be a wicket`);
      }
    }
  });

  it('rejects invalid event types across validators and predicates', () => {
    for (const bad of ['UNKNOWN', 'wide', '', null, undefined, 42]) {
      assert.throws(() => assertValidEventType(bad), /Invalid event_type/);
      assert.throws(() => isLegalDelivery(bad), /Invalid event_type/);
      assert.throws(() => isWicket(bad), /Invalid event_type/);
    }
  });
});

describe('formatOvers, calculateRunRate, and getPredictionBucket', () => {
  it('formats legal ball counts into overs notation', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(1), '0.1');
    assert.equal(formatOvers(5), '0.5');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(14), '2.2');
    assert.throws(() => formatOvers(-1), /non-negative integer/);
    assert.throws(() => formatOvers(1.5), /non-negative integer/);
  });

  it('calculates run rate safely with zero legal balls (no NaN or Infinity)', () => {
    assert.equal(calculateRunRate(0, 0), 0);
    assert.equal(calculateRunRate(5, 0), 0);
    assert.equal(Number.isFinite(calculateRunRate(5, 0)), true);
    assert.equal(Number.isNaN(calculateRunRate(0, 0)), false);

    assert.equal(calculateRunRate(12, 6), 12);
    assert.equal(calculateRunRate(10, 12), 5);
    assert.equal(calculateRunRate(14, 10), 8.4);
    assert.equal(calculateRunRate(10, 3), 20);
    assert.equal(calculateRunRate(7, 4), 10.5);
    assert.equal(calculateRunRate(1, 3), 2);
    assert.equal(calculateRunRate(10, 7), 8.57);
  });

  it('maps over run totals to exact prediction bucket boundaries', () => {
    assert.equal(getPredictionBucket(0), PREDICTION_BUCKETS.LOW);
    assert.equal(getPredictionBucket(5), PREDICTION_BUCKETS.LOW);
    assert.equal(getPredictionBucket(6), PREDICTION_BUCKETS.MEDIUM);
    assert.equal(getPredictionBucket(10), PREDICTION_BUCKETS.MEDIUM);
    assert.equal(getPredictionBucket(11), PREDICTION_BUCKETS.HIGH);
    assert.equal(getPredictionBucket(36), PREDICTION_BUCKETS.HIGH);
    assert.throws(() => getPredictionBucket(-1), /non-negative integer/);
  });
});

describe('getNextPosition', () => {
  it('returns first delivery coordinates when lastBall is null or undefined', () => {
    assert.deepEqual(getNextPosition(null), {
      seq: 1,
      innings: 1,
      over_number: 0,
      ball_number: 1,
    });
    assert.deepEqual(getNextPosition(undefined), {
      seq: 1,
      innings: 1,
      over_number: 0,
      ball_number: 1,
    });
  });

  it('advances ball_number for legal balls 1..5 and rolls over after ball 6', () => {
    assert.deepEqual(
      getNextPosition(makeBall({ seq: 1, innings: 1, over_number: 0, ball_number: 1, event_type: 'DOT' })),
      { seq: 2, innings: 1, over_number: 0, ball_number: 2 }
    );
    assert.deepEqual(
      getNextPosition(makeBall({ seq: 5, innings: 1, over_number: 0, ball_number: 5, event_type: 'RUN', runs: 1 })),
      { seq: 6, innings: 1, over_number: 0, ball_number: 6 }
    );
    assert.deepEqual(
      getNextPosition(makeBall({ seq: 6, innings: 1, over_number: 0, ball_number: 6, event_type: 'SIX', runs: 6 })),
      { seq: 7, innings: 1, over_number: 1, ball_number: 1 }
    );
  });

  it('retains the same over_number and ball_number for WIDE and NO_BALL', () => {
    assert.deepEqual(
      getNextPosition(makeBall({ seq: 2, innings: 1, over_number: 0, ball_number: 2, event_type: 'WIDE', extras: 1 })),
      { seq: 3, innings: 1, over_number: 0, ball_number: 2 }
    );
    assert.deepEqual(
      getNextPosition(makeBall({ seq: 3, innings: 1, over_number: 0, ball_number: 2, event_type: 'NO_BALL', runs: 4, extras: 1 })),
      { seq: 4, innings: 1, over_number: 0, ball_number: 2 }
    );
    assert.deepEqual(
      getNextPosition(makeBall({ seq: 8, innings: 1, over_number: 0, ball_number: 6, event_type: 'WIDE', extras: 1 })),
      { seq: 9, innings: 1, over_number: 0, ball_number: 6 }
    );
  });

  it('keeps innings 1 for continuous demo innings and preserves innings 2 if supplied', () => {
    assert.deepEqual(
      getNextPosition(makeBall({ seq: 120, innings: 1, over_number: 19, ball_number: 6, event_type: 'WICKET' })),
      { seq: 121, innings: 1, over_number: 20, ball_number: 1 }
    );
    assert.deepEqual(
      getNextPosition(makeBall({ seq: 121, innings: 2, over_number: 0, ball_number: 1, event_type: 'FOUR', runs: 4 })),
      { seq: 122, innings: 2, over_number: 0, ball_number: 2 }
    );
  });

  it('rejects invalid lastBall values', () => {
    assert.throws(() => getNextPosition('invalid'), /object or null/);
    assert.throws(() => getNextPosition(makeBall({ seq: 0 })), /seq/);
    assert.throws(() => getNextPosition(makeBall({ innings: 3 })), /innings/);
    assert.throws(() => getNextPosition(makeBall({ over_number: -1 })), /over_number/);
    assert.throws(() => getNextPosition(makeBall({ ball_number: 7 })), /ball_number/);
    assert.throws(() => getNextPosition(makeBall({ event_type: 'BAD' })), /Invalid event_type/);
  });
});

describe('computeScore', () => {
  it('handles empty input cleanly without NaN or Infinity', () => {
    const score = computeScore([]);
    assert.equal(score.runs, 0);
    assert.equal(score.extras, 0);
    assert.equal(score.total_runs, 0);
    assert.equal(score.wickets, 0);
    assert.equal(score.legal_balls, 0);
    assert.equal(score.total_deliveries, 0);
    assert.equal(score.overs, '0.0');
    assert.equal(score.run_rate, 0);
    assert.equal(score.last_seq, 0);
    assert.equal(score.current_innings, 1);
    assert.equal(score.current_over, 0);
    assert.equal(score.current_ball, 1);
    assert.deepEqual(score.over_totals, []);
    assert.deepEqual(score.ordered_balls, []);
    assert.equal(score.innings[1].overs, '0.0');
    assert.equal(score.innings[2].overs, '0.0');
  });

  it('calculates runs, extras, wickets, legal balls, overs, and run rate across all event types', () => {
    const balls = [
      makeBall({ seq: 1, over_number: 0, ball_number: 1, event_type: 'DOT', runs: 0, extras: 0 }),
      makeBall({ seq: 2, over_number: 0, ball_number: 2, event_type: 'RUN', runs: 1, extras: 0 }),
      makeBall({ seq: 3, over_number: 0, ball_number: 3, event_type: 'WIDE', runs: 0, extras: 1 }),
      makeBall({ seq: 4, over_number: 0, ball_number: 3, event_type: 'NO_BALL', runs: 1, extras: 1 }),
      makeBall({ seq: 5, over_number: 0, ball_number: 3, event_type: 'FOUR', runs: 4, extras: 0 }),
      makeBall({ seq: 6, over_number: 0, ball_number: 4, event_type: 'SIX', runs: 6, extras: 0 }),
      makeBall({ seq: 7, over_number: 0, ball_number: 5, event_type: 'BYE', runs: 0, extras: 2 }),
      makeBall({ seq: 8, over_number: 0, ball_number: 6, event_type: 'WICKET', runs: 0, extras: 0 }),
      makeBall({ seq: 9, over_number: 1, ball_number: 1, event_type: 'LEG_BYE', runs: 0, extras: 1 }),
    ];

    const score = computeScore(balls);

    assert.equal(score.runs, 12); // 1 + 1 + 4 + 6
    assert.equal(score.extras, 5); // 1 + 1 + 2 + 1
    assert.equal(score.total_runs, 17);
    assert.equal(score.wickets, 1);
    assert.equal(score.legal_balls, 7); // 9 deliveries - 2 illegal
    assert.equal(score.total_deliveries, 9);
    assert.equal(score.overs, '1.1');
    assert.equal(score.run_rate, Number(((17 * 6) / 7).toFixed(2)));
    assert.equal(score.last_seq, 9);
    assert.equal(score.current_over, 1);
    assert.equal(score.current_ball, 2);

    assert.equal(score.over_totals.length, 2);
    assert.deepEqual(score.over_totals[0], {
      innings: 1,
      over_number: 0,
      runs: 12,
      extras: 4,
      total_runs: 16,
      wickets: 1,
      legal_balls: 6,
      total_deliveries: 8,
      is_complete: true,
      bucket: '11+',
    });
    assert.deepEqual(score.over_totals[1], {
      innings: 1,
      over_number: 1,
      runs: 0,
      extras: 1,
      total_runs: 1,
      wickets: 0,
      legal_balls: 1,
      total_deliveries: 1,
      is_complete: false,
      bucket: '0-5',
    });
  });

  it('handles only illegal deliveries with zero legal balls and finite run rate 0', () => {
    const score = computeScore([
      makeBall({ seq: 1, over_number: 0, ball_number: 1, event_type: 'WIDE', extras: 1 }),
      makeBall({ seq: 2, over_number: 0, ball_number: 1, event_type: 'NO_BALL', runs: 2, extras: 1 }),
    ]);

    assert.equal(score.total_runs, 4);
    assert.equal(score.legal_balls, 0);
    assert.equal(score.total_deliveries, 2);
    assert.equal(score.overs, '0.0');
    assert.equal(score.run_rate, 0);
    assert.equal(score.current_over, 0);
    assert.equal(score.current_ball, 1);
  });

  it('sorts unsorted balls chronologically by seq without mutating input', () => {
    const input = [
      makeBall({ seq: 3, over_number: 0, ball_number: 3, event_type: 'FOUR', runs: 4 }),
      makeBall({ seq: 1, over_number: 0, ball_number: 1, event_type: 'DOT' }),
      makeBall({ seq: 2, over_number: 0, ball_number: 2, event_type: 'RUN', runs: 2 }),
    ];

    const score = computeScore(input);

    assert.deepEqual(input.map((b) => b.seq), [3, 1, 2]);
    assert.deepEqual(score.ordered_balls.map((b) => b.seq), [1, 2, 3]);
    assert.equal(score.last_seq, 3);
    assert.equal(score.current_over, 0);
    assert.equal(score.current_ball, 4);
    assert.equal(score.total_runs, 6);
    assert.equal(score.over_totals[0].bucket, '6-10');
  });

  it('computes accurate per-innings breakdowns and over totals across innings 1 and 2', () => {
    const score = computeScore([
      makeBall({ seq: 1, innings: 1, over_number: 0, ball_number: 1, event_type: 'SIX', runs: 6 }),
      makeBall({ seq: 2, innings: 1, over_number: 0, ball_number: 2, event_type: 'WICKET' }),
      makeBall({ seq: 3, innings: 2, over_number: 0, ball_number: 1, event_type: 'FOUR', runs: 4 }),
      makeBall({ seq: 4, innings: 2, over_number: 0, ball_number: 2, event_type: 'RUN', runs: 3 }),
    ]);

    assert.equal(score.total_runs, 13);
    assert.equal(score.wickets, 1);
    assert.equal(score.legal_balls, 4);
    assert.equal(score.current_innings, 2);

    assert.equal(score.innings[1].total_runs, 6);
    assert.equal(score.innings[1].wickets, 1);
    assert.equal(score.innings[1].overs, '0.2');
    assert.equal(score.innings[1].run_rate, 18);
    assert.equal(score.innings[1].overs_breakdown[0].bucket, '6-10');

    assert.equal(score.innings[2].total_runs, 7);
    assert.equal(score.innings[2].wickets, 0);
    assert.equal(score.innings[2].overs, '0.2');
    assert.equal(score.innings[2].run_rate, 21);
    assert.equal(score.innings[2].overs_breakdown[0].bucket, '6-10');
  });

  it('rejects non-array input, duplicate seq, mismatched total_runs, and invalid event_type', () => {
    assert.throws(() => computeScore('not-an-array'), /array/);
    assert.throws(
      () => computeScore([makeBall({ seq: 1 }), makeBall({ seq: 1 })]),
      /Duplicate seq/
    );
    assert.throws(
      () => computeScore([makeBall({ seq: 1, runs: 2, extras: 1, total_runs: 5 })]),
      /total_runs/
    );
    assert.throws(
      () => computeScore([makeBall({ seq: 1, event_type: 'INVALID' })]),
      /Invalid event_type/
    );
  });
});

describe('computeScoreSnapshots', () => {
  it('matches computeScore() prefix-by-prefix while accounting for earlier wides, no-balls, and wickets', () => {
    const balls = [
      makeBall({ seq: 1, over_number: 0, ball_number: 1, event_type: 'WIDE', extras: 1 }),
      makeBall({ seq: 2, over_number: 0, ball_number: 1, event_type: 'NO_BALL', runs: 1, extras: 1 }),
      makeBall({ seq: 3, over_number: 0, ball_number: 1, event_type: 'WICKET' }),
      makeBall({ seq: 4, over_number: 0, ball_number: 2, event_type: 'FOUR', runs: 4 }),
      makeBall({ seq: 5, over_number: 0, ball_number: 3, event_type: 'SIX', runs: 6 }),
      makeBall({ seq: 6, over_number: 0, ball_number: 4, event_type: 'DOT' }),
    ];

    // Pass unsorted input to verify chronological sorting does not mutate caller array.
    const shuffled = [balls[4], balls[1], balls[5], balls[0], balls[3], balls[2]];
    const snapshots = computeScoreSnapshots(shuffled, 3);

    assert.equal(snapshots.length, 3);
    assert.deepEqual(snapshots.map((s) => s.ball.seq), [4, 5, 6]);

    for (let i = 0; i < snapshots.length; i += 1) {
      const targetSeq = snapshots[i].ball.seq;
      const expected = computeScore(balls.slice(0, targetSeq));
      const { ordered_balls: _omitted, ...expectedWithoutHistory } = expected;

      assert.deepEqual(snapshots[i].score, expectedWithoutHistory);
      assert.equal('ordered_balls' in snapshots[i].score, false);
    }

    // Confirm earlier snapshots were not mutated by later balls.
    assert.equal(snapshots[0].score.total_runs, 7);
    assert.equal(snapshots[0].score.wickets, 1);
    assert.equal(snapshots[0].score.overs, '0.2');
    assert.equal(snapshots[1].score.total_runs, 13);
    assert.equal(snapshots[1].score.overs, '0.3');
    assert.equal(snapshots[2].score.total_runs, 13);
    assert.equal(snapshots[2].score.overs, '0.4');
  });

  it('returns empty array on empty history or when sinceSeq covers all balls and validates sinceSeq', () => {
    const balls = [makeBall({ seq: 1, event_type: 'RUN', runs: 1 })];
    assert.deepEqual(computeScoreSnapshots([], 0), []);
    assert.deepEqual(computeScoreSnapshots(balls, 1), []);
    assert.deepEqual(computeScoreSnapshots(balls, 5), []);

    assert.throws(() => computeScoreSnapshots(balls, -1), /non-negative safe integer/);
    assert.throws(() => computeScoreSnapshots(balls, 1.5), /non-negative safe integer/);
  });
});

describe('deriveMatchInningsState & getNextDeliveryPosition', () => {
  it('handles NOT_STARTED, 9 wickets, innings break, innings 2 chase, and match completion', () => {
    assert.equal(MAX_WICKETS_PER_INNINGS, 10);

    const empty = deriveMatchInningsState([]);
    assert.equal(empty.phase, 'NOT_STARTED');
    assert.equal(empty.activeInnings, 1);
    assert.equal(empty.nextEligibleOver, 0);
    assert.equal(empty.isInningsBreak, false);
    assert.equal(empty.isMatchComplete, false);
    assert.deepEqual(getNextDeliveryPosition([]), {
      seq: 1,
      innings: 1,
      over_number: 0,
      ball_number: 1,
    });

    const nineWickets = Array.from({ length: 9 }, (_, i) =>
      makeBall({
        seq: i + 1,
        innings: 1,
        over_number: Math.floor(i / 6),
        ball_number: (i % 6) + 1,
        event_type: EVENT_TYPES.WICKET,
        runs: i === 0 ? 6 : 0,
      })
    );
    const s9 = deriveMatchInningsState(nineWickets);
    assert.equal(s9.phase, 'INNINGS_1');
    assert.equal(s9.activeInnings, 1);
    assert.equal(s9.nextEligibleOver, 2);
    assert.equal(s9.isInningsBreak, false);

    // 10th wicket enters INNINGS_BREAK without inserting a ball_number=0 row.
    const tenWickets = [
      ...nineWickets,
      makeBall({ seq: 10, innings: 1, over_number: 1, ball_number: 4, event_type: EVENT_TYPES.WICKET }),
    ];
    const s10 = deriveMatchInningsState(tenWickets);
    assert.equal(s10.phase, 'INNINGS_BREAK');
    assert.equal(s10.activeInnings, 2);
    assert.equal(s10.nextEligibleOver, 0);
    assert.equal(s10.isInningsBreak, true);
    assert.equal(s10.isMatchComplete, false);
    assert.equal(s10.target, 7); // 6 + 1
    assert.deepEqual(getNextDeliveryPosition(tenWickets), {
      seq: 11,
      innings: 2,
      over_number: 0,
      ball_number: 1,
    });

    // Innings 2 underway with wide extra (illegal ball retains ball_number=1).
    const inn2Wide = [
      ...tenWickets,
      makeBall({ seq: 11, innings: 2, over_number: 0, ball_number: 1, event_type: EVENT_TYPES.WIDE, extras: 1 }),
    ];
    const sI2 = deriveMatchInningsState(inn2Wide);
    assert.equal(sI2.phase, 'INNINGS_2');
    assert.equal(sI2.activeInnings, 2);
    assert.equal(sI2.nextEligibleOver, 1);
    assert.equal(sI2.target, 7);
    assert.equal(sI2.inn2.runs, 1);
    assert.deepEqual(getNextDeliveryPosition(inn2Wide), {
      seq: 12,
      innings: 2,
      over_number: 0,
      ball_number: 1,
    });

    // Chase target reached (1 + 6 = 7 >= 7).
    const chased = [
      ...inn2Wide,
      makeBall({ seq: 12, innings: 2, over_number: 0, ball_number: 1, event_type: EVENT_TYPES.SIX, runs: 6 }),
    ];
    const sChased = deriveMatchInningsState(chased);
    assert.equal(sChased.phase, 'COMPLETED');
    assert.equal(sChased.isMatchComplete, true);
    assert.equal(sChased.completionReason, 'target_reached');
    assert.equal(sChased.nextEligibleOver, null);
    assert.equal(getNextDeliveryPosition(chased), null);

    // Innings 2 all out below target.
    const inn2AllOut = [
      ...tenWickets,
      ...Array.from({ length: 10 }, (_, i) =>
        makeBall({
          seq: 11 + i,
          innings: 2,
          over_number: Math.floor(i / 6),
          ball_number: (i % 6) + 1,
          event_type: EVENT_TYPES.WICKET,
        })
      ),
    ];
    const sAllOut = deriveMatchInningsState(inn2AllOut);
    assert.equal(sAllOut.phase, 'COMPLETED');
    assert.equal(sAllOut.isMatchComplete, true);
    assert.equal(sAllOut.completionReason, 'all_out');
    assert.equal(sAllOut.nextEligibleOver, null);
    assert.equal(getNextDeliveryPosition(inn2AllOut), null);
  });
});
