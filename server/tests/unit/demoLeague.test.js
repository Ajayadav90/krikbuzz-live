import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDemoPresentation, buildDemoResult, DEMO_FIXTURE_COUNT, getDemoFixture } from '../../src/domain/demoLeague.js';
import { createMatchService } from '../../src/services/matchService.js';
import { createBallSimulator } from '../../src/services/ballSimulator.js';
import { computeScore, getNextDeliveryPosition } from '../../src/domain/cricketRules.js';
import { buildMatchContext } from '../../src/ai/matchContext.js';
import { buildGroundedAnswer } from '../../src/ai/groundedAnswers.js';

const innings = (runs, wickets, legal) => ({
  total_runs: runs, wickets, legal_balls: legal, total_deliveries: legal,
  overs: `${Math.floor(legal / 6)}.${legal % 6}`,
});
const score = (first, second, seq = 240) => ({ max_overs:20, last_seq:seq, innings:{1:first,2:second} });
const fixture = getDemoFixture(1);

test('fixture schedule contains different matches, with original identities at index zero', () => {
  const pairs = Array.from({length:DEMO_FIXTURE_COUNT}, (_,i) => getDemoFixture(i).map(team=>team.name).join(' vs '));
  assert.equal(new Set(pairs).size, DEMO_FIXTURE_COUNT);
  assert.match(pairs[0], /Hyderabad Hawks vs Mumbai Blazers/);
  assert.match(pairs[1], /Chennai Kingsmen vs Delhi Falcons/);
  assert.match(pairs[2], /Bengaluru Titans vs Kolkata Knightsmen/);
});

test('result uses authoritative previous fixture and exposes final scores; never calls active innings a result', () => {
  const first = innings(168,6,120);
  assert.equal(buildDemoResult(7,score(first,innings(128,4,100)),fixture),null);
  const win = buildDemoResult(7,score(first,innings(169,4,100)),fixture);
  assert.equal(win.text,'Delhi Falcons won by 6 wickets.');
  assert.equal(win.teams[0].runs,168);
  assert.equal(win.teams[1].runs,169);
  assert.equal(buildDemoResult(7,score(first,innings(160,4,120)),fixture).text,'Chennai Kingsmen won by 8 runs.');
  assert.equal(buildDemoResult(7,score(first,innings(168,4,120)),fixture).text,'Match tied.');
  assert.equal(buildDemoResult(7,score(first,innings(155,10,100)),fixture).text,'Chennai Kingsmen won by 13 runs.');
});

function append(balls, round, index, event, runs = 0, extras = 0, seqOffset = 0) {
  const position = getNextDeliveryPosition(balls,20);
  // getNextDeliveryPosition increments an existing global seq; offset only the first ball.
  balls.push({ ...position, seq: balls.length ? position.seq : position.seq + seqOffset, round_number:round,
    fixture_index:index, max_overs:20, match_id:'demo', event_type:event, runs, extras, total_runs:runs+extras });
}

test('bootstrap and replay recover completed result with historical fixture without resetting sequence', async () => {
  const old = [];
  for (let i=0;i<10;i++) append(old,6,0,'WICKET');
  append(old,6,0,'RUN',1);
  const current = [];
  append(current,7,1,'DOT',0,0,11);
  const queries = {
    findMatchById: async()=>({id:'demo',title:'Demo',round_number:7,fixture_index:1,max_overs:20,status:'live'}),
    getRoundBalls: async(_id,round)=>round===6?old:current,
    getReplayWindow: async()=>[...old,...current],
  };
  const service = createMatchService({matchQueries:queries});
  const state = await service.getMatchState('demo',{includePreviousResult:true});
  assert.equal(state.previousResult.text,'Mumbai Blazers won by 10 wickets.');
  assert.equal(state.previousResult.roundNumber,6);
  assert.equal(state.score.fixture[0].name,'Chennai Kingsmen');
  assert.equal(state.lastSeq,12);
  const replay = await service.getReplayBallsAfterSeq('demo',10);
  assert.deepEqual(replay.map(entry=>entry.ball.seq),[11,12]);
  assert.equal(replay[0].score.result.text,'Mumbai Blazers won by 10 wickets.');
  assert.equal(replay[1].score.fixture[0].name,'Chennai Kingsmen');
  assert.equal(replay[1].score.result,undefined);
  const context = buildMatchContext(state);
  assert.match(await buildGroundedAnswer(context,'TEAMS'), /Chennai Kingsmen and Delhi Falcons/);
});

test('simulator broadcasts result and next fixture at rollover, then keeps delivering', async () => {
  const events = [];
  let count=0;
  let simulator;
  let resolveNext;
  const next = new Promise(resolve=>{resolveNext=resolve;});
  const finalScore = addDemoPresentation(score(innings(20,10,30),innings(21,1,15),45),
    {matchId:'demo',roundNumber:6,fixtureIndex:0});
  simulator = createBallSimulator({
    intervalMs:5, loopMatchId:'demo', rng:()=>0,
    matchService:{
      getMatchState:async()=>({match:{status:'live'},score:{innings:{1:{wickets:0}}}}),
      recordBall:async()=>{
        count++;
        if(count===1) return {ball:{seq:45},score:finalScore};
        resolveNext();
        return {ball:{seq:46},score:{innings:{1:{wickets:0}}}};
      },
      restartDemoRound:async()=>({round_number:7,fixture_index:1}),
    },
    onRoundStarted:e=>events.push(e),
  });
  simulator.start('demo');
  try {
    let timeout;
    try {
      await Promise.race([next,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('no next ball')),1000);})]);
    } finally { clearTimeout(timeout); }
    assert.equal(events.length,1);
    assert.equal(events[0].previousResult.text,'Mumbai Blazers won by 9 wickets.');
    assert.equal(events[0].fixture[0].name,'Chennai Kingsmen');
    assert.equal(events[0].lastSeq,45);
    assert(count>=2);
  } finally { await simulator.stopAll(); }
});
