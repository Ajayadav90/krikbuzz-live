import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/apiClient.js';
import { readPlayerCard, savePlayerCard } from '../../lib/offlineScorecard.js';

export default function PlayerScorecard({ matchId, roundNumber, status, enabled = true }) {
  const [opened,setOpened]=useState(false);
  const [snapshot,setSnapshot]=useState(()=>readPlayerCard(matchId));
  const [selected,setSelected]=useState(1);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [retry,setRetry]=useState(0);
  const connected=status==='connected';
  const visible=opened&&enabled;
  // Poll only while the scorecard is expanded and its section visible; no
  // extra DB requests from fans who only watch the live commentary.
  useEffect(()=>{
    if(!visible||!connected) return;
    let stopped=false, timer, controller;
    async function refresh() {
      controller=new AbortController();
      const deadline=setTimeout(()=>controller.abort(),10000);
      setLoading(true);
      try {
        const {scorecard}=await apiGet('/api/matches/'+encodeURIComponent(matchId)+'/scorecard',{signal:controller.signal});
        if(stopped) return;
        if(scorecard?.matchId===matchId && scorecard.roundNumber===roundNumber) {
          setSnapshot(savePlayerCard(matchId,scorecard));
          setError('');
        } else if(!scorecard) {setSnapshot(null);setError('Player scorecard is not available for this fixture.');}
      } catch {if(!stopped) setError('Unable to refresh the scorecard.');}
      finally {clearTimeout(deadline);if(!stopped){setLoading(false);timer=setTimeout(refresh,6000);}}
    }
    refresh();
    return ()=>{stopped=true;clearTimeout(timer);controller?.abort();};
  },[visible,connected,matchId,roundNumber,retry]);
  const card=snapshot?.card?.matchId===matchId&&snapshot.card.roundNumber===roundNumber?snapshot.card:null;
  const innings=card?.innings.find(row=>row.innings===selected);
  const batterRows=innings?.batting?.filter(row=>row.status!=='yet_to_bat')??[];
  const yet=innings?.batting?.filter(row=>row.status==='yet_to_bat')??[];
  const bowlRows=innings?.bowling?.filter(row=>row.legal_balls||row.runs||row.wickets)??[];
  const stale=!connected||Boolean(error);
  return (
    <section className="rounded-lg border border-kb-line bg-white p-4 sm:p-5">
      <details open={opened} onToggle={e=>setOpened(e.currentTarget.open)}>
        <summary className="cursor-pointer select-none text-base font-bold text-kb-ink">Player scorecard</summary>
        {opened&&<div className="mt-3 space-y-4">
          {card&&<div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>{stale?'Saved scorecard':'Scorecard snapshot'} · {new Date(snapshot.savedAt).toLocaleTimeString()}</span>
            {stale&&<span>Not live</span>}
          </div>}
          {error&&<p className="text-sm text-slate-600" role="status">{error} <button type="button" disabled={!connected||loading} onClick={()=>setRetry(n=>n+1)} className="min-h-10 text-kb-accent font-semibold">Retry</button></p>}
          {!card?<p role="status" className="text-sm text-slate-600">{!connected?'No player scorecard saved for this fixture.':error?'Scorecard unavailable.':'Loading player statistics…'}</p>:<>
            <div className="flex gap-2" role="group" aria-label="Choose scorecard innings">
              {card.innings.map(row=><button key={row.innings} type="button" aria-pressed={selected===row.innings} onClick={()=>setSelected(row.innings)} className={'min-h-11 flex-1 rounded-md border px-2 text-sm font-semibold '+(selected===row.innings?'border-emerald-600 bg-emerald-50 text-emerald-800':'border-kb-line bg-kb-soft text-kb-ink')}>{row.team_short}</button>)}
            </div>
            {innings&&<>
              <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">{innings.batting_team}</h3><strong className="tabular-nums">{innings.total_runs}/{innings.wickets} <span className="text-xs text-slate-600">({innings.overs})</span></strong></div>
              {!innings.deliveries?<p className="text-sm text-slate-600">Yet to bat</p>:<>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm tabular-nums">
                    <caption className="sr-only">Batting statistics; B counts legal balls faced</caption>
                    <thead className="border-b border-kb-line text-xs text-slate-600"><tr>{['Batter','R','B','4s','6s','SR'].map((label,i)=><th key={label} scope="col" className={'py-2 px-1 '+(i?'text-right':'text-left')}>{label}</th>)}</tr></thead>
                    <tbody>{batterRows.map(row=><tr key={row.id} className="border-b border-kb-line"><th scope="row" className="py-2 px-1 text-left font-medium">{row.name}<span className="block text-xs text-slate-600">{row.status==='out'?'Out':'Not out'}</span></th>{[row.runs,row.balls,row.fours,row.sixes,row.strike_rate??'—'].map((value,i)=><td key={i} className="px-1 py-2 text-right">{value}</td>)}</tr>)}</tbody>
                  </table>
                </div>
                <p className="text-sm">Extras <strong>{innings.extras}</strong></p>
                {innings.partnership&&<p className="rounded-md bg-kb-soft p-2 text-sm"><strong>Latest stand:</strong> {innings.partnership.players.join(' & ')} · {innings.partnership.runs} runs ({innings.partnership.balls} legal balls)</p>}
                {innings.fall_of_wickets?.length>0&&<p className="text-xs text-slate-600">Fall of wickets: {innings.fall_of_wickets.map(row=>row.score+'-'+row.wicket+' ('+row.batter+', '+row.overs+')').join(', ')}</p>}
                {yet.length>0&&<p className="text-xs text-slate-600">Yet to bat: {yet.map(row=>row.name).join(', ')}</p>}
                <h3 className="text-sm font-semibold pt-2">Bowling · {innings.bowling_team}</h3>
                <div className="overflow-x-auto"><table className="w-full text-sm tabular-nums">
                  <caption className="sr-only">Bowling statistics</caption>
                  <thead className="border-b border-kb-line text-xs text-slate-600"><tr>{['Bowler','O','R','W','Econ'].map((label,i)=><th key={label} scope="col" className={'py-2 px-1 '+(i?'text-right':'text-left')}>{label}</th>)}</tr></thead>
                  <tbody>{bowlRows.map(row=><tr key={row.id} className="border-b border-kb-line"><th scope="row" className="px-1 py-2 text-left font-medium">{row.name}</th>{[row.overs,row.runs,row.wickets,row.economy??'—'].map((value,i)=><td key={i} className="px-1 py-2 text-right">{value}</td>)}</tr>)}</tbody>
                </table></div>
              </>}
              <p className="text-xs text-slate-600">Fictional squads · derived from recorded simulated deliveries. B counts legal balls faced; all simulated wickets credit the bowler.</p>
            </>}
          </>}
        </div>}
      </details>
    </section>
  );
}
