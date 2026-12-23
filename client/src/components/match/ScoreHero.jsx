import {
  formatBallNotation,
  formatConnectionStatus,
  formatRunRate,
  getEventMeta,
} from '../../lib/formatters.js';
import { getInningsViewModel } from '../../lib/matchState.js';

const STATUS_BADGE_STYLES = Object.freeze({
  connected: 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300',
  connecting: 'border-sky-500/45 bg-sky-500/15 text-sky-300',
  reconnecting: 'border-amber-500/45 bg-amber-500/15 text-amber-300',
  offline: 'border-slate-600 bg-slate-800/80 text-slate-300',
  error: 'border-rose-500/45 bg-rose-500/15 text-rose-300',
});

const STATUS_DOT_STYLES = Object.freeze({
  connected: 'bg-emerald-400',
  connecting: 'bg-sky-400 animate-pulse',
  reconnecting: 'bg-amber-400 animate-pulse',
  offline: 'bg-slate-400',
  error: 'bg-rose-400',
});

function getCurrentOverBalls(balls, score) {
  if (!score || !Array.isArray(balls) || balls.length === 0) {
    return [];
  }
  const latestBall = balls[0];
  if (!latestBall) {
    return [];
  }
  return balls
    .filter(
      (ball) =>
        ball.innings === latestBall.innings &&
        ball.over_number === latestBall.over_number
    )
    .slice()
    .sort((a, b) => a.seq - b.seq);
}

/**
 * Primary scorecard hero displaying the authoritative backend score snapshot.
 * Never displays fabricated zeros before the first valid snapshot arrives.
 */
export default function ScoreHero({
  matchId,
  score,
  balls = [],
  status,
  lastSeq = 0,
}) {
  const badgeClass =
    STATUS_BADGE_STYLES[status] ?? STATUS_BADGE_STYLES.connecting;
  const dotClass = STATUS_DOT_STYLES[status] ?? STATUS_DOT_STYLES.connecting;
  const statusLabel = formatConnectionStatus(status);
  const currentOverBalls = getCurrentOverBalls(balls, score);
  const viewModel = getInningsViewModel(score);

  return (
    <section
      aria-labelledby="match-overview-heading"
      className="rounded-2xl border border-slate-800 bg-slate-900/85 p-5 shadow-xl shadow-black/25 sm:p-6"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
              Match Center
            </p>
            <span className="rounded-md border border-slate-700 bg-slate-950/70 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-300">
              {matchId}
            </span>
          </div>

          <h1
            id="match-overview-heading"
            className="mt-1.5 text-xl font-bold tracking-tight text-white sm:text-2xl"
          >
            Krikbuzz Match:{' '}
            <span className="font-mono text-emerald-300">{matchId}</span>
          </h1>
        </div>

        <span
          className={`inline-flex shrink-0 items-center gap-2 self-start rounded-full border px-3 py-1.5 text-xs font-semibold ${badgeClass}`}
        >
          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${dotClass}`} />
          <span>{statusLabel}</span>
        </span>
      </div>

      {viewModel ? (
        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-800/90 pt-5 sm:grid-cols-12 sm:items-end">
          <div className="sm:col-span-5">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Innings {viewModel.currentInnings} Total
              </p>
              {viewModel.isInningsBreak && (
                <span className="rounded-full border border-amber-500/45 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
                  Innings break
                </span>
              )}
              {viewModel.isMatchComplete && (
                <span className="rounded-full border border-emerald-500/45 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-200">
                  Completed
                </span>
              )}
            </div>
            <div className="mt-1 flex items-baseline gap-3">
              <span className="font-mono text-4xl font-extrabold tracking-tight text-white tabular-nums sm:text-5xl">
                {viewModel.activeScore.total_runs}/{viewModel.activeScore.wickets}
              </span>
              <span className="font-mono text-lg font-semibold text-slate-300 tabular-nums">
                ({viewModel.activeScore.overs} ov)
              </span>
            </div>
            {viewModel.target !== null && (
              <p className="mt-1.5 text-xs font-medium text-slate-300">
                Target:{' '}
                <span className="font-mono font-semibold text-emerald-300 tabular-nums">
                  {viewModel.target}
                </span>
                {viewModel.currentInnings === 2 && !viewModel.isMatchComplete && (
                  <span className="ml-2 text-slate-400">
                    (need{' '}
                    <span className="font-mono text-slate-200 tabular-nums">
                      {Math.max(0, viewModel.target - viewModel.activeScore.total_runs)}
                    </span>
                    )
                  </span>
                )}
                {viewModel.completionReason === 'target_reached' && (
                  <span className="ml-2 text-emerald-300">Target reached</span>
                )}
                {viewModel.completionReason === 'all_out' && (
                  <span className="ml-2 text-rose-300">All out</span>
                )}
              </p>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2.5 sm:col-span-7">
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
                Run Rate
              </p>
              <p className="mt-1 font-mono text-lg font-bold text-emerald-300 tabular-nums">
                {formatRunRate(viewModel.activeScore.run_rate)}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
                Extras
              </p>
              <p className="mt-1 font-mono text-lg font-bold text-slate-100 tabular-nums">
                {Number.isInteger(viewModel.activeScore.extras)
                  ? viewModel.activeScore.extras
                  : '—'}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
                Seq
              </p>
              <p className="mt-1 font-mono text-lg font-bold text-slate-300 tabular-nums">
                #{lastSeq}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-800/90 pt-5 sm:grid-cols-4">
          {['Score', 'Overs', 'Run Rate', 'Innings'].map((label) => (
            <div
              key={label}
              className="rounded-xl border border-dashed border-slate-700/80 bg-slate-950/50 p-3"
            >
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                {label}
              </p>
              <p className="mt-1 font-mono text-xl font-semibold text-slate-400">
                —
              </p>
            </div>
          ))}
        </div>
      )}

      {currentOverBalls.length > 0 && (
        <div className="mt-4 flex items-center gap-2 overflow-x-auto border-t border-slate-800/80 pt-3">
          {currentOverBalls.map((ball) => {
            const meta = getEventMeta(ball.event_type, ball.runs);
            return (
              <span
                key={ball.seq}
                className={`inline-flex h-8 min-w-8 items-center justify-center rounded-full border px-2 font-mono text-xs font-bold ${meta.badgeClass}`}
                title={`${formatBallNotation(ball.over_number, ball.ball_number)} — ${meta.label}`}
              >
                {meta.shortLabel}
              </span>
            );
          })}
        </div>
      )}
    </section>
  );
}
