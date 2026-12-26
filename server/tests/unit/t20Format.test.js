import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeScore, computeScoreSnapshots, deriveMatchInningsState, getNextDeliveryPosition } from '../../src/domain/cricketRules.js';
import { buildMatchContext, buildInningsSummaryContext } from '../../src/ai/matchContext.js';
import { buildGroundedAnswer } from '../../src/ai/groundedAnswers.js';
import { createMockAssistantProvider } from '../../src/ai/mockAssistantProvider.js';

function add(balls, event = 'DOT', runs = 0, extras = 0, maxOvers = 20) {
  const position = getNextDeliveryPosition(balls, maxOvers);
  assert(position, 'delivery must be eligible');
  balls.push({ ...position, event_type: event, runs, extras, total_runs: runs + extras, max_overs: maxOvers });
}
function firstInnings() {
  const balls = [];
  for (let i = 0; i < 119; i++) add(balls, i < 100 ? 'RUN' : 'DOT', i < 100 ? 1 : 0);
  return balls;
}

test('T20 closes after 120 legal deliveries, not 120 physical deliveries; no 21st-over prediction', () => {
  const balls = firstInnings();
  add(balls, 'WIDE', 0, 1);
  add(balls, 'NO_BALL', 0, 1);
  let state = deriveMatchInningsState(balls);
  assert.equal(state.inn1.legalBalls, 119);
  assert.equal(state.nextEligibleOver, null);
  assert.equal(state.phase, 'INNINGS_1');
  assert.equal(getNextDeliveryPosition(balls).ball_number, 6);
  add(balls);
  state = deriveMatchInningsState(balls);
  assert.equal(state.phase, 'INNINGS_BREAK');
  assert.equal(state.target, 103);
  assert.equal(state.nextEligibleOver, 0);
  assert.equal(state.inn1.deliveries, 122);
  assert.equal(computeScore(balls).innings[1].overs, '20.0');
  assert.deepEqual(getNextDeliveryPosition(balls), { seq: 123, innings: 2, over_number: 0, ball_number: 1 });
  add(balls, 'FOUR', 4);
  const snapshots = computeScoreSnapshots(balls, 120);
  assert.deepEqual(snapshots.map(({ball}) => ball.seq), [121,122,123]);
  assert(snapshots.every(({score}) => score.max_overs === 20));
  assert.equal(snapshots.at(-1).score.innings[2].total_runs, 4);
});

test('T20 ends the chase at its legal-ball cap and correctly distinguishes tie and target reached', () => {
  const first = firstInnings();
  add(first);
  for (const secondRuns of [99, 100, 101]) {
    const balls = [...first];
    for (let j = 0; j < 119; j++) add(balls, j < secondRuns - 1 ? 'RUN' : 'DOT', j < secondRuns - 1 ? 1 : 0);
    assert.equal(deriveMatchInningsState(balls).nextEligibleOver, null);
    add(balls, 'RUN', 1);
    const state = deriveMatchInningsState(balls);
    assert.equal(state.isMatchComplete, true);
    assert.equal(state.completionReason, secondRuns === 101 ? 'target_reached' : 'overs_exhausted');
    assert.equal(state.inn2.runs, secondRuns);
    assert.equal(getNextDeliveryPosition(balls), null);
  }
});

test('all out and an early chase remain terminal even before 20 overs', () => {
  const balls = [];
  for (let i = 0; i < 10; i++) add(balls, 'WICKET');
  assert.equal(deriveMatchInningsState(balls).phase, 'INNINGS_BREAK');
  add(balls, 'WIDE', 0, 1);
  assert.equal(deriveMatchInningsState(balls).completionReason, 'target_reached');
  assert.equal(getNextDeliveryPosition(balls), null);
});

test('historical uncapped deliveries are never retroactively capped', () => {
  const balls = [];
  for (let i = 0; i < 125; i++) add(balls, 'DOT', 0, 0, null);
  assert.equal(deriveMatchInningsState(balls).phase, 'INNINGS_1');
  assert.equal(getNextDeliveryPosition(balls).over_number, 20);
  assert.equal(computeScore(balls).max_overs, undefined);
  assert.equal(computeScoreSnapshots(balls, 124)[0].score.max_overs, undefined);
});

test('AI format, remaining balls and required rate use recorded T20 context; first innings summary closes at 20 overs', async () => {
  const balls = firstInnings();
  add(balls);
  const match = { id: 'demo', title: 'Demo', status: 'live', max_overs: 20 };
  let context = buildMatchContext({ match, balls });
  assert.equal(context.match_state.balls_remaining, 120);
  assert.match(await buildGroundedAnswer(context, 'FORMAT'), /T20/);
  assert.equal(buildInningsSummaryContext({ match, balls }, 1).innings_status, 'completed');
  for (let i = 0; i < 60; i++) add(balls, 'RUN', 1);
  context = buildMatchContext({ match, balls });
  assert.equal(context.match_state.balls_remaining, 60);
  assert.equal(context.match_state.required_run_rate, 4.1);
  assert.match(await buildGroundedAnswer(context, 'BALLS_REMAINING'), /60 legal balls/);
  assert.match(await buildGroundedAnswer(context, 'REQUIRED_RATE'), /4\.10/);
  const mock = createMockAssistantProvider();
  assert.match(await mock.answerQuestion({ context, question: 'hey what type of match is this' }), /T20/);
  assert.match(await mock.answerQuestion({ context, question: 'how many balls are left?' }), /60 legal balls/);
  assert.match(await buildGroundedAnswer(context, 'UNKNOWN'), /not recorded/);
});
