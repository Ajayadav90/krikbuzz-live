import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toDisplayOverNumber, serializeFanMatchContext } from '../../src/ai/overPresentation.js';
import { createMockAssistantProvider } from '../../src/ai/mockAssistantProvider.js';
import { createGeminiAssistantProvider } from '../../src/ai/geminiAssistantProvider.js';
import { buildMatchContext, buildInningsSummaryContext } from '../../src/ai/matchContext.js';
import { buildGroundedAnswer } from '../../src/ai/groundedAnswers.js';
import { createAiAssistantService } from '../../src/services/aiAssistantService.js';
import { buildAssistantUserPrompt } from '../../src/ai/assistantPolicy.js';
import { buildInningsSummaryPrompt } from '../../src/ai/inningsSummaryPolicy.js';
import { computeScore } from '../../src/domain/cricketRules.js';

const logger = { error() {} };

// Reproduce the user's scoreboard: 15 completed overs and 4 legal balls
// of the 16th. The 18-run maximum is the third over, not the second.
function reportedState() {
  const plans = [
    [6,0,0,0,0,'W'], [6,6,4,1,0,0], [6,6,6,0,0,0],
    [6,1,0,0,0,'W'], [6,6,0,0,0,0], [6,1,0,0,0,'W'],
    [6,3,0,0,0,'W'], [6,6,1,0,0,0], [6,1,0,0,0,'W'],
    [6,4,0,0,0,0], [6,3,0,0,0,0], [6,6,2,0,0,'W'],
    [6,2,0,0,0,0], [6,6,2,0,0,0], [6,6,0,0,0,0],
    [6,4,1,'W'],
  ];
  const balls = [];
  plans.forEach((deliveries, over_number) => deliveries.forEach((outcome, i) => {
    const runs = outcome === 'W' ? 0 : outcome;
    const event_type = outcome === 'W' ? 'WICKET' : runs === 6 ? 'SIX' : runs === 4 ? 'FOUR' : runs === 0 ? 'DOT' : 'RUN';
    balls.push({ match_id:'demo', seq:balls.length + 1, innings:1, over_number,
      ball_number:i+1, event_type, runs, extras:0, total_runs:runs });
  }));
  return { match:{ id:'demo',title:'Krikbuzz Demo Match',status:'live',max_overs:20 }, balls,
    score:computeScore(balls,20) };
}

test('reported screenshot: highest scoring over is Over 3 with 18 runs in both providers', async () => {
  const state = reportedState();
  const context = buildMatchContext(state);
  assert.equal(context.notable_overs.highest_scoring_over.over_number,2);
  assert.equal(context.notable_overs.highest_scoring_over.total_runs,18);
  assert.equal(context.over_totals[1].total_runs,17);
  assert.equal(context.score.overs,'15.4');
  const gemini = createGeminiAssistantProvider({
    apiKey:'test-only',logger,
    fetchFn:async()=>({ ok:true,json:async()=>({ candidates:[{ content:{ parts:[{ text:'HIGHEST_OVER' }] } }] }) }),
  });
  for (const assistantProvider of [createMockAssistantProvider(),gemini]) {
    const service = createAiAssistantService({ matchService:{ getMatchState:async()=>state },assistantProvider,logger });
    assert.equal(await service.askQuestion({
      matchId:'demo',question:'Which over was the highest-scoring so far?',clientIp:'127.0.0.1',
    }), 'The highest-scoring over is innings 1 over 3 with 18 runs.');
  }
});

test('lowest, wickets, latest over and summary use the same one-based labels without changing overs notation', async () => {
  const state = reportedState();
  const context = buildMatchContext(state);
  assert.match(await buildGroundedAnswer(context,'LOWEST_OVER'),/innings 1 over 1 with 6 runs/);
  const wickets = await buildGroundedAnswer(context,'WICKETS');
  assert.match(wickets,/innings 1 over 1 \(1\)/);
  assert.match(wickets,/innings 1 over 16 \(1\)/);
  assert.doesNotMatch(wickets,/over 0\b/);
  assert.equal(await buildGroundedAnswer(context,'LAST_OVER'),'Innings 1, over 16: 11 runs and 1 wicket recorded so far.');
  const summaryContext = buildInningsSummaryContext(state,1);
  const summary = await createMockAssistantProvider().summarizeInnings({ context:summaryContext });
  assert.match(summary,/highest-scoring over is over 3 \(18 runs\)/);
  assert.match(summary,/lowest-scoring completed over is over 1 \(6 runs\)/);
  assert.match(summary,/Wickets fell in overs 1, 4, 6, 7, 9, 12, 16/);
  assert.match(summary,/15\.4 overs/);
  assert.doesNotMatch(summary,/over 0\b/);
  // Original facts/indices remain available to match and scoring services.
  assert.equal(summaryContext.notable_overs.highest_scoring_over.over_number,2);
});

test('over numbering restarts independently in innings 2, including wicket clusters',async()=>{
  const provider = createMockAssistantProvider();
  const context = {
    match:{title:'Demo',status:'live'},
    innings_status:'in_progress',
    innings:{innings:2,total_deliveries:4,total_runs:4,wickets:2,overs:'0.4',run_rate:6,runs:4,extras:0},
    notable_overs:{
      highest_scoring_over:{innings:2,over_number:0,total_runs:4},
      wicket_clusters:[{innings:2,over_number:0,wickets:2}],
    },
  };
  const summary = await provider.summarizeInnings({context});
  assert.match(summary,/Innings 2/);
  assert.match(summary,/over 1 \(4 runs\)/);
  assert.match(summary,/over 1 \(2 wickets\)/);
  assert.match(summary,/0\.4 overs/);
});

test('both prose prompts receive one-based over ordinals without mutating contexts or changing legal-ball notation',()=>{
  const state = reportedState();
  const context = buildMatchContext(state);
  const summary = buildInningsSummaryContext(state,1);
  const original = structuredClone(context);
  const serialized = JSON.parse(serializeFanMatchContext(context));
  assert.equal(serialized.notable_overs.highest_scoring_over.over_number,3);
  assert.equal(serialized.over_totals[0].over_number,1);
  assert.equal(serialized.recent_balls.at(-1).over_number,16);
  assert.equal(serialized.recent_balls.at(-1).ball_number,4);
  assert.equal(serialized.score.overs,'15.4');
  assert.equal(serialized.score.current_over,16);
  assert.equal(serialized.score.current_ball,5);
  assert.deepEqual(context,original);
  const askPrompt = buildAssistantUserPrompt({context,question:'Which over?'});
  const summaryPrompt = buildInningsSummaryPrompt({context:summary});
  for (const [prompt,tag] of [[askPrompt,'MATCH_DATA'],[summaryPrompt,'INNINGS_DATA']]) {
    const data = JSON.parse(prompt.split('<'+tag+'>\n')[1].split('\n</'+tag+'>')[0]);
    assert.equal(data.notable_overs.highest_scoring_over.over_number,3);
    assert.equal(data.notable_overs.lowest_scoring_completed_over.over_number,1);
  }
  assert.equal(toDisplayOverNumber(0),1);
  assert.equal(toDisplayOverNumber(19),20);
  assert.equal(toDisplayOverNumber(null),null);
  assert.equal(toDisplayOverNumber(-1),null);
});
