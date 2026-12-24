import { SUPPORTED_SUMMARY_INNINGS } from '../../services/aiApi.js';
import StatusBanner from '../ui/StatusBanner.jsx';

/**
 * Displays the AI-generated summary for innings 1 or 2 fetched from the backend.
 * Never generates summaries or invents statistics client-side.
 */
export default function InningsSummaryCard({
  selectedInnings = 1,
  onSelectInnings,
  summary = '',
  loading = false,
  error = '',
  onRefresh,
}) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
          Innings Summary
        </h3>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="Select innings summary"
            className="inline-flex rounded-lg border border-slate-700 bg-slate-900 p-0.5"
          >
            {SUPPORTED_SUMMARY_INNINGS.map((inningsNumber) => {
              const isSelected = selectedInnings === inningsNumber;
              return (
                <button
                  key={inningsNumber}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onSelectInnings?.(inningsNumber)}
                  className={`inline-flex min-h-[40px] min-w-[44px] items-center justify-center rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    isSelected
                      ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  Inn {inningsNumber}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => onRefresh?.()}
            disabled={loading}
            aria-label={`Refresh innings ${selectedInnings} summary`}
            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            Refresh
          </button>
        </div>
      </div>

      <div className="mt-3">
        {loading ? (
          <StatusBanner
            variant="loading"
            title={`Generating Innings ${selectedInnings} summary...`}
          />
        ) : error ? (
          <StatusBanner
            variant="error"
            title="Summary unavailable"
            message={error}
            onRetry={() => onRefresh?.()}
          />
        ) : summary ? (
          <p className="whitespace-pre-wrap break-words text-sm leading-6 text-slate-200">
            {summary}
          </p>
        ) : (
          <p className="text-sm text-slate-400">
            No summary available yet for Innings {selectedInnings}.
          </p>
        )}
      </div>
    </div>
  );
}
