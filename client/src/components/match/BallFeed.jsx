import { useState } from 'react';
import { getInningsLabel } from '../../lib/matchPresentation.js';
import { formatBallNotation, formatTimestamp, getEventMeta } from '../../lib/formatters.js';

const PAGE_SIZE = 12;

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

export default function BallFeed({ matchId, fixture, balls = [], maxVisible = 60 }) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const available = balls.slice(0, maxVisible);
  const visibleBalls = available.slice(0, limit);

  return (
    <section id="section-live-feed" aria-labelledby="heading-ball-feed" className="rounded-lg border border-kb-line bg-white">
      <div className="flex items-center justify-between gap-3 border-b border-kb-line px-4 py-3 sm:px-5">
        <h2 id="heading-ball-feed" className="text-lg font-bold text-kb-ink">Commentary</h2>
        <span className="text-right text-xs text-slate-600">Latest first · AI-assisted</span>
      </div>
      {visibleBalls.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-slate-600">Waiting for the first delivery.</p>
      ) : (
        <>
          <ol aria-label="Recent deliveries" className="divide-y divide-kb-line">
            {visibleBalls.map((ball, index) => {
              const meta = getEventMeta(ball.event_type, ball.runs);
              const notation = formatBallNotation(ball.over_number, ball.ball_number);
              const previous = visibleBalls[index - 1];
              const newOver = !previous || previous.innings !== ball.innings || previous.over_number !== ball.over_number;
              const featured = meta.category === 'wicket' || meta.category === 'four' || meta.category === 'six';
              const time = formatTimestamp(ball.created_at);
              return (
                <li key={ball.seq}>
                  {newOver && <p className="bg-kb-soft px-4 py-1.5 text-xs font-semibold text-slate-600 sm:px-5">
                    Over {ball.over_number + 1} · {getInningsLabel(matchId, ball.innings, false, fixture)}
                  </p>}
                  <div className="flex items-start gap-3 px-4 py-3 sm:px-5">
                    <div className="flex shrink-0 flex-col items-center gap-1">
                      <span className={`inline-flex h-8 min-w-8 items-center justify-center rounded border px-1.5 text-sm font-bold ${meta.badgeClass}`} aria-label={meta.label}>
                        {meta.shortLabel}
                      </span>
                      <span className="text-xs font-medium tabular-nums text-slate-600">{notation}</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                        <span className={`text-sm font-semibold ${featured ? 'text-kb-ink' : 'text-slate-700'}`}>{meta.label}{ball.extras > 0 ? ` · ${ball.total_runs} total` : ''}</span>
                        {time !== '—' && <time className="text-xs tabular-nums text-slate-600" dateTime={typeof ball.created_at === 'string' ? ball.created_at : undefined}>{time}</time>}
                      </div>
                      <p className="mt-1 break-words text-sm leading-5 text-slate-800">{getBallDescription(ball, meta)}</p>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          {visibleBalls.length < available.length && <div className="border-t border-kb-line px-4 py-2">
            <button type="button" onClick={() => setLimit(current => current + PAGE_SIZE)} className="min-h-[44px] w-full rounded-md text-sm font-semibold text-kb-accent hover:bg-kb-soft">
              Show more deliveries ({available.length - visibleBalls.length})
            </button>
          </div>}
        </>
      )}
    </section>
  );
}
