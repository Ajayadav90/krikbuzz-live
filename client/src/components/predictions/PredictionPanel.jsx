import { useEffect, useId, useMemo, useState } from 'react';
import { formatOverLabel } from '../../lib/formatters.js';
import { getNextEligibleTarget } from '../../hooks/usePredictions.js';
import { buildCombinedPredictionPayload, formatPredictionRange, predictionAccuracy, predictionDraftEntry, predictionOutcome, EVENT_PREDICTION_OPTIONS, formatPredictionEvent, mergePredictionHistory } from '../../lib/predictionEntry.js';
import { getInningsViewModel } from '../../lib/matchState.js';
import { getInningsLabel } from '../../lib/matchPresentation.js';
import StatusBanner from '../ui/StatusBanner.jsx';

/**
 * Over prediction form + rules + authenticated personal prediction history.
 * - Keeps API `over` zero-based; displays human-readable labels via formatOverLabel().
 * - Never calculates prediction points client-side (backend remains authoritative).
 * - Guides signed-out users to the existing AuthModal.
 */
export default function PredictionPanel({
  matchId,
  fixture,
  status,
  score,
  balls,
  roundNumber = 1,
  isAuthenticated,
  onOpenAuth,
  myPredictions = [],
  myEventPredictions = [],
  historyReady = true,
  predictionsLoading,
  predictionsError,
  isSubmitting,
  submitError,
  submitSuccess,
  onSubmitPrediction,
  onRefreshPredictions,
  onClearFeedback,
  onClearSuccess,
}) {
  const headingId = useId();
  const estimateId = useId();
  const estimateHelpId = useId();
  const eventGroupId = useId();
  const [draft, setDraft] = useState({ targetKey: '', value: '', event: null });

  const latestBall = Array.isArray(balls) && balls.length > 0 ? balls[0] : null;
  const viewModel = useMemo(() => getInningsViewModel(score), [score]);
  const isMatchComplete = Boolean(viewModel?.isMatchComplete);
  const target = useMemo(
    () => status === 'connected' ? getNextEligibleTarget({ status, score, balls }) : null,
    [status, score, balls]
  );

  const roundPredictions = useMemo(
    () => Array.isArray(myPredictions)
      ? myPredictions.filter((p) => (p.round_number ?? 1) === roundNumber)
      : [],
    [myPredictions, roundNumber]
  );

  const accuracy = useMemo(() => predictionAccuracy(roundPredictions), [roundPredictions]);
  const history = useMemo(() => mergePredictionHistory(roundPredictions, myEventPredictions, roundNumber),
    [roundPredictions, myEventPredictions, roundNumber]);
  const eventPoints = history.reduce((sum, row) => sum + (row.event?.scored_at ? row.event.points : 0), 0);
  const runPoints = history.reduce((sum, row) => sum + (row.run?.scored_at ? row.run.points : 0), 0);
  const existingEvent = target && history.find(row => row.innings === target.innings && row.over_number === target.over)?.event;

  const existingForTarget = useMemo(() => {
    if (!target || !isAuthenticated) {
      return null;
    }
    return (
      roundPredictions.find(
        (p) => p.innings === target.innings && p.over_number === target.over
      ) || null
    );
  }, [target, isAuthenticated, roundPredictions]);

  const targetKey = target ? `${roundNumber}:${target.innings}:${target.over}` : 'none';
  const estimateValue = draft.targetKey === targetKey ? draft.value : '';
  const eventChoice = draft.targetKey === targetKey ? draft.event : null;
  const entry = predictionDraftEntry(draft, targetKey);
  const invalidEstimate = estimateValue !== '' && !entry;
  useEffect(() => {
    // Clear stale "Saved" banner when the target over advances, but preserve
    // any rejection error (e.g. 409 race). A run draft is bound to its target
    // and never carried automatically into a different over or match.
    if (typeof onClearSuccess === 'function') {
      onClearSuccess();
    }
  }, [targetKey, onClearSuccess]);

  async function handleSubmit(event) {
    event.preventDefault();
    if (!isAuthenticated || status !== 'connected' || !target || existingForTarget || isSubmitting || !historyReady || predictionsError) {
      return;
    }
    const payload = buildCombinedPredictionPayload(target, targetKey, existingEvent ? { ...draft, event: null } : draft, roundNumber);
    if (payload) await onSubmitPrediction(payload);
  }

  return (
    <section
      id="section-predict"
      aria-labelledby={headingId}
      className="scroll-mt-32 rounded-lg border border-kb-line bg-white p-4 sm:p-5 lg:scroll-mt-20"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id={headingId} className="mt-1 text-lg font-semibold text-slate-900">
            Predict Next Over
          </h2>
        </div>
        {target && (
          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
            {getInningsLabel(matchId, target.innings, true, fixture)} · {formatOverLabel(target.over)}
          </span>
        )}
      </div>

      <div className="mt-2.5 rounded-lg border border-kb-line bg-kb-soft px-3 py-3 text-xs text-slate-700">
        <div className="grid grid-cols-3 gap-2">
          <div><strong className="block text-emerald-700">+10 pts</strong>Correct range</div>
          <div><strong className="block text-sky-700">+3 pts</strong>Near miss</div>
          <div><strong className="block text-slate-700">0 pts</strong>Other miss</div>
        </div>
        <details className="mt-1">
          <summary className="min-h-[40px] cursor-pointer py-3 font-medium text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600">How scoring works</summary>
          <p className="leading-5">Contest rules score the ranges 0–5, 6–10 and 11+. A near miss is an adjacent, incorrect range that earns partial credit. Only a matching range counts as correct.</p>
          <p className="mt-1 leading-5">Example: if the actual over scores 8 runs, a 5-run estimate (range 0–5) is a near miss and a 9-run estimate (range 6–10) is correct.</p>
          <p className="mt-1 leading-5">An optional event earns 5 points if it occurs at least once in the over, otherwise 0. Four and Six mean recorded FOUR and SIX events, not runs added as extras. Event points are added to runs points on the combined leaderboard.</p>
          <p className="mt-1 leading-5">One prediction per over; entries lock when its first delivery starts, including wides and no-balls. Results settle when the over or innings ends.</p>
        </details>
      </div>

      {/* Current over status */}
      {latestBall && (
        <p className="mt-3 text-xs text-slate-600">
          Current:{' '}
          <span className="font-medium text-slate-800">
            {getInningsLabel(matchId, latestBall.innings, false, fixture)}, {formatOverLabel(latestBall.over_number)}
          </span>{' '}
          (locked).
        </p>
      )}

      {!target ? (
        <div className="mt-4 space-y-3">
          <div className="rounded-lg border border-dashed border-kb-line bg-kb-soft p-4 text-sm text-slate-600">
            {isMatchComplete
              ? 'Match completed — predictions are closed. Predictions reopen when the next match starts.'
              : status === 'connected'
                ? 'No upcoming eligible over is currently available for predictions.'
                : 'Waiting for live match state to determine the next eligible over.'}
          </div>
          {submitError && (
            <StatusBanner
              variant="error"
              title="Prediction rejected"
              message={submitError}
            />
          )}
        </div>
      ) : !isAuthenticated ? (
        <div className="mt-4 rounded-lg border border-kb-line bg-kb-soft p-4">
          <p className="text-sm text-slate-700">
            Sign in to predict runs and events in{' '}
            <span className="font-semibold text-slate-900">
              {getInningsLabel(matchId, target.innings, false, fixture)}, {formatOverLabel(target.over)}
            </span>
            .
          </p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="mt-3 inline-flex min-h-[42px] items-center justify-center rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-800"
          >
            Sign in to submit predictions
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {existingForTarget ? (
            <div
              role="status"
              className="rounded-lg border border-emerald-500/35 bg-emerald-50 p-3.5 text-sm text-emerald-700"
            >
              You predicted{' '}
              <span className="font-mono font-bold text-slate-900">
                {formatPredictionRange(existingForTarget.bucket)} runs
              </span>{' '}
              for {getInningsLabel(matchId, target.innings, false, fixture)}, {formatOverLabel(target.over)}.
              <p className="mt-1 font-medium">Event: {existingEvent ? formatPredictionEvent(existingEvent.event_type) : 'Skipped'}</p>
            </div>
          ) : predictionsError ? (
            <div className="rounded-lg bg-kb-soft p-3 text-sm text-slate-700">Refresh your prediction history before submitting.</div>
          ) : !historyReady ? (
            <p role="status" className="text-sm text-slate-600">Checking your predictions for this match…</p>
          ) : (
            <>
              <fieldset disabled={isSubmitting}>
                <label htmlFor={estimateId} className="block text-sm font-semibold text-slate-900">
                  How many runs will be scored?
                </label>
                <div className="mt-2 flex items-center gap-3">
                  <input
                    id={estimateId}
                    name="runEstimate"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]+"
                    maxLength={16}
                    required
                    autoComplete="off"
                    placeholder="e.g. 8"
                    value={estimateValue}
                    aria-describedby={estimateHelpId}
                    aria-invalid={invalidEstimate}
                    onChange={(event) => {
                      setDraft({ targetKey, value: event.target.value, event: eventChoice });
                      onClearFeedback?.();
                    }}
                    className="min-h-[48px] min-w-0 w-full rounded-lg border border-kb-line bg-white px-3 text-base font-semibold tabular-nums text-slate-900 placeholder:font-normal placeholder:text-slate-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-60"
                  />
                  <span className="shrink-0 text-sm font-medium text-slate-600">runs</span>
                </div>
                <div id={estimateHelpId} className="mt-2 rounded-lg border border-kb-line bg-kb-soft p-3 text-xs leading-5 text-slate-700" aria-live="polite">
                  {invalidEstimate ? (
                    <p className="font-medium text-rose-700">Enter a non-negative whole number.</p>
                  ) : entry ? (
                    <p className="font-semibold text-emerald-800">Your entry: {entry.runs} runs → {formatPredictionRange(entry.bucket)} runs</p>
                  ) : (
                    <p>Enter your own estimate for the upcoming over, including extras.</p>
                  )}
                  <p>Official scoring is based on the submitted range, not the exact number.</p>
                </div>
              </fieldset>

              {existingEvent ? (
                <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">Event already saved: {formatPredictionEvent(existingEvent.event_type)}. Add your runs estimate above.</p>
              ) : (
                <fieldset disabled={isSubmitting}>
                  <legend className="text-sm font-semibold text-slate-900">What event do you expect? <span className="font-normal text-slate-500">(optional)</span></legend>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {[...EVENT_PREDICTION_OPTIONS, [null, 'Skip event']].map(([value, label]) => (
                      <label key={value ?? 'skip'} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium focus-within:ring-2 focus-within:ring-emerald-600 ${eventChoice === value ? 'border-emerald-600 bg-emerald-50 text-emerald-800' : 'border-kb-line text-slate-700'}`}>
                        <input type="radio" name={eventGroupId} value={value ?? ''} checked={eventChoice === value}
                          onChange={() => { setDraft({ targetKey, value: estimateValue, event: value }); onClearFeedback?.(); }}
                          className="accent-emerald-700" />
                        {label}
                      </label>
                    ))}
                  </div>
                  <p className="mt-2 text-xs leading-5 text-slate-600">If your selected event happens in this over: +5. Otherwise: 0.</p>
                </fieldset>
              )}
              <div className="flex items-center justify-between rounded-lg bg-kb-soft px-3 py-2 text-sm text-slate-700">
                <span>Maximum possible points</span>
                <strong className="text-base tabular-nums text-emerald-700">{eventChoice || existingEvent ? 15 : 10}</strong>
              </div>
              <button
                type="submit"
                disabled={isSubmitting || !entry}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSubmitting
                  ? 'Submitting...'
                  : 'Lock in prediction'}
              </button>
            </>
          )}

          {submitError && (
            <StatusBanner
              variant="error"
              title="Prediction rejected"
              message={submitError}
            />
          )}
          {submitSuccess && !submitError && (
            <StatusBanner
              variant="success"
              title="Saved"
              message={submitSuccess}
            />
          )}
        </form>
      )}

      {/* Authenticated personal prediction history */}
      {isAuthenticated && (
        <div className="mt-5 border-t border-kb-line pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">My Predictions</h3>
            <button
              type="button"
              onClick={() => onRefreshPredictions?.()}
              disabled={predictionsLoading}
              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-kb-line bg-kb-soft px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-kb-soft disabled:opacity-50"
            >
              Refresh
            </button>
          </div>

          {predictionsLoading ? (
            <p className="mt-3 text-sm text-slate-600">Loading your predictions...</p>
          ) : predictionsError ? (
            <StatusBanner
              variant="error"
              title="Could not load predictions"
              message={predictionsError}
              onRetry={() => onRefreshPredictions?.()}
              className="mt-3"
            />
          ) : !historyReady ? (
            <p role="status" className="mt-3 text-sm text-slate-600">Loading this match’s predictions…</p>
          ) : history.length === 0 ? (
            <p className="mt-3 rounded-lg border border-dashed border-kb-line bg-kb-soft p-3 text-center text-xs text-slate-600">
              You have not submitted any predictions for this match yet.
            </p>
          ) : (
            <>
              <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg bg-kb-soft px-3 py-2 text-xs text-slate-600">
                <div>Runs points<strong className="block text-lg tabular-nums text-slate-900">{runPoints}</strong></div>
                <div>Event points<strong className="block text-lg tabular-nums text-slate-900">{eventPoints}</strong></div>
                <div>This match<strong className="block text-lg tabular-nums text-emerald-700">{runPoints + eventPoints}</strong></div>
              </div>
              <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
                <span><strong className="text-emerald-700">{accuracy.correct}</strong> correct</span>
                <span><strong className="text-sky-700">{accuracy.near}</strong> near misses</span>
                <span><strong className="text-slate-900">{accuracy.miss}</strong> missed</span>
                <span><strong className="text-slate-900">{accuracy.pending}</strong> pending</span>
              </div>
              <ul
                aria-label="Your prediction history"
                className="mt-3 max-h-60 space-y-2 overflow-y-auto pr-1"
              >
                {[...history].reverse().map((row) => {
                  const p = row.run;
                  const event = row.event;
                  const outcome = p ? predictionOutcome(p) : null;
                  const allScored = (!p || p.scored_at) && (!event || event.scored_at);
                  const points = (p?.scored_at ? p.points : 0) + (event?.scored_at ? event.points : 0);
                  return (
                    <li key={row.key} className="rounded-lg border border-kb-line bg-kb-soft px-3 py-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">{getInningsLabel(matchId, row.innings, true, fixture)} · {formatOverLabel(row.over_number)}</span>
                        <span className="font-semibold tabular-nums text-emerald-700">{allScored ? `${points} pts total` : 'Pending'}</span>
                      </div>
                      {p && (
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-slate-700">Runs: {formatPredictionRange(p.bucket)}{p.scored_at && ` · Actual ${p.actual_runs} (${formatPredictionRange(p.actual_bucket)})`}</span>
                          {p.scored_at ? (
                            <span className={`rounded-full border px-2 py-0.5 font-semibold ${outcome.kind === 'correct' ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-700' : outcome.kind === 'near' ? 'border-sky-500/45 bg-sky-500/15 text-sky-700' : 'border-kb-line text-slate-700'}`}>
                              {outcome.label} · {p.points > 0 ? '+' : ''}{p.points} pts
                            </span>
                          ) : <span className="text-slate-600">Awaiting result</span>}
                        </div>
                      )}
                      {event ? (
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-slate-700">Event: {formatPredictionEvent(event.event_type)}</span>
                          <span className={event.scored_at && event.points ? 'font-semibold text-emerald-700' : 'text-slate-600'}>{event.scored_at ? event.points ? 'Correct · +5 pts' : 'Incorrect · 0 pts' : 'Awaiting result'}</span>
                        </div>
                      ) : <p className="mt-1 text-slate-500">Event: Skipped</p>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
