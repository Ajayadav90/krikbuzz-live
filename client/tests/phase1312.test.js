import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getInningsViewModel, getNextEligibleTarget } from '../src/lib/matchState.js';
import { getMatchPresentation } from '../src/lib/matchPresentation.js';

function innings(runs, wickets, legal) {
  return { total_runs: runs, wickets, legal_balls: legal, total_deliveries: legal,
    overs: `${Math.floor(legal/6)}.${legal%6}`, run_rate: 8, extras: 2 };
}
const score = (first, second, current = 2) => ({
  max_overs: 20, current_innings: current, innings: {1:first, 2:second}
});
const target = (s, innings, over) => getNextEligibleTarget({
  status: 'connected', score: s, balls: [{innings, over_number: over}]
});

test('T20 chase UI uses actual legal deliveries for remaining balls and required rate', () => {
  const view = getMatchPresentation('demo', score(innings(168,6,120), innings(124,4,90)));
  assert.equal(view.context, 'Mumbai Blazers need 45 runs off 30 balls.');
  assert.equal(view.ballsRemaining, 30);
  assert.equal(view.requiredRate, 9);
  assert.equal(view.target, 169);
});
test('first innings at 20 overs transitions to chase, without presenting over 21', () => {
  const s = score(innings(168,6,119), innings(0,0,0), 1);
  assert.equal(target(s, 1, 19), null);
  const finished = score(innings(168,6,120), innings(0,0,0), 1);
  assert.deepEqual(target(finished, 1, 19), {innings:2,over:0});
  assert.equal(getMatchPresentation('demo', finished).context, 'Mumbai Blazers to chase 169 in 20 overs.');
  assert.equal(getInningsViewModel(finished).isInningsBreak, true);
});
test('second innings over limit gives win by runs or tie and closes predictions', () => {
  const first = innings(168,6,120);
  const lose = score(first, innings(160,4,120));
  assert.equal(getInningsViewModel(lose).completionReason, 'overs_exhausted');
  assert.equal(getMatchPresentation('demo',lose).context,'Hyderabad Hawks win by 8 runs.');
  assert.equal(target(lose,2,19),null);
  assert.equal(getMatchPresentation('demo',score(first,innings(168,3,120))).context,'Match tied.');
  assert.equal(getMatchPresentation('demo',score(first,innings(169,3,110))).context,'Mumbai Blazers win by 7 wickets.');
});
test('older score snapshots remain uncapped rather than claiming T20', () => {
  const legacy = score(innings(168,6,125),innings(0,0,0),1);
  delete legacy.max_overs;
  assert.equal(getMatchPresentation('demo',legacy).maxOvers,null);
  assert.deepEqual(target(legacy,1,20),{innings:1,over:21});
});
