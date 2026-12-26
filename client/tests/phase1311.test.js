import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getMatchPresentation } from '../src/lib/matchPresentation.js';

function innings(runs, wickets, overs = '12.0', deliveries = 72) {
  return { total_runs: runs, wickets, overs, total_deliveries: deliveries, run_rate: 8, extras: 3 };
}
function match(first, second, current = 2) {
  return { current_innings: current, innings: { 1: first, 2: second } };
}
describe('Phase 13.1.1 match product presentation', () => {
  it('labels only the demo with fictional team identities and never preloads fabricated scores', () => {
    const demo = getMatchPresentation('demo', null);
    assert.equal(demo.isDemo, true);
    assert.equal(demo.innings[0].name, 'Hyderabad Hawks');
    assert.ok(demo.innings.every(row => row.data === null));
    assert.equal(demo.target, null);
    assert.equal(demo.complete, false);
    const other = getMatchPresentation('other', null);
    assert.equal(other.innings[0].name, 'First innings');
    assert.equal(other.isDemo, false);
  });
  it('keeps innings totals separate and derives the chase only from known scores', () => {
    const score = match(innings(168,10), innings(124,4));
    const view = getMatchPresentation('demo', score);
    assert.equal(view.innings[0].data.total_runs, 168);
    assert.equal(view.active.data.total_runs, 124);
    assert.equal(view.target, 169);
    assert.equal(view.context, 'Mumbai Blazers need 45 runs to win.');
    assert.equal(view.complete, false);
  });
  it('does not infer a target or result from a missing first innings', () => {
    const view = getMatchPresentation('demo', match(innings(0,0,'0.0',0), innings(124,4)));
    assert.equal(view.target, null);
    assert.equal(view.complete, false);
    assert.match(view.context, /target not yet known/);
  });
  it('reports innings break, chase result, all-out result and tie without invented stats', () => {
    const first = innings(168,10);
    assert.match(getMatchPresentation('demo', match(first, innings(0,0,'0.0',0),1)).context, /to chase 169/);
    assert.match(getMatchPresentation('demo', match(first, innings(169,4))).context, /win by 6 wickets/);
    assert.match(getMatchPresentation('demo', match(first, innings(155,10))).context, /win by 13 runs/);
    assert.equal(getMatchPresentation('demo', match(first, innings(168,10))).context, 'Match tied.');
  });
});
