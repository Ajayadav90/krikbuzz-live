// Read-only smoke test for the contest's public match and WebSocket contract.
// Usage: node server/scripts/live-smoke.mjs https://backend.example https://frontend.example
// Requires server dependencies (ws). Opens exactly 50 simultaneous sockets.
// No account creation, predictions, chat, provider calls or database writes.
import assert from 'node:assert/strict';
import WebSocket from 'ws';

const [backend, frontend] = process.argv.slice(2);
if (!backend || !frontend) {
  console.error('Usage: node server/scripts/live-smoke.mjs <backend HTTPS URL> <frontend HTTPS origin>');
  process.exit(1);
}
const base = new URL(backend);
const origin = new URL(frontend).origin;
assert.equal(base.protocol,'https:','Use your public HTTPS backend');
assert.equal(new URL(origin).protocol,'https:');
const get = async path => {
  const response=await fetch(new URL(path,base),{signal:AbortSignal.timeout(90000)});
  assert.equal(response.status,200,path);
  return response.json();
};
const clients=[];
function openSocket(since) {
  const url=new URL('/ws',base);
  url.protocol='wss:';
  url.searchParams.set('matchId','demo');
  url.searchParams.set('since',String(since));
  const socket=new WebSocket(url,{origin,handshakeTimeout:20000});
  const entry={socket,last:since,received:new Map(),error:null,opened:false};
  clients.push(entry);
  socket.on('open',()=>{entry.opened=true;});
  socket.on('message',wire=>{
    try {
      const msg=JSON.parse(wire.toString());
      if(msg.type!=='ball')return;
      assert.equal(msg.seq,entry.last+1,'missing/duplicate/out-of-order sequence');
      entry.last=msg.seq;
      entry.received.set(msg.seq,{receivedAt:Date.now(),createdAt:Date.parse(msg.ball?.created_at)});
    } catch(err){entry.error=err;}
  });
  socket.on('error',err=>{entry.error=err;});
  socket.on('close',()=>{entry.opened=false;});
  return entry;
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(predicate, entries, label, timeout=45000) {
  const until=Date.now()+timeout;
  while(Date.now()<until){
    for(const e of entries)if(e.error)throw e.error;
    if(predicate())return;
    await sleep(25);
  }
  throw Error('Timed out: '+label);
}
try{
  console.log('Waking backend and verifying health...');
  assert.deepEqual(await get('/api/health'),{status:'ok'});
  const {matches}=await get('/api/matches');
  assert.ok(matches.some(match=>match.id==='demo'),'demo match exists');
  const state=await get('/api/matches/demo/state');
  assert.ok(Number.isSafeInteger(state.lastSeq)&&state.lastSeq>=0);
  const {scorecard}=await get('/api/matches/demo/scorecard');
  assert.ok(scorecard?.matchId==='demo'&&scorecard.innings.length===2,'player scorecard available');
  const fifty=Array.from({length:50},()=>openSocket(state.lastSeq));
  await waitFor(()=>fifty.every(e=>e.opened),fifty,'50 simultaneous connections');
  const commonStart=Math.max(...fifty.map(e=>e.last));
  await waitFor(()=>fifty.every(e=>e.last>=commonStart+3),fifty,'3 new deliveries on all 50 sockets');
  let maxSpread=0;
  let maxTimestampLatency=0;
  for(let seq=commonStart+1;seq<=commonStart+3;seq++){
    const arrivals=fifty.map(e=>e.received.get(seq));
    assert.ok(arrivals.every(Boolean),'every fan has each delivery');
    const times=arrivals.map(a=>a.receivedAt);
    const spread=Math.max(...times)-Math.min(...times);
    maxSpread=Math.max(maxSpread,spread);
    for(const a of arrivals)if(Number.isFinite(a.createdAt))maxTimestampLatency=Math.max(maxTimestampLatency,a.receivedAt-a.createdAt);
    assert.ok(spread<=1000,'cross-client delivery spread exceeded one second');
  }
  console.log('50-client fan-out passed; maximum arrival spread:',maxSpread,'ms.');
  console.log('Max receipt minus stored timestamp (depends on local/server clock sync):',maxTimestampLatency,'ms.');
  const dropped=fifty.pop(), cursor=dropped.last;
  dropped.socket.close();
  await waitFor(()=>!dropped.opened,[dropped],'test client disconnect');
  await waitFor(()=>fifty.every(e=>e.last>=cursor+3),fifty,'3 deliveries while test client offline');
  const resumed=openSocket(cursor);
  await waitFor(()=>resumed.last>=cursor+3,[resumed],'ordered replay on reconnect');
  for(let seq=cursor+1;seq<=cursor+3;seq++)assert.ok(resumed.received.has(seq),'missed delivery recovered');
  const catchupTarget=Math.max(...fifty.map(e=>e.last));
  await waitFor(()=>resumed.last>=catchupTarget,[resumed],'caught up before further live balls');
  console.log('Reconnect replay passed. Public mandatory health/match/WS smoke test complete.');
  console.log('This measures one client machine, one match, and cross-client arrival spread; verify full absolute latency and other requirements separately.');
}catch(err){
  console.error('SMOKE TEST FAILED:',err?.message??err);
  process.exitCode=1;
}finally{
  for(const entry of clients){try{entry.socket.terminate();}catch{}}
}
