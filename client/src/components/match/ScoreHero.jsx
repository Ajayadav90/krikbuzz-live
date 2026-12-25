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

function getFirstInningsSummary(viewModel) {
  if (!viewModel || viewModel.currentInnings !== 2) {
    return null;
  }
  const inn1 = viewModel.inn1;
  if (
    !inn1 ||
    !Number.isInteger(inn1.total_deliveries) ||
    inn1.total_deliveries <= 0 ||
    !Number.isInteger(inn1.total_runs) ||
    inn1.total_runs < 0 ||
    !Number.isInteger(inn1.wickets) ||
    inn1.wickets < 0 ||
    typeof inn1.overs !== 'string' ||
    inn1.overs.trim().length === 0
  ) {
    return null;
  }
  return {
    total_runs: inn1.total_runs,
    wickets: inn1.wickets,
    overs: inn1.overs.trim(),
  };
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
  roundNumber = 1,
  onNavigateSection = null,
}) {
  const badgeClass =
    STATUS_BADGE_STYLES[status] ?? STATUS_BADGE_STYLES.connecting;
  const dotClass = STATUS_DOT_STYLES[status] ?? STATUS_DOT_STYLES.connecting;
  const statusLabel = formatConnectionStatus(status);
  const currentOverBalls = getCurrentOverBalls(balls, score);
  const viewModel = getInningsViewModel(score);
  const firstInningsSummary = getFirstInningsSummary(viewModel);

  return (
    <section
      aria-labelledby="match-overview-heading"
      className="rounded-2xl border border-slate-800 bg-slate-900/85 p-5 shadow-xl shadow-black/25 sm:p-6"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
            Match Center · Demo round {roundNumber}
          </p>

          <h1
            id="match-overview-heading"
            className="mt-1.5 break-words text-xl font-bold tracking-tight text-white sm:text-2xl"
          >
            Krikbuzz Match:{' '}
            <span className="break-all font-mono text-emerald-300">{matchId}</span>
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
            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span className="font-mono text-4xl font-extrabold tracking-tight text-white tabular-nums sm:text-5xl">
                {viewModel.activeScore.total_runs}/{viewModel.activeScore.wickets}
              </span>
              <span className="font-mono text-lg font-semibold text-slate-300 tabular-nums">
                ({viewModel.activeScore.overs} ov)
              </span>
            </div>
            {firstInningsSummary && (
              <p className="mt-1.5 text-xs font-medium text-slate-400">
                1st Innings:{' '}
                <span className="font-mono font-semibold text-slate-200 tabular-nums">
                  {firstInningsSummary.total_runs}/{firstInningsSummary.wickets}
                </span>{' '}
                <span className="font-mono text-slate-400 tabular-nums">
                  ({firstInningsSummary.overs} ov)
                </span>
              </p>
            )}
            {viewModel.target !== null && (
              <p className="mt-1 text-xs font-medium text-slate-300">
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

          <div className="sm:col-span-7">
            <div className="grid grid-cols-2 gap-2.5">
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
            </div>
            <p className="mt-2 text-right font-mono text-[11px] text-slate-400 tabular-nums">
              Seq #{lastSeq}
            </p>
          </div>
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-800/90 pt-5 sm:grid-cols-4">
          {['Score', 'Overs', 'Run Rate', 'Innings'].map((label) => (
            <div
              key={label}
              className="rounded-xl border border-dashed border-slate-700/80 bg-slate-950/50 p-3"
            >
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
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
        <div className="mt-4 border-t border-slate-800/80 pt-3">
          <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-slate-400">
            This Over
          </p>
          <ol
            aria-label="Current over deliveries"
            className="flex items-center gap-2 overflow-x-auto"
          >
            {currentOverBalls.map((ball) => {
              const meta = getEventMeta(ball.event_type, ball.runs);
              const notation = formatBallNotation(ball.over_number, ball.ball_number);
              const accessibleLabel =
                notation !== '—' ? `Ball ${notation}: ${meta.label}` : meta.label;
              return (
                <li
                  key={ball.seq}
                  aria-label={accessibleLabel}
                  title={`${notation} — ${meta.label}`}
                  className={`inline-flex h-8 min-w-8 shrink-0 items-center justify-center rounded-full border px-2 font-mono text-xs font-bold ${meta.badgeClass}`}
                >
                  <span aria-hidden="true">{meta.shortLabel}</span>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {typeof onNavigateSection === 'function' && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-800/80 pt-3">
          <button
            type="button"
            onClick={() => onNavigateSection('predict')}
            className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-200 transition-colors hover:border-emerald-400/60 hover:bg-emerald-500/20 sm:flex-initial sm:px-3.5"
          >
            <svg
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 20V10M18 20V4M6 20v-4" />
            </svg>
            <span>Predict Over</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateSection('ai')}
            className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs font-semibold text-sky-200 transition-colors hover:border-sky-400/60 hover:bg-sky-500/20 sm:flex-initial sm:px-3.5"
          >
            <svg
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3z" />
            </svg>
            <span>Ask AI</span>
          </button>
        </div>
      )}
    </section>
  );
}
