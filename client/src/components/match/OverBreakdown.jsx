import { useState } from 'react';
import { getInningsLabel } from '../../lib/matchPresentation.js';
import { getInningsViewModel } from '../../lib/matchState.js';

export default function OverBreakdown({ matchId, score, fixture }) {
  const [selected, setSelected] = useState(null);
  const vm = getInningsViewModel(score);
  const overTotals = Array.isArray(score?.over_totals) ? score.over_totals : [];
  const activeInnings = vm?.currentInnings ?? 1;
  const innings = selected ?? activeInnings;
  const rows = overTotals.filter(over => over.innings === innings).sort((a,b) => b.over_number - a.over_number);
  const ended = innings === 1 ? vm?.isInningsBreak || activeInnings === 2 : vm?.isMatchComplete;
  const highest = Math.max(1, ...rows.map(row => row.total_runs));
  return (
    <section id="section-over-breakdown" aria-labelledby="heading-over-breakdown" className="rounded-lg border border-kb-line bg-white p-4 sm:p-5">
      <h2 id="heading-over-breakdown" className="text-lg font-bold text-kb-ink">Over-by-over</h2>
      <div className="mt-3 flex gap-1 rounded-md bg-kb-soft p-1" role="group" aria-label="Select innings for over totals">
        {[1,2].map(number => <button key={number} type="button" aria-pressed={innings === number} onClick={() => setSelected(number)} className={`min-h-[40px] flex-1 rounded px-3 text-sm font-medium ${innings === number ? 'bg-white text-kb-accent border border-kb-line' : 'text-slate-600'}`}>
          {getInningsLabel(matchId, number, false, fixture)}
        </button>)}
      </div>
      {rows.length === 0 ? <p className="py-6 text-center text-sm text-slate-600">No overs recorded for this innings yet.</p> :
      <ul aria-label="Over totals" className="mt-3 max-h-96 divide-y divide-kb-line overflow-y-auto">
        {rows.map(over => <li key={over.over_number} className="grid grid-cols-[3.2rem_minmax(0,1fr)_4rem] items-center gap-2 py-2.5 text-sm">
          <div className="tabular-nums"><span className="font-semibold text-kb-ink">Ov {over.over_number + 1}</span><span className="block text-xs text-slate-600">{over.legal_balls}/6</span></div>
          <div className="min-w-0">
            <div className="h-2.5 w-full rounded bg-kb-soft"><div aria-hidden="true" className={`h-full rounded ${over.wickets > 0 ? 'bg-amber-600' : 'bg-kb-accent'}`} style={{ width: `${Math.min(100, over.total_runs / highest * 100)}%` }}/></div>
            <p className="mt-1 text-xs text-slate-600">{over.is_complete ? 'Complete' : ended ? 'Innings ended' : 'In progress'}</p>
          </div>
          <div className="text-right tabular-nums"><span className="font-bold text-kb-ink">{over.total_runs} r</span>{over.wickets > 0 && <span className="ml-1 text-xs font-semibold text-rose-700">{over.wickets}w</span>}</div>
        </li>)}
      </ul>}
    </section>
  );
}
