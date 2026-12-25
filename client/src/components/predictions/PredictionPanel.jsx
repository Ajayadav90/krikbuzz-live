import { useEffect, useId, useMemo, useState } from 'react';
import { formatOverLabel } from '../../lib/formatters.js';
import {
  PREDICTION_BUCKETS,
  getNextEligibleTarget,
} from '../../hooks/usePredictions.js';
import { getInningsViewModel } from '../../lib/matchState.js';
import StatusBanner from '../ui/StatusBanner.jsx';

/**
 * Over prediction form + rules + authenticated personal prediction history.
 * - Keeps API `over` zero-based; displays human-readable labels via formatOverLabel().
 * - Never calculates prediction points client-side (backend remains authoritative).
 * - Guides signed-out users to the existing AuthModal.
 */
export default function PredictionPanel({
  status,
  score,
  balls,
  roundNumber = 1,
  isAuthenticated,
  onOpenAuth,
  myPredictions,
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
  const radioGroupName = useId();
  const [selectedBucket, setSelectedBucket] = useState('6-10');

  const latestBall = Array.isArray(balls) && balls.length > 0 ? balls[0] : null;
  const viewModel = useMemo(() => getInningsViewModel(score), [score]);
  const isMatchComplete = Boolean(viewModel?.isMatchComplete);
  const target = useMemo(
    () => getNextEligibleTarget({ status, score, balls }),
    [status, score, balls]
  );

  const roundPredictions = useMemo(
    () => Array.isArray(myPredictions)
      ? myPredictions.filter((p) => (p.round_number ?? 1) === roundNumber)
      : [],
    [myPredictions, roundNumber]
  );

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
  useEffect(() => {
    // Clear stale "Saved" banner when the target over advances, but preserve
    // any rejection error (e.g. 409 race) and the user's selected bucket draft.
    if (typeof onClearSuccess === 'function') {
      onClearSuccess();
    }
  }, [targetKey, onClearSuccess]);

  async function handleSubmit(event) {
    event.preventDefault();
    if (!isAuthenticated || !target || existingForTarget || isSubmitting) {
      return;
    }
    await onSubmitPrediction({
      innings: target.innings,
      over: target.over,
      bucket: selectedBucket,
    });
  }

  return (
    <section
      id="section-predict"
      aria-labelledby={headingId}
      className="scroll-mt-32 rounded-2xl border border-slate-800 bg-slate-900/75 p-5 shadow-lg shadow-black/20 lg:scroll-mt-20"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
            Predictions
          </p>
          <h2 id={headingId} className="mt-1 text-lg font-semibold text-white">
            Predict Next Over
          </h2>
        </div>
        {target && (
          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200">
            Inn {target.innings} · {formatOverLabel(target.over)}
          </span>
        )}
      </div>

      {/* Verified backend scoring rules */}
      <p className="mt-2.5 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs leading-5 text-slate-300">
        <strong className="text-white">Scoring:</strong> Exact bucket ={' '}
        <span className="font-mono font-semibold text-emerald-300">10 pts</span> ·
        Adjacent ={' '}
        <span className="font-mono font-semibold text-sky-300">3 pts</span> ·
        Other = <span className="font-mono text-slate-400">0 pts</span>. One prediction per
        over; locks when the over starts.
      </p>

      {/* Current over status */}
      {latestBall && (
        <p className="mt-3 text-xs text-slate-400">
          Current:{' '}
          <span className="font-medium text-slate-200">
            Innings {latestBall.innings}, {formatOverLabel(latestBall.over_number)}
          </span>{' '}
          (locked).
        </p>
      )}

      {!target ? (
        <div className="mt-4 space-y-3">
          <div className="rounded-xl border border-dashed border-slate-700/80 bg-slate-950/40 p-4 text-sm text-slate-400">
            {isMatchComplete
              ? 'Match completed — predictions are closed. Predictions reopen when the next demo round starts.'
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
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/55 p-4">
          <p className="text-sm text-slate-300">
            Sign in to predict runs in{' '}
            <span className="font-semibold text-white">
              Innings {target.innings}, {formatOverLabel(target.over)}
            </span>
            .
          </p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="mt-3 inline-flex min-h-[42px] items-center justify-center rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-emerald-400"
          >
            Sign in to submit predictions
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {existingForTarget ? (
            <div
              role="status"
              className="rounded-xl border border-emerald-500/35 bg-emerald-950/35 p-3.5 text-sm text-emerald-100"
            >
              You predicted{' '}
              <span className="font-mono font-bold text-white">
                {existingForTarget.bucket} runs
              </span>{' '}
              for Innings {target.innings}, {formatOverLabel(target.over)}.
            </div>
          ) : (
            <>
              <fieldset disabled={isSubmitting}>
                <legend className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Run bucket for Innings {target.innings}, {formatOverLabel(target.over)}
                </legend>
                <div className="mt-2 grid grid-cols-3 gap-1.5 sm:gap-2">
                  {PREDICTION_BUCKETS.map((option) => {
                    const checked = selectedBucket === option.value;
                    const compactLabel = option.value.replace('-', '–');
                    return (
                      <label
                        key={option.value}
                        className={`relative flex min-h-[48px] cursor-pointer items-center justify-center gap-1 rounded-xl border px-1.5 py-2.5 text-center font-semibold transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-emerald-400 sm:gap-1.5 sm:px-2 ${
                          checked
                            ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100'
                            : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-500 hover:text-white'
                        } ${isSubmitting ? 'cursor-not-allowed opacity-60' : ''}`}
                      >
                        <input
                          type="radio"
                          name={radioGroupName}
                          value={option.value}
                          checked={checked}
                          onChange={() => {
                            setSelectedBucket(option.value);
                            onClearFeedback?.();
                          }}
                          className="sr-only"
                        />
                        {checked && (
                          <svg
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0 text-emerald-300"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="m5 13 4 4L19 7" />
                          </svg>
                        )}
                        <span className="whitespace-nowrap font-mono text-xs sm:text-sm">
                          {compactLabel}
                          <span className="sr-only sm:not-sr-only"> runs</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSubmitting
                  ? 'Submitting...'
                  : `Lock in ${selectedBucket} for ${formatOverLabel(target.over)}`}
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
        <div className="mt-5 border-t border-slate-800 pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">My Predictions</h3>
            <button
              type="button"
              onClick={() => onRefreshPredictions?.()}
              disabled={predictionsLoading}
              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            >
              Refresh
            </button>
          </div>

          {predictionsLoading ? (
            <p className="mt-3 text-sm text-slate-400">Loading your predictions...</p>
          ) : predictionsError ? (
            <StatusBanner
              variant="error"
              title="Could not load predictions"
              message={predictionsError}
              onRetry={() => onRefreshPredictions?.()}
              className="mt-3"
            />
          ) : roundPredictions.length === 0 ? (
            <p className="mt-3 rounded-xl border border-dashed border-slate-700/80 bg-slate-950/40 p-3 text-center text-xs text-slate-400">
              You have not submitted any predictions for this match yet.
            </p>
          ) : (
            <ul
              aria-label="Your prediction history"
              className="mt-3 max-h-60 space-y-2 overflow-y-auto pr-1"
            >
              {[...roundPredictions].reverse().map((p) => {
                const isScored = p.scored_at !== null && p.scored_at !== undefined;
                return (
                  <li
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-slate-950/60 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">
                        {formatOverLabel(p.over_number)}
                      </span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        Inn {p.innings}
                      </span>
                      <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono font-medium text-slate-200">
                        {p.bucket}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                      {isScored ? (
                        <>
                          <span className="text-slate-400">
                            {p.actual_runs}r ({p.actual_bucket})
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 font-semibold ${
                              p.points === 10
                                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                                : p.points === 3
                                  ? 'border-sky-500/45 bg-sky-500/15 text-sky-300'
                                  : 'border-slate-700 bg-slate-800 text-slate-300'
                            }`}
                          >
                            +{p.points} pts
                          </span>
                        </>
                      ) : (
                        <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-300">
                          Pending
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
