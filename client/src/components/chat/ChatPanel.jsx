import { useEffect, useId, useRef, useState } from 'react';
import { formatTimestamp } from '../../lib/formatters.js';
import { MAX_CHAT_MESSAGE_LENGTH } from '../../services/chatApi.js';
import StatusBanner from '../ui/StatusBanner.jsx';

function getLiveStatusLabel(wsStatus) {
  if (wsStatus === 'connected') {
    return { label: 'Live', className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300', dot: 'bg-emerald-400' };
  }
  if (wsStatus === 'reconnecting' || wsStatus === 'connecting') {
    return { label: 'Syncing', className: 'border-amber-500/40 bg-amber-500/10 text-amber-300', dot: 'bg-amber-400' };
  }
  return { label: 'Live paused', className: 'border-slate-700 bg-slate-900 text-slate-300', dot: 'bg-slate-400' };
}

function getSendBannerVariant(sendErrorKind) {
  if (sendErrorKind === 'rate_limit') return 'offline';
  if (sendErrorKind === 'unavailable') return 'offline';
  return 'error';
}

function getSendBannerTitle(sendErrorKind) {
  if (sendErrorKind === 'moderation') return 'Message blocked by moderation';
  if (sendErrorKind === 'rate_limit') return 'Rate limit reached';
  if (sendErrorKind === 'unavailable') return 'Moderation temporarily unavailable';
  if (sendErrorKind === 'validation') return 'Check your message';
  return 'Message not sent';
}

/**
 * Responsive moderated live match chat panel.
 * - Public chat history loads without authentication.
 * - Signed-out users see a Sign in CTA instead of an active composer.
 * - Draft is cleared ONLY on confirmed HTTP 201; preserved on 422/429/503/network errors.
 * - Uses existing WebSocket connection via parent hook (zero second socket).
 */
export default function ChatPanel({
  messages = [],
  historyLoading = false,
  historyError = '',
  isSending = false,
  sendError = '',
  sendErrorKind = null,
  cooldownSeconds = 0,
  isAuthenticated = false,
  currentUserId = null,
  wsStatus = 'connecting',
  onOpenAuth = null,
  onSendMessage = null,
  onRefreshHistory = null,
  onClearSendError = null,
}) {
  const headingId = useId();
  const inputId = useId();
  const [draft, setDraft] = useState('');
  const listRef = useRef(null);
  const shouldStickRef = useRef(true);

  const liveBadge = getLiveStatusLabel(wsStatus);
  const isCoolingDown = cooldownSeconds > 0;
  const trimmedDraftLength = draft.trim().length;
  const canSend =
    isAuthenticated &&
    !isSending &&
    !isCoolingDown &&
    trimmedDraftLength > 0 &&
    trimmedDraftLength <= MAX_CHAT_MESSAGE_LENGTH;

  // Clear local draft on logout so a different user never inherits unsent text.
  useEffect(() => {
    if (!isAuthenticated) {
      setDraft('');
    }
  }, [isAuthenticated]);

  // Keep scrolled to newest messages only when user is already near the bottom.
  useEffect(() => {
    const el = listRef.current;
    if (!el || !shouldStickRef.current) {
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  function handleListScroll() {
    const el = listRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldStickRef.current = distanceFromBottom < 72;
  }

  async function submitDraft() {
    if (!isAuthenticated || isSending || isCoolingDown) {
      return;
    }
    shouldStickRef.current = true;
    const result = await onSendMessage?.(draft);
    if (result?.ok) {
      setDraft('');
    }
  }

  function handleSubmit(event) {
    event.preventDefault();
    submitDraft();
  }

  function handleKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitDraft();
    }
  }

  return (
    <section
      id="section-chat"
      aria-labelledby={headingId}
      className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5 shadow-lg shadow-black/20"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Community
          </p>
          <h2 id={headingId} className="mt-1 text-lg font-semibold text-white">
            Live Match Chat
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${liveBadge.className}`}
          >
            <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${liveBadge.dot}`} />
            {liveBadge.label}
          </span>
          <button
            type="button"
            onClick={() => onRefreshHistory?.()}
            disabled={historyLoading}
            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            Refresh
          </button>
        </div>
      </div>

      {/* History error / loading / message list */}
      {historyError ? (
        <StatusBanner
          variant="error"
          title="Could not load chat history"
          message={historyError}
          onRetry={() => onRefreshHistory?.()}
          className="mt-4"
        />
      ) : historyLoading && messages.length === 0 ? (
        <p className="mt-4 text-sm text-slate-400">Loading chat messages...</p>
      ) : messages.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-700/80 bg-slate-950/40 p-5 text-center text-sm text-slate-400">
          No messages yet. Join the match conversation once signed in.
        </div>
      ) : (
        <ol
          ref={listRef}
          onScroll={handleListScroll}
          aria-label="Match chat messages"
          className="mt-4 max-h-72 space-y-2.5 overflow-y-auto rounded-xl border border-slate-800/80 bg-slate-950/50 p-3"
        >
          {messages.map((msg) => {
            const isOwn = Boolean(currentUserId && msg.user_id === currentUserId);
            const timeLabel = formatTimestamp(msg.created_at);
            return (
              <li
                key={msg.id}
                className={`rounded-xl border px-3 py-2 text-sm ${
                  isOwn
                    ? 'border-emerald-500/30 bg-emerald-950/30'
                    : 'border-slate-800/80 bg-slate-900/75'
                }`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold text-emerald-300">
                    {msg.author_name || 'Fan'}
                    {isOwn && (
                      <span className="ml-1.5 text-[10px] font-medium uppercase text-slate-400">
                        You
                      </span>
                    )}
                  </span>
                  {timeLabel !== '—' && (
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                      {timeLabel}
                    </span>
                  )}
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-slate-100">
                  {msg.text}
                </p>
              </li>
            );
          })}
        </ol>
      )}

      {/* Composer or Sign-in CTA */}
      {!isAuthenticated ? (
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/55 p-3.5">
          <p className="text-xs text-slate-300">
            Sign in to send AI-moderated messages to this match room.
          </p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="mt-2.5 inline-flex min-h-[40px] items-center justify-center rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-emerald-400"
          >
            Sign in to send messages
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-2.5">
          {sendError && (
            <StatusBanner
              variant={getSendBannerVariant(sendErrorKind)}
              title={getSendBannerTitle(sendErrorKind)}
              message={
                sendErrorKind === 'rate_limit' && isCoolingDown
                  ? `You're sending messages too quickly. Please wait ${cooldownSeconds}s before trying again.`
                  : sendError
              }
              retryLabel={sendErrorKind === 'unavailable' ? 'Retry' : undefined}
              onRetry={sendErrorKind === 'unavailable' && !isSending ? submitDraft : null}
            />
          )}

          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={inputId}
                className="text-xs font-semibold uppercase tracking-wide text-slate-400"
              >
                Message
              </label>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {draft.length}/{MAX_CHAT_MESSAGE_LENGTH}
              </span>
            </div>
            <textarea
              id={inputId}
              rows={2}
              maxLength={MAX_CHAT_MESSAGE_LENGTH}
              disabled={isSending}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                if (sendError && sendErrorKind !== 'rate_limit') {
                  onClearSendError?.();
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder="Share your reaction to the match..."
              className="mt-1.5 block w-full resize-none rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 disabled:opacity-60"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-[11px] text-slate-400">
              AI moderated · 5 msgs / 10s
            </span>
            <button
              type="submit"
              disabled={!canSend}
              className="inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSending
                ? 'Sending...'
                : isCoolingDown
                  ? `Wait ${cooldownSeconds}s`
                  : 'Send'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
