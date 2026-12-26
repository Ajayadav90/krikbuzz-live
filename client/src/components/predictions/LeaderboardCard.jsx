import { useId } from 'react';
import { formatOverLabel } from '../../lib/formatters.js';
import StatusBanner from '../ui/StatusBanner.jsx';

/**
 * Public match leaderboard driven by GET /api/matches/:id/leaderboard and live
 * WebSocket `leaderboard` broadcasts. Never computes rankings client-side.
 */
export default function LeaderboardCard({
  combined = false,
  leaderboard = [],
  loading = false,
  error = '',
  lastSettlement = null,
  currentUserId = null,
  onRefresh = null,
}) {
  const headingId = useId();

  return (
    <section
      id="section-leaderboard"
      aria-labelledby={headingId}
      className="rounded-lg border border-kb-line bg-white p-4 sm:p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 id={headingId} className="mt-1 text-lg font-semibold text-slate-900">
            {combined ? 'Combined Leaderboard' : 'Leaderboard'}
          </h2>
          <p className="text-xs text-slate-600">{combined ? 'All matches · runs + event points' : 'All matches · contest points'}</p>
        </div>
        <button
          type="button"
          onClick={() => onRefresh?.()}
          disabled={loading}
          className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-kb-line bg-kb-soft px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-kb-soft disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {lastSettlement && (
        <div
          role="status"
          aria-live="polite"
          className="mt-3 rounded-lg border border-emerald-500/35 bg-emerald-50 px-3 py-2 text-xs text-emerald-700"
        >
          Innings {lastSettlement.innings}, {formatOverLabel(lastSettlement.over)} settled:{' '}
          <span className="font-mono font-semibold text-slate-900">
            {lastSettlement.actualRuns} runs ({lastSettlement.actualBucket})
          </span>
        </div>
      )}

      {loading && leaderboard.length === 0 ? (
        <p className="mt-4 text-sm text-slate-600">Loading leaderboard...</p>
      ) : error ? (
        <StatusBanner
          variant="error"
          title="Could not load leaderboard"
          message={error}
          onRetry={() => onRefresh?.()}
          className="mt-4"
        />
      ) : leaderboard.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-kb-line bg-kb-soft p-5 text-center text-sm text-slate-600">
          No predictions ranked yet for this match.
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs sm:text-sm">
            <caption className="visually-hidden">
              Match prediction leaderboard ranked by total points
            </caption>
            <thead>
              <tr className="border-b border-kb-line text-[10px] font-semibold uppercase tracking-wide text-slate-600 sm:text-[11px]">
                <th scope="col" className="pb-2 pr-1.5 sm:pr-2">
                  Rank
                </th>
                <th scope="col" className="pb-2 pr-1.5 sm:pr-2">
                  Player
                </th>
                <th scope="col" className="pb-2 pr-1.5 text-right sm:pr-2">
                  {combined ? 'Runs pts' : 'Pts'}
                </th>
                <th scope="col" className="pb-2 pr-1.5 text-right sm:pr-2">
                  {combined ? 'Event pts' : 'Preds'}
                </th>
                <th scope="col" className="pb-2 text-right">
                  {combined ? 'Total' : 'Correct'}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-kb-line">
              {leaderboard.map((row) => {
                const isMe = Boolean(currentUserId && row.user_id === currentUserId);
                return (
                  <tr
                    key={row.user_id}
                    className={isMe ? 'bg-emerald-500/10' : ''}
                  >
                    <td className="whitespace-nowrap py-2.5 pr-1.5 font-mono text-xs font-bold text-slate-700 tabular-nums sm:pr-2">
                      #{row.rank}
                    </td>
                    <td className="max-w-[6.5rem] truncate py-2.5 pr-1.5 font-medium text-slate-900 sm:max-w-[9rem] sm:pr-2">
                      {row.name}
                      {isMe && (
                        <span className="ml-1 text-[10px] font-semibold uppercase text-emerald-700 sm:ml-1.5">
                          You
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-1.5 text-right font-mono font-bold text-emerald-700 tabular-nums sm:pr-2">
                      {combined ? row.run_points : row.total_points}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-1.5 text-right font-mono text-xs text-slate-700 tabular-nums sm:pr-2">
                      {combined ? row.event_points : row.predictions_count}
                    </td>
                    <td className={`whitespace-nowrap py-2.5 text-right font-mono text-xs tabular-nums ${combined ? 'font-bold text-emerald-700' : 'text-slate-700'}`}>
                      {combined ? row.total_points : row.exact_hits}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-2 text-xs leading-5 text-slate-600">{combined ? 'Runs: official 10/3/0 points. Event: 5 if correct, 0 if incorrect. Combined rank includes both; the official contest ranking remains runs-only.' : 'Correct counts matching ranges only. Near misses earn 3 contest points but do not count as correct.'}</p>
        </div>
      )}
    </section>
  );
}
