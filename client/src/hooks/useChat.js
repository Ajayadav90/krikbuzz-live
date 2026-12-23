import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_CHAT_HISTORY_LIMIT,
  MAX_CHAT_MESSAGE_LENGTH,
  getChatHistoryRequest,
  sendChatMessageRequest,
} from '../services/chatApi.js';

export const MAX_CHAT_MESSAGES = 200;

export function isValidChatMessage(msg) {
  return Boolean(
    msg &&
      typeof msg === 'object' &&
      !Array.isArray(msg) &&
      typeof msg.id === 'string' &&
      msg.id.trim().length > 0 &&
      typeof msg.text === 'string'
  );
}

/**
 * Pure helper merging `existing` and `incoming` chat messages while preserving
 * existing order, deduplicating strictly by `message.id`, and keeping memory
 * bounded to the newest `maxMessages` entries.
 */
export function mergeChatMessages(
  existing = [],
  incoming = [],
  maxMessages = MAX_CHAT_MESSAGES
) {
  const seen = new Set();
  const merged = [];

  for (const list of [existing, incoming]) {
    if (!Array.isArray(list)) {
      continue;
    }
    for (const msg of list) {
      if (!isValidChatMessage(msg)) {
        continue;
      }
      if (seen.has(msg.id)) {
        continue;
      }
      seen.add(msg.id);
      merged.push(msg);
    }
  }

  if (maxMessages > 0 && merged.length > maxMessages) {
    return merged.slice(-maxMessages);
  }
  return merged;
}

/**
 * Manages public chat history loading, live WebSocket `chat` event merging with
 * ID deduplication (safe during history load), moderated message sending, and
 * `Retry-After` rate-limit cooldowns.
 */
export function useChat({
  matchId,
  isAuthenticated,
  historyLimit = DEFAULT_CHAT_HISTORY_LIMIT,
} = {}) {
  const [messages, setMessages] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');

  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sendErrorKind, setSendErrorKind] = useState(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  const sendingRef = useRef(false);
  const historyRequestRef = useRef(0);
  const wasCoolingDownRef = useRef(false);

  const refreshHistory = useCallback(
    async ({ signal } = {}) => {
      const requestId = ++historyRequestRef.current;
      setHistoryLoading(true);
      setHistoryError('');

      try {
        const data = await getChatHistoryRequest(matchId, {
          limit: historyLimit,
          signal,
        });
        if (requestId !== historyRequestRef.current) {
          return;
        }
        const history = Array.isArray(data?.messages) ? data.messages : [];
        // Put authoritative history first, then retain any live/sent messages that arrived mid-load.
        setMessages((current) => mergeChatMessages(history, current));
      } catch (err) {
        if (err?.name === 'AbortError' || requestId !== historyRequestRef.current) {
          return;
        }
        setHistoryError(err?.message || 'Unable to load chat messages.');
      } finally {
        if (requestId === historyRequestRef.current) {
          setHistoryLoading(false);
        }
      }
    },
    [matchId, historyLimit]
  );

  useEffect(() => {
    const controller = new AbortController();
    setMessages([]);
    refreshHistory({ signal: controller.signal });
    return () => controller.abort();
  }, [refreshHistory]);

  // Clear send error state when signing out.
  useEffect(() => {
    if (!isAuthenticated) {
      wasCoolingDownRef.current = false;
      setSendError('');
      setSendErrorKind(null);
      setCooldownSeconds(0);
    }
  }, [isAuthenticated]);

  // Tick down real server-provided Retry-After cooldown (pure updater; no side effects).
  useEffect(() => {
    if (cooldownSeconds <= 0) {
      return undefined;
    }
    const timer = setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSeconds > 0]);

  // Clear only the rate-limit banner once an active cooldown expires.
  useEffect(() => {
    if (cooldownSeconds > 0) {
      wasCoolingDownRef.current = true;
      return;
    }
    if (!wasCoolingDownRef.current) {
      return;
    }
    wasCoolingDownRef.current = false;
    if (sendErrorKind === 'rate_limit') {
      setSendError('');
      setSendErrorKind(null);
    }
  }, [cooldownSeconds, sendErrorKind]);

  const appendLiveMessage = useCallback((event) => {
    const msg = event?.message;
    if (!isValidChatMessage(msg)) {
      return;
    }
    setMessages((prev) => mergeChatMessages(prev, [msg]));
  }, []);

  const clearSendError = useCallback(() => {
    setSendError('');
    setSendErrorKind(null);
  }, []);

  const sendMessage = useCallback(
    async (rawText) => {
      if (!isAuthenticated || sendingRef.current || cooldownSeconds > 0) {
        return { ok: false };
      }

      const text = typeof rawText === 'string' ? rawText.trim() : '';
      if (text.length === 0) {
        setSendError('Please enter a message before sending.');
        setSendErrorKind('validation');
        return { ok: false };
      }
      if (text.length > MAX_CHAT_MESSAGE_LENGTH) {
        setSendError(`Message must be at most ${MAX_CHAT_MESSAGE_LENGTH} characters.`);
        setSendErrorKind('validation');
        return { ok: false };
      }

      sendingRef.current = true;
      setIsSending(true);
      setSendError('');
      setSendErrorKind(null);

      try {
        const data = await sendChatMessageRequest(matchId, { text });
        if (isValidChatMessage(data?.message)) {
          setMessages((prev) => mergeChatMessages(prev, [data.message]));
        }
        return { ok: true, message: data?.message ?? null };
      } catch (err) {
        const status = err?.status ?? 0;
        const code = err?.code ?? '';

        if (status === 422 && code === 'MODERATION_REJECTED') {
          setSendErrorKind('moderation');
          setSendError(
            "Your message couldn't be posted because it violates chat guidelines. Please edit and try again."
          );
        } else if (status === 429) {
          setSendErrorKind('rate_limit');
          const retrySec =
            Number.isInteger(err?.retryAfterSeconds) && err.retryAfterSeconds > 0
              ? err.retryAfterSeconds
              : null;
          if (retrySec !== null) {
            setCooldownSeconds(retrySec);
            setSendError(
              `You're sending messages too quickly. Please wait ${retrySec}s before trying again.`
            );
          } else {
            setSendError(
              err?.message || "You're sending messages too quickly. Please wait a moment."
            );
          }
        } else if (status === 503) {
          setSendErrorKind('unavailable');
          setSendError(
            'Chat moderation is temporarily unavailable. Your draft has been kept — please try again shortly.'
          );
        } else {
          setSendErrorKind('error');
          setSendError(err?.message || 'Unable to send message. Your draft has been kept.');
        }

        return { ok: false, error: err };
      } finally {
        sendingRef.current = false;
        setIsSending(false);
      }
    },
    [matchId, isAuthenticated, cooldownSeconds]
  );

  return {
    messages,
    historyLoading,
    historyError,
    isSending,
    sendError,
    sendErrorKind,
    cooldownSeconds,
    refreshHistory,
    appendLiveMessage,
    sendMessage,
    clearSendError,
  };
}
