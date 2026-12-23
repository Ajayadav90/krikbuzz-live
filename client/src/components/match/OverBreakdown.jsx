import { formatOverLabel } from '../../lib/formatters.js';

/**
 * Displays the authoritative backend `score.over_totals` array in newest-first order.
 * Does not recalculate over totals on the client.
 */
export default function OverBreakdown({ score }) {
  const overTotals = Array.isArray(score?.over_totals)
    ? [...score.over_totals].sort(
        (a, b) => b.innings - a.innings || b.over_number - a.over_number
      )
    : [];

  return (
    <section
      id="section-over-breakdown"
      aria-labelledby="heading-over-breakdown"
      className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5 shadow-lg shadow-black/20"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Progression
          </p>
          <h2 id="heading-over-breakdown" className="mt-1 text-lg font-semibold text-white">
            Over Breakdown
          </h2>
        </div>
        {overTotals.length > 0 && (
          <span className="rounded-full border border-slate-700 bg-slate-950/70 px-2.5 py-1 font-mono text-[11px] font-medium text-slate-300 tabular-nums">
            {overTotals.length} {overTotals.length === 1 ? 'over' : 'overs'}
          </span>
        )}
      </div>

      {overTotals.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-700/80 bg-slate-950/40 p-5 text-center text-sm text-slate-400">
          Over-by-over breakdown will appear once deliveries are recorded.
        </div>
      ) : (
        <ul
          aria-label="Over totals"
          className="mt-4 max-h-80 space-y-2 overflow-y-auto pr-1"
        >
          {overTotals.map((over) => (
            <li
              key={`${over.innings}:${over.over_number}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-slate-950/60 px-3.5 py-2.5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-white">
                  {formatOverLabel(over.over_number)}
                </span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-300">
                  Inn {over.innings}
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                    over.is_complete
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  }`}
                >
                  {over.is_complete ? 'Complete' : 'In progress'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
                <span className="font-bold text-slate-100">
                  {over.total_runs} {over.total_runs === 1 ? 'run' : 'runs'}
                </span>
                {over.wickets > 0 && (
                  <span className="rounded border border-rose-500/45 bg-rose-500/15 px-1.5 py-0.5 font-semibold text-rose-300">
                    {over.wickets}W
                  </span>
                )}
                <span className="text-slate-400">
                  {over.legal_balls}/6
                </span>
                {typeof over.bucket === 'string' && (
                  <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                    {over.bucket}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
