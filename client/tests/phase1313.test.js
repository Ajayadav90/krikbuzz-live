import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptRoundTransition, selectLatestResult } from '../src/lib/liveRoundState.js';
import { reduceBallEvent } from '../src/hooks/useMatchSocket.js';
import { getMatchPresentation, getInningsLabel } from '../src/lib/matchPresentation.js';
import { getDemoFixture } from '../../server/src/domain/demoLeague.js';

const fixture = getDemoFixture(1);
const priorResult = {
  roundNumber:6, lastSeq:100, text:'Mumbai Blazers won by 6 wickets.',
  teams:[{name:'Hyderabad Hawks',short:'HYH',runs:168,wickets:6,overs:'20.0'},
    {name:'Mumbai Blazers',short:'MBZ',runs:169,wickets:4,overs:'17.0'}],
};
const preFinal = { lastSeq:99, roundNumber:6, score:null, balls:[], fixture:getDemoFixture(0), latestResult:null };
const final = { seq:100, ball:{seq:100,round_number:6}, score:{fixture:getDemoFixture(0),result:priorResult} };
const live = { seq:101, ball:{seq:101,round_number:7}, score:{fixture} };

test('final result survives immediate reset, fixture changes and next delivery',()=>{
  const withResult = reduceBallEvent(preFinal,final).state;
  assert.equal(withResult.latestResult,priorResult);
  const rolled = acceptRoundTransition(withResult,{roundNumber:7,lastSeq:100,fixture,previousResult:priorResult});
  assert.equal(rolled.score,null);
  assert.equal(rolled.balls.length,0);
  assert.equal(rolled.fixture[0].name,'Chennai Kingsmen');
  assert.equal(rolled.latestResult,priorResult);
  const next = reduceBallEvent(rolled,live).state;
  assert.equal(next.lastSeq,101);
  assert.equal(next.latestResult,priorResult);
  assert.equal(next.fixture,fixture);
});

test('replay works without the round event and rejects stale results/round transitions',()=>{
  const finalState = reduceBallEvent(preFinal,final).state;
  const replayState = reduceBallEvent(finalState,live).state;
  assert.equal(replayState.latestResult,priorResult);
  assert.equal(replayState.roundNumber,7);
  assert.equal(replayState.balls.length,1);
  assert.equal(acceptRoundTransition(replayState,{roundNumber:7,lastSeq:100,fixture}),replayState);
  assert.equal(selectLatestResult(priorResult,{...priorResult,roundNumber:5}),priorResult);
  assert.equal(selectLatestResult(null,{...priorResult,teams:[]}),null);
});
test('fixture drives scoreboard and label before the opening ball, without renaming old results',()=>{
  const newView = getMatchPresentation('demo',null,fixture);
  assert.equal(newView.title,'Kingsmen vs Falcons');
  assert.equal(newView.innings[0].data,null);
  assert.equal(getInningsLabel('demo',2,true,fixture),'DLF');
  assert.equal(priorResult.teams[0].name,'Hyderabad Hawks');
});

test('last-result card renders the completed result and two scores throughout the next match',async()=>{
  const { readFile } = await import('node:fs/promises');
  const { createRequire } = await import('node:module');
  const { pathToFileURL } = await import('node:url');
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const require = createRequire(import.meta.url);
  const { transform } = require('esbuild');
  const source = await readFile(new URL('../src/components/match/PreviousResultCard.jsx',import.meta.url),'utf8');
  const {code} = await transform(source,{loader:'jsx',jsxFactory:'React.createElement',format:'esm'});
  const componentSource = `import React from ${JSON.stringify(pathToFileURL(require.resolve('react')).href)};\n${code}`;
  const {default: Card} = await import('data:text/javascript;base64,'+Buffer.from(componentSource).toString('base64'));
  const markup = renderToStaticMarkup(React.createElement(Card,{result:priorResult,roundNumber:7}));
  assert.match(markup,/Mumbai Blazers won by 6 wickets/);
  assert.match(markup,/168\/6/);
  assert.match(markup,/169\/4/);
  assert.equal(renderToStaticMarkup(React.createElement(Card,{result:priorResult,roundNumber:6})),'');
});
