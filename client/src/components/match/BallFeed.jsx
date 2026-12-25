import {
  formatBallNotation,
  formatTimestamp,
  getEventMeta,
} from '../../lib/formatters.js';

function getBallDescription(ball, meta) {
  if (typeof ball.commentary === 'string' && ball.commentary.trim().length > 0) {
    return ball.commentary.trim();
  }
  if (ball.event_type === 'WIDE' || ball.event_type === 'NO_BALL') {
    return `${meta.label} (+${ball.total_runs} total)`;
  }
  if (ball.event_type === 'BYE' || ball.event_type === 'LEG_BYE') {
    return `${ball.extras} ${meta.label.toLowerCase()}${ball.extras === 1 ? '' : 's'}`;
  }
  return meta.label;
}

/**
 * Bounded, newest-first ball-by-ball feed using authoritative persisted ball records.
 * Never invents commentary when a delivery has no commentary text.
 */
export default function BallFeed({ balls = [], maxVisible = 60 }) {
  const visibleBalls = balls.slice(0, maxVisible);

  return (
    <section
      id="section-live-feed"
      aria-labelledby="heading-ball-feed"
      className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5 shadow-lg shadow-black/20"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Live Commentary
          </p>
          <h2 id="heading-ball-feed" className="mt-1 text-lg font-semibold text-white">
            Ball-by-Ball Feed
          </h2>
        </div>
        {visibleBalls.length > 0 && (
          <span className="rounded-full border border-slate-700 bg-slate-950/70 px-2.5 py-1 font-mono text-[11px] font-medium text-slate-300 tabular-nums">
            Latest {visibleBalls.length}
          </span>
        )}
      </div>

      {visibleBalls.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-700/80 bg-slate-950/40 p-6 text-center text-sm text-slate-400">
          No deliveries received yet. Balls will appear here automatically as the match progresses.
        </div>
      ) : (
        <ol
          aria-label="Recent deliveries"
          className="mt-4 max-h-[32rem] space-y-2.5 overflow-y-auto pr-1"
        >
          {visibleBalls.map((ball) => {
            const meta = getEventMeta(ball.event_type, ball.runs);
            const notation = formatBallNotation(ball.over_number, ball.ball_number);
            const description = getBallDescription(ball, meta);
            const timeLabel = formatTimestamp(ball.created_at);

            return (
              <li
                key={ball.seq}
                className="flex items-start gap-3 rounded-xl border border-slate-800/90 bg-slate-950/60 p-3"
              >
                <div className="flex shrink-0 flex-col items-center gap-1">
                  <span
                    className={`inline-flex h-9 min-w-9 items-center justify-center rounded-lg border px-2 font-mono text-sm font-bold ${meta.badgeClass}`}
                    aria-label={meta.label}
                  >
                    {meta.shortLabel}
                  </span>
                  <span className="font-mono text-[11px] font-medium text-slate-400 tabular-nums">
                    {notation}
                  </span>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                        {meta.label}
                      </span>
                      <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-300">
                        Inn {ball.innings}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        +{ball.total_runs} {ball.total_runs === 1 ? 'run' : 'runs'}
                        {ball.extras > 0 ? ` (${ball.extras} ex)` : ''}
                      </span>
                    </div>
                    {timeLabel !== '—' && (
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {timeLabel}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 break-words text-sm leading-5 text-slate-200">{description}{ball.commentary_source === 'gemini' && <span className="ml-2 text-[10px] font-medium text-sky-300">AI</span>}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
