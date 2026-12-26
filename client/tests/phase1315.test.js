import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRunEstimate, predictionDraftEntry, buildPredictionPayload, predictionOutcome, predictionAccuracy } from '../src/lib/predictionEntry.js';
import { getPredictionBucket } from '../../server/src/domain/cricketRules.js';
import { scorePrediction } from '../../server/src/services/predictionService.js';

test('manual estimates map to exactly the same official bucket boundaries as the server', () => {
  for (const runs of [0,1,5,6,7,10,11,20,36,100,999]) {
    assert.deepEqual(parseRunEstimate(String(runs)),{runs,bucket:getPredictionBucket(runs)});
  }
  for (const invalid of ['', ' ', '-1', '1.2', '1e2', '2,000', 'NaN', 'Infinity', '9007199254740992', 5, null]) {
    assert.equal(parseRunEstimate(invalid),null);
  }
  assert.deepEqual(parseRunEstimate('0'),{runs:0,bucket:'0-5'});
});

test('draft is specific to a match/innings/over and submits only the required API fields', () => {
  const draft={targetKey:'7:1:5',value:'8'};
  assert.deepEqual(predictionDraftEntry(draft,'7:1:5'),{runs:8,bucket:'6-10'});
  assert.deepEqual(buildPredictionPayload({innings:1,over:5},'7:1:5',draft),
    {innings:1,over:5,bucket:'6-10'});
  assert.equal(buildPredictionPayload({innings:1,over:6},'7:1:6',draft),null);
  assert.equal(buildPredictionPayload({innings:2,over:0},'7:2:0',draft),null);
  assert.equal(buildPredictionPayload({innings:1,over:5},'8:1:5',draft),null);
  assert.equal(buildPredictionPayload({innings:1,over:5},'7:1:5',{...draft,value:''}),null);
});

test('all nine contest score combinations remain 10/3/0; adjacent points do not count as correct', () => {
  const buckets=['0-5','6-10','11+'];
  const expected=[[10,3,0],[3,10,3],[0,3,10]];
  const rows=[];
  buckets.forEach((bucket,i)=>buckets.forEach((actual_bucket,j)=>{
    const points=scorePrediction(bucket,actual_bucket);
    assert.equal(points,expected[i][j]);
    const row={bucket,actual_bucket,points,scored_at:'test'};
    rows.push(row);
    assert.equal(predictionOutcome(row).kind, i===j?'correct':Math.abs(i-j)===1?'near':'miss');
  }));
  rows.push({bucket:'6-10',points:0,scored_at:null});
  assert.deepEqual(predictionAccuracy(rows),{correct:3,near:4,miss:2,pending:1,settled:0});
});

import { buildCombinedPredictionPayload, mergePredictionHistory } from '../src/lib/predictionEntry.js';

test('a unified draft binds runs and optional event to the same round and over', () => {
  const target = { innings:1, over:5 };
  const draft = { targetKey:'7:1:5', value:'12', event:'SIX' };
  assert.deepEqual(buildCombinedPredictionPayload(target, draft.targetKey, draft, 7),
    { innings:1, over:5, bucket:'11+', roundNumber:7, event:'SIX' });
  assert.equal(buildCombinedPredictionPayload(target, draft.targetKey, draft, 8), null);
  assert.equal(buildCombinedPredictionPayload({ innings:1, over:6 }, draft.targetKey, draft, 7), null);
  assert.equal(buildCombinedPredictionPayload(target, draft.targetKey, { ...draft, event:'INVALID' }, 7), null);
  assert.equal(buildCombinedPredictionPayload(target, draft.targetKey, { ...draft, event:null }, 7).event, null);
});

test('personal history merges one row per round/innings/over, including legacy event-only rows', () => {
  const run = { id:'r', round_number:2, innings:1, over_number:0 };
  const event = { id:'e', round_number:2, innings:1, over_number:0 };
  const eventOnly = { ...event, id:'e2', over_number:1 };
  const prior = { ...run, id:'r-old', round_number:1 };
  assert.deepEqual(mergePredictionHistory([run, prior], [event, eventOnly], 2), [
    { key:'2:1:0', innings:1, over_number:0, run, event },
    { key:'2:1:1', innings:1, over_number:1, run:null, event:eventOnly },
  ]);
});
