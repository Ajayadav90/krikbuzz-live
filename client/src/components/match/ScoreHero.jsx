import { formatBallNotation, formatConnectionStatus, formatRunRate, getEventMeta } from '../../lib/formatters.js';
import { getMatchPresentation } from '../../lib/matchPresentation.js';

function currentOverBalls(balls) {
  if (!Array.isArray(balls) || !balls.length) return [];
  const latest = balls[0];
  return balls.filter(ball => ball.innings === latest.innings && ball.over_number === latest.over_number)
    .sort((a, b) => a.seq - b.seq);
}

export default function ScoreHero({
  matchId, score, fixture, balls = [], status, lastSeq = 0, roundNumber = 1,
  onNavigateSection = null, compact = false,
}) {
  const { isDemo, innings, active, context, target, complete, inningsBreak, maxOvers, ballsRemaining, requiredRate, title } = getMatchPresentation(matchId, score, fixture);
  const over = score ? currentOverBalls(balls) : [];
  const connected = status === 'connected';
  const live = connected && !!active?.data && !complete && !inningsBreak;
  const matchStatus = !connected ? formatConnectionStatus(status) :
    complete ? 'Result' : inningsBreak ? 'Innings break' :
      live ? 'Live' : 'Waiting';
  const statusTone = live ? 'text-red-700 bg-red-50' :
    connected ? 'text-emerald-800 bg-emerald-50' : 'text-amber-800 bg-amber-50';

  return (
    <section aria-labelledby="match-overview-heading" className="rounded-lg border border-kb-line bg-white overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-kb-line px-4 py-3 sm:px-6">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-600">{isDemo ? (maxOvers === 20 ? 'Krikbuzz T20 League' : 'Krikbuzz simulated league') : 'Match centre'}{isDemo && <> · Match {roundNumber}</>}</p>
          <h1 id="match-overview-heading" className="mt-0.5 text-base font-bold text-kb-ink sm:text-lg">
            {title}
          </h1>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-semibold ${statusTone}`}>
          <span aria-hidden="true" className={`size-2 rounded-full ${live ? 'bg-red-600' : connected ? 'bg-emerald-700' : 'bg-amber-600'}`} />
          {matchStatus}
        </span>
      </div>

      <div className={`grid gap-3 px-4 py-3 sm:px-6 ${compact ? '' : 'sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] sm:gap-6 sm:py-5'}`}>
        <div className="min-w-0 space-y-2.5">
          {innings.map(row => (
            <div key={row.number} className={`flex min-w-0 items-center gap-2.5 ${row.active ? 'text-kb-ink' : 'text-slate-600'}`}>
              {!compact && <span aria-hidden="true" className={`flex size-9 shrink-0 items-center justify-center rounded-md text-sm font-extrabold ${row.color === 'green' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'}`}>{row.initials}</span>}
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-semibold sm:text-[15px]">{compact ? row.short : row.name}</p>
                {!compact && <p className="text-xs text-slate-600">{row.active && !complete && !inningsBreak ? 'Batting' : row.data ? 'Innings complete' : row.number === 1 && active?.number === 2 ? 'Score unavailable' : 'Yet to bat'}</p>}
              </div>
              {row.data ? (
                <div className="shrink-0 text-right tabular-nums">
                  <span className={`font-extrabold tracking-tight ${row.active && !compact ? 'text-2xl sm:text-3xl' : 'text-lg'}`}>{row.data.total_runs}/{row.data.wickets}</span>
                  <span className="ml-1.5 whitespace-nowrap text-xs text-slate-600">({row.data.overs} ov)</span>
                </div>
              ) : <span className="shrink-0 text-xs text-slate-600">{!row.active && row.number === 2 && innings[0].data ? 'Yet to bat' : '—'}</span>}
            </div>
          ))}
          <p className="rounded-md bg-emerald-50 px-3 py-2 text-sm font-semibold leading-snug text-emerald-900">{context}</p>
        </div>
        {!compact && <div className="min-w-0 border-t border-kb-line pt-3 sm:border-t-0 sm:border-l sm:pl-6 sm:pt-0">
          <div className="grid grid-cols-2 gap-x-3 gap-y-2 tabular-nums">
            <p className="text-xs text-slate-600">Run rate <strong className="ml-1 text-sm text-kb-ink">{active?.data ? formatRunRate(active.data.run_rate) : '—'}</strong></p>
            <p className="text-xs text-slate-600">Extras <strong className="ml-1 text-sm text-kb-ink">{Number.isInteger(active?.data?.extras) ? active.data.extras : '—'}</strong></p>
            {target !== null && <p className="text-xs text-slate-600">Target: <strong className="ml-1 text-sm text-kb-ink">{target}</strong></p>}
            {active?.data && <p className="text-xs text-slate-600">Overs <strong className="ml-1 text-sm text-kb-ink">{active.data.overs}{maxOvers !== null && ` / ${maxOvers}`}</strong></p>}
            {!complete && ballsRemaining !== null && <p className="text-xs text-slate-600">Balls left <strong className="ml-1 text-sm text-kb-ink">{ballsRemaining}</strong></p>}
            {requiredRate !== null && <p className="text-xs text-slate-600">Required rate <strong className="ml-1 text-sm text-kb-ink">{formatRunRate(requiredRate)}</strong></p>}
          </div>
          {over.length > 0 && <div className="mt-3">
            <p className="mb-1.5 text-xs font-semibold text-slate-600">This over</p>
            <ol aria-label="Current over deliveries" className="flex flex-wrap items-center gap-1.5">
              {over.map(ball => {
                const meta = getEventMeta(ball.event_type, ball.runs);
                const notation = formatBallNotation(ball.over_number, ball.ball_number);
                return <li key={ball.seq} aria-label={notation !== '—' ? `Ball ${notation}: ${meta.label}` : meta.label} title={`${notation} — ${meta.label}`}
                  className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full border px-1.5 text-xs font-bold tabular-nums ${meta.badgeClass}`}>
                  <span aria-hidden="true">{meta.shortLabel}</span>
                </li>;
              })}
            </ol>
          </div>}
        </div>}
      </div>
      {!compact && <div className="flex flex-wrap items-center gap-2 border-t border-kb-line px-4 py-2 sm:px-6">
        {typeof onNavigateSection === 'function' && <>
          <button type="button" onClick={() => onNavigateSection('predict')} className="inline-flex min-h-[40px] items-center rounded-md bg-kb-accent px-3 text-sm font-semibold text-white hover:bg-emerald-800">Predict Over</button>
          <button type="button" onClick={() => onNavigateSection('ai')} className="inline-flex min-h-[40px] items-center rounded-md border border-kb-line px-3 text-sm font-semibold text-kb-accent hover:bg-emerald-50">Ask AI</button>
        </>}
        <details className="ml-auto text-xs text-slate-600">
          <summary className="cursor-pointer py-2">Match details</summary>
          <p className="pb-2">Match ID: <span>{matchId}</span> · Seq #{lastSeq}</p>
          {isDemo && <p className="max-w-52 pb-2">Fictional team names; scores come from the simulator.</p>}
        </details>
      </div>}
    </section>
  );
}
