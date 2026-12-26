import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { readPublicScore,savePublicScore,readPlayerCard,savePlayerCard } from '../src/lib/offlineScorecard.js';
import { getSpeechRecognition,readVoiceTranscript } from '../src/lib/voiceQuestion.js';

test('offline cache stores only public bounded data and restores the last saved score across reloads',()=>{
  const data=new Map(), storage={getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value)};
  const state={lastSeq:42,roundNumber:2,score:{total_runs:23,wickets:1,overs:'2.3'},balls:Array.from({length:100},(_,i)=>({seq:42-i})),fixture:[],token:'must-not-cache',chat:['private']};
  const item=savePublicScore('demo',state,storage,123);
  assert.equal(item.balls.length,60);
  assert.equal(readPublicScore('demo',storage).savedAt,123);
  assert.equal(readPublicScore('demo',storage).score.total_runs,23);
  assert.ok(!JSON.stringify([...data.values()]).includes('must-not-cache'));
  assert.ok(!JSON.stringify([...data.values()]).includes('private'));
  assert.equal(readPublicScore('other',storage),null);
  assert.doesNotThrow(()=>savePublicScore('demo',state,{setItem(){throw Error('quota');}}));
  savePlayerCard('demo',{matchId:'demo',roundNumber:2,innings:[{batting:[],bowling:[]}]},storage,456);
  assert.equal(readPlayerCard('demo',storage).savedAt,456);
});
test('voice capability is feature-detected and final transcripts are bounded; no auto-send',()=>{
  function Recognition(){}
  assert.equal(getSpeechRecognition({webkitSpeechRecognition:Recognition}),Recognition);
  assert.equal(getSpeechRecognition({}),null);
  assert.equal(readVoiceTranscript({results:[Object.assign([{transcript:'Who is the'}],{isFinal:true}),Object.assign([{transcript:'top scorer?'}],{isFinal:true}),Object.assign([{transcript:'interim'}],{isFinal:false})]}),'Who is the top scorer?');
  assert.equal(readVoiceTranscript({results:[[{transcript:'x'.repeat(600)}]]}).length,500);
});
test('service worker caches only public build assets and serves shell on network failure',async()=>{
  const events=new Map(),precache=['/','/index.html','/assets/index-abc.js'];
  let added,networkFails=false;
  const cache={addAll:async files=>{added=Array.from(files);},match:async key=>key==='/index.html'?'saved shell':undefined};
  const sandbox={
    self:{location:{origin:'https://site.test'},addEventListener:(name,fn)=>events.set(name,fn),clients:{claim:async()=>{}}},
    URL,caches:{open:async()=>cache,keys:async()=>[]},fetch:async()=>{if(networkFails) throw Error('offline');return 'online shell';},
  };
  const worker=readFileSync(new URL('../src/lib/pwaWorkerTemplate.js',import.meta.url),'utf8').replace('__CACHE_NAME__','"krikbuzz-shell-test"').replace('__PRECACHE_ASSETS__',JSON.stringify(precache));
  vm.runInNewContext(worker,sandbox);
  let promise;events.get('install')({waitUntil:p=>promise=p});await promise;
  assert.deepEqual(added,precache);
  const request=(url,method='GET',mode='navigate')=>{
    let result;
    events.get('fetch')({request:{url,method,mode},respondWith:value=>result=value});
    return result;
  };
  assert.equal(await request('https://site.test/'),'online shell');
  networkFails=true;
  assert.equal(await request('https://site.test/'),'saved shell');
  assert.equal(request('https://site.test/api/auth/login','POST'),undefined);
  assert.equal(request('https://site.test/api/matches/demo/state','GET','cors'),undefined);
  assert.equal(request('https://external.test/anything'),undefined);
});
