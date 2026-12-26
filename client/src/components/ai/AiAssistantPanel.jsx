import { useId } from 'react';
import { MAX_ASK_QUESTION_LENGTH } from '../../services/aiApi.js';
import { formatTimestamp } from '../../lib/formatters.js';
import StatusBanner from '../ui/StatusBanner.jsx';
import InningsSummaryCard from './InningsSummaryCard.jsx';
import VoiceQuestionButton from './VoiceQuestionButton.jsx';

const EXAMPLE_QUESTIONS = Object.freeze([
  'How is the current innings progressing?',
  'Who is the top scorer?',
  'Who has taken the most wickets?',
  'What type of match is this?',
  'Which teams are playing?',
  'How many balls are left?',
  'How many fours and sixes have been scored?',
  'Which over was the highest-scoring so far?',
]);

function getErrorBannerTitle(kind) {
  if (kind === 'rate_limit') return 'Rate limit reached';
  if (kind === 'unavailable') return 'Assistant unavailable';
  if (kind === 'validation') return 'Check your question';
  return 'Could not answer question';
}

/**
 * Public AI Cricket Analyst panel combining innings summaries and match-grounded Q&A.
 * Distinct analyst layout (not a duplicate of public Fan chat).
 * Works without authentication.
 */
export default function AiAssistantPanel({
  matchId,
  fixture,
  question = '',
  onQuestionChange,
  qaHistory = [],
  isAsking = false,
  askError = '',
  askErrorKind = null,
  cooldownSeconds = 0,
  onAsk,
  onClearAskError,
  selectedInnings = 1,
  onSelectInnings,
  summary = '',
  summaryLoading = false,
  summaryError = '',
  onRefreshSummary,
}) {
  const headingId = useId();
  const inputId = useId();
  const isCoolingDown = cooldownSeconds > 0;
  const trimmedLength = question.trim().length;
  const canAsk =
    !isAsking &&
    !isCoolingDown &&
    trimmedLength > 0 &&
    trimmedLength <= MAX_ASK_QUESTION_LENGTH;

  function handleSubmit(event) {
    event.preventDefault();
    if (isAsking || isCoolingDown) {
      return;
    }
    onAsk?.();
  }

  function handleKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (isAsking || isCoolingDown) {
        return;
      }
      onAsk?.();
    }
  }

  return (
    <section
      id="section-ai"
      aria-labelledby={headingId}
      className="scroll-mt-32 rounded-lg border border-kb-line bg-white p-4 sm:p-5 lg:scroll-mt-20"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-sky-500/40 bg-sky-500/15 text-sky-700">
            <svg
              aria-hidden="true"
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3z" />
            </svg>
          </div>
          <div>
            <h2 id={headingId} className="mt-0.5 text-lg font-semibold text-slate-900">
              Ask the match
            </h2>
          </div>
        </div>
        <span className="rounded-full border border-kb-line bg-kb-soft px-2.5 py-1 text-[11px] font-medium text-slate-700">
          Match data only
        </span>
      </div>

      <p className="mt-2.5 text-xs leading-5 text-slate-600">
        Ask about scores, top scorers, wickets, overs or extras.
      </p>

      {/* Q&A conversation & composer first so summary outages never bury interactive AI */}
      <div className="mt-4 border-t border-kb-line pt-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
          Ask About This Match
        </h3>

        {qaHistory.length === 0 ? (
          <div className="mt-3 rounded-lg border border-dashed border-kb-line bg-kb-soft p-3.5">
            <p className="text-xs text-slate-600">
              Try a question:
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {EXAMPLE_QUESTIONS.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  disabled={isAsking || isCoolingDown}
                  onClick={() => onAsk?.(sample)}
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-kb-line bg-white px-3 py-2 text-left text-xs font-medium text-slate-800 transition-colors hover:border-sky-500/50 hover:text-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ol
            aria-label="AI analyst questions and answers"
            className="mt-3 max-h-72 space-y-3 overflow-y-auto pr-1"
          >
            {qaHistory.map((item) => (
              <li
                key={item.id}
                className="space-y-2 rounded-lg border border-kb-line bg-kb-soft p-3"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                    Question
                  </span>
                  <span className="font-mono text-[10px] text-slate-600 tabular-nums">
                    {formatTimestamp(item.createdAt)}
                  </span>
                </div>
                <p className="whitespace-pre-wrap break-words text-sm font-medium text-slate-900">
                  {item.question}
                </p>
                <div className="rounded-lg border border-sky-500/25 bg-sky-50 px-3 py-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-sky-700">
                    Analyst Answer
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-slate-900">
                    {item.answer}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        )}

        {/* Question composer */}
        <form onSubmit={handleSubmit} noValidate className="mt-3 space-y-2.5">
          {askError && (
            <StatusBanner
              variant={askErrorKind === 'rate_limit' || askErrorKind === 'unavailable' ? 'offline' : 'error'}
              title={getErrorBannerTitle(askErrorKind)}
              message={
                askErrorKind === 'rate_limit' && isCoolingDown
                  ? `You're asking questions too quickly. Please wait ${cooldownSeconds}s before trying again.`
                  : askError
              }
              retryLabel={askErrorKind === 'unavailable' || askErrorKind === 'error' ? 'Retry' : undefined}
              onRetry={
                (askErrorKind === 'unavailable' || askErrorKind === 'error') && !isAsking && !isCoolingDown
                  ? () => onAsk?.()
                  : null
              }
            />
          )}

          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={inputId}
                className="text-xs font-semibold uppercase tracking-wide text-slate-600"
              >
                Your Question
              </label>
              <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                {question.length}/{MAX_ASK_QUESTION_LENGTH}
              </span>
            </div>
            <textarea
              id={inputId}
              rows={2}
              maxLength={MAX_ASK_QUESTION_LENGTH}
              disabled={isAsking}
              value={question}
              onChange={(e) => {
                onQuestionChange?.(e.target.value);
                if (askError && askErrorKind !== 'rate_limit') {
                  onClearAskError?.();
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder="Ask about runs, wickets, overs, extras, or momentum..."
              className="mt-1.5 block w-full resize-none rounded-lg border border-kb-control bg-kb-soft px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-500 disabled:opacity-60"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <VoiceQuestionButton disabled={isAsking||isCoolingDown} onTranscript={text=>{
              onQuestionChange?.(text);
              if(askError&&askErrorKind!=='rate_limit')onClearAskError?.();
            }} />
            <span className="text-[11px] text-slate-600">10 questions / min</span>
            <button
              type="submit"
              disabled={!canAsk}
              className="inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-lg bg-sky-700 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isAsking
                ? 'Analyzing...'
                : isCoolingDown
                  ? `Wait ${cooldownSeconds}s`
                  : 'Ask AI'}
            </button>
          </div>
        </form>
      </div>

      {/* Innings summary card */}
      <div className="mt-4 border-t border-kb-line pt-4">
        <InningsSummaryCard matchId={matchId} fixture={fixture}
          selectedInnings={selectedInnings}
          onSelectInnings={onSelectInnings}
          summary={summary}
          loading={summaryLoading}
          error={summaryError}
          onRefresh={onRefreshSummary}
        />
      </div>
    </section>
  );
}
