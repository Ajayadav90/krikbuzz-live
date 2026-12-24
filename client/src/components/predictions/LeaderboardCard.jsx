import { useId } from 'react';
import { formatOverLabel } from '../../lib/formatters.js';
import StatusBanner from '../ui/StatusBanner.jsx';

/**
 * Public match leaderboard driven by GET /api/matches/:id/leaderboard and live
 * WebSocket `leaderboard` broadcasts. Never computes rankings client-side.
 */
export default function LeaderboardCard({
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
      className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5 shadow-lg shadow-black/20"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Rankings
          </p>
          <h2 id={headingId} className="mt-1 text-lg font-semibold text-white">
            Leaderboard
          </h2>
        </div>
        <button
          type="button"
          onClick={() => onRefresh?.()}
          disabled={loading}
          className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {lastSettlement && (
        <div
          role="status"
          aria-live="polite"
          className="mt-3 rounded-xl border border-emerald-500/35 bg-emerald-950/35 px-3 py-2 text-xs text-emerald-100"
        >
          Innings {lastSettlement.innings}, {formatOverLabel(lastSettlement.over)} settled:{' '}
          <span className="font-mono font-semibold text-white">
            {lastSettlement.actualRuns} runs ({lastSettlement.actualBucket})
          </span>
        </div>
      )}

      {loading && leaderboard.length === 0 ? (
        <p className="mt-4 text-sm text-slate-400">Loading leaderboard...</p>
      ) : error ? (
        <StatusBanner
          variant="error"
          title="Could not load leaderboard"
          message={error}
          onRetry={() => onRefresh?.()}
          className="mt-4"
        />
      ) : leaderboard.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-700/80 bg-slate-950/40 p-5 text-center text-sm text-slate-400">
          No predictions ranked yet for this match.
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs sm:text-sm">
            <caption className="visually-hidden">
              Match prediction leaderboard ranked by total points
            </caption>
            <thead>
              <tr className="border-b border-slate-800 text-[10px] font-semibold uppercase tracking-wide text-slate-400 sm:text-[11px]">
                <th scope="col" className="pb-2 pr-1.5 sm:pr-2">
                  Rank
                </th>
                <th scope="col" className="pb-2 pr-1.5 sm:pr-2">
                  Player
                </th>
                <th scope="col" className="pb-2 pr-1.5 text-right sm:pr-2">
                  Pts
                </th>
                <th scope="col" className="pb-2 pr-1.5 text-right sm:pr-2">
                  Preds
                </th>
                <th scope="col" className="pb-2 text-right">
                  Exact
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {leaderboard.map((row) => {
                const isMe = Boolean(currentUserId && row.user_id === currentUserId);
                return (
                  <tr
                    key={row.user_id}
                    className={isMe ? 'bg-emerald-500/10' : ''}
                  >
                    <td className="whitespace-nowrap py-2.5 pr-1.5 font-mono text-xs font-bold text-slate-300 tabular-nums sm:pr-2">
                      #{row.rank}
                    </td>
                    <td className="max-w-[6.5rem] truncate py-2.5 pr-1.5 font-medium text-white sm:max-w-[9rem] sm:pr-2">
                      {row.name}
                      {isMe && (
                        <span className="ml-1 text-[10px] font-semibold uppercase text-emerald-300 sm:ml-1.5">
                          You
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-1.5 text-right font-mono font-bold text-emerald-300 tabular-nums sm:pr-2">
                      {row.total_points}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-1.5 text-right font-mono text-xs text-slate-300 tabular-nums sm:pr-2">
                      {row.predictions_count}
                    </td>
                    <td className="whitespace-nowrap py-2.5 text-right font-mono text-xs text-slate-300 tabular-nums">
                      {row.exact_hits}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
