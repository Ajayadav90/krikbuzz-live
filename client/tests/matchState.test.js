import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getInningsViewModel,
  getNextEligibleTarget,
} from '../src/lib/matchState.js';

function makeScore({
  currentInnings = 1,
  inn1 = { total_runs: 0, wickets: 0, overs: '0.0', run_rate: 0, extras: 0, total_deliveries: 0 },
  inn2 = { total_runs: 0, wickets: 0, overs: '0.0', run_rate: 0, extras: 0, total_deliveries: 0 },
} = {}) {
  return {
    current_innings: currentInnings,
    total_runs: inn1.total_runs + inn2.total_runs,
    wickets: inn1.wickets + inn2.wickets,
    overs: inn2.total_deliveries > 0 ? inn2.overs : inn1.overs,
    run_rate: inn2.total_deliveries > 0 ? inn2.run_rate : inn1.run_rate,
    extras: inn1.extras + inn2.extras,
    innings: {
      1: { innings: 1, ...inn1 },
      2: { innings: 2, ...inn2 },
    },
  };
}

describe('getNextEligibleTarget', () => {
  it('offers innings 1 over 0 only when connected with zero deliveries', () => {
    assert.equal(getNextEligibleTarget({ status: 'connecting', score: null, balls: [] }), null);
    assert.deepEqual(
      getNextEligibleTarget({ status: 'connected', score: null, balls: [] }),
      { innings: 1, over: 0 }
    );
  });

  it('permits next over at 9 wickets in innings 1', () => {
    const score = makeScore({
      currentInnings: 1,
      inn1: { total_runs: 40, wickets: 9, overs: '1.3', run_rate: 26.67, extras: 2, total_deliveries: 9 },
    });
    assert.deepEqual(
      getNextEligibleTarget({
        status: 'connected',
        score,
        balls: [{ innings: 1, over_number: 1, ball_number: 3 }],
      }),
      { innings: 1, over: 2 }
    );
  });

  it('closes innings 1 and opens innings 2 over 0 during the innings break (10 wickets)', () => {
    const score = makeScore({
      currentInnings: 1,
      inn1: { total_runs: 120, wickets: 10, overs: '14.2', run_rate: 8.37, extras: 8, total_deliveries: 88 },
    });
    assert.deepEqual(
      getNextEligibleTarget({
        status: 'connected',
        score,
        balls: [{ innings: 1, over_number: 14, ball_number: 2 }],
      }),
      { innings: 2, over: 0 }
    );
  });

  it('offers exact next innings 2 over while chase remains open', () => {
    const score = makeScore({
      currentInnings: 2,
      inn1: { total_runs: 120, wickets: 10, overs: '14.2', run_rate: 8.37, extras: 8, total_deliveries: 88 },
      inn2: { total_runs: 35, wickets: 2, overs: '3.1', run_rate: 11.05, extras: 3, total_deliveries: 20 },
    });
    assert.deepEqual(
      getNextEligibleTarget({
        status: 'connected',
        score,
        balls: [{ innings: 2, over_number: 3, ball_number: 1 }],
      }),
      { innings: 2, over: 4 }
    );
  });

  it('closes predictions when innings 2 reaches 10 wickets or target', () => {
    const allOutScore = makeScore({
      currentInnings: 2,
      inn1: { total_runs: 120, wickets: 10, overs: '14.2', run_rate: 8.37, extras: 8, total_deliveries: 88 },
      inn2: { total_runs: 99, wickets: 10, overs: '12.4', run_rate: 7.82, extras: 4, total_deliveries: 76 },
    });
    assert.equal(
      getNextEligibleTarget({
        status: 'connected',
        score: allOutScore,
        balls: [{ innings: 2, over_number: 12, ball_number: 4 }],
      }),
      null
    );

    const chasedScore = makeScore({
      currentInnings: 2,
      inn1: { total_runs: 120, wickets: 10, overs: '14.2', run_rate: 8.37, extras: 8, total_deliveries: 88 },
      inn2: { total_runs: 121, wickets: 4, overs: '13.5', run_rate: 8.75, extras: 5, total_deliveries: 84 },
    });
    assert.equal(
      getNextEligibleTarget({
        status: 'connected',
        score: chasedScore,
        balls: [{ innings: 2, over_number: 13, ball_number: 5 }],
      }),
      null
    );
  });
});

describe('getInningsViewModel', () => {
  it('displays active innings own score (never combined totals) and innings 2 target', () => {
    assert.equal(getInningsViewModel(null), null);

    const inn1Score = makeScore({
      currentInnings: 1,
      inn1: { total_runs: 85, wickets: 3, overs: '9.4', run_rate: 8.79, extras: 6, total_deliveries: 60 },
    });
    const vm1 = getInningsViewModel(inn1Score);
    assert.equal(vm1.currentInnings, 1);
    assert.equal(vm1.activeScore.total_runs, 85);
    assert.equal(vm1.activeScore.wickets, 3);
    assert.equal(vm1.activeScore.extras, 6);
    assert.equal(vm1.isInningsBreak, false);
    assert.equal(vm1.target, null);
    assert.equal(vm1.isMatchComplete, false);

    const breakScore = makeScore({
      currentInnings: 1,
      inn1: { total_runs: 120, wickets: 10, overs: '14.2', run_rate: 8.37, extras: 8, total_deliveries: 88 },
    });
    const vmBreak = getInningsViewModel(breakScore);
    assert.equal(vmBreak.isInningsBreak, true);
    assert.equal(vmBreak.target, 121);
    assert.equal(vmBreak.isMatchComplete, false);

    const inn2Score = makeScore({
      currentInnings: 2,
      inn1: { total_runs: 120, wickets: 10, overs: '14.2', run_rate: 8.37, extras: 8, total_deliveries: 88 },
      inn2: { total_runs: 44, wickets: 2, overs: '4.3', run_rate: 9.78, extras: 3, total_deliveries: 28 },
    });
    const vm2 = getInningsViewModel(inn2Score);
    assert.equal(vm2.currentInnings, 2);
    // Must show innings 2 own stats, NOT combined 164/12 with 11 extras!
    assert.equal(vm2.activeScore.total_runs, 44);
    assert.equal(vm2.activeScore.wickets, 2);
    assert.equal(vm2.activeScore.overs, '4.3');
    assert.equal(vm2.activeScore.run_rate, 9.78);
    assert.equal(vm2.activeScore.extras, 3);
    assert.equal(vm2.target, 121);
    assert.equal(vm2.isInningsBreak, false);
    assert.equal(vm2.isMatchComplete, false);

    const wonScore = makeScore({
      currentInnings: 2,
      inn1: { total_runs: 120, wickets: 10, overs: '14.2', run_rate: 8.37, extras: 8, total_deliveries: 88 },
      inn2: { total_runs: 124, wickets: 4, overs: '13.5', run_rate: 8.96, extras: 5, total_deliveries: 84 },
    });
    const vmWon = getInningsViewModel(wonScore);
    assert.equal(vmWon.isMatchComplete, true);
    assert.equal(vmWon.completionReason, 'target_reached');
    assert.equal(vmWon.activeScore.total_runs, 124);

    const lostScore = makeScore({
      currentInnings: 2,
      inn1: { total_runs: 120, wickets: 10, overs: '14.2', run_rate: 8.37, extras: 8, total_deliveries: 88 },
      inn2: { total_runs: 95, wickets: 10, overs: '12.1', run_rate: 7.81, extras: 2, total_deliveries: 73 },
    });
    const vmLost = getInningsViewModel(lostScore);
    assert.equal(vmLost.isMatchComplete, true);
    assert.equal(vmLost.completionReason, 'all_out');
  });
});
