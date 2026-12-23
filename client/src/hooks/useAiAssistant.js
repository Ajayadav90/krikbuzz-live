import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MAX_ASK_QUESTION_LENGTH,
  askMatchQuestionRequest,
  getInningsSummaryRequest,
} from '../services/aiApi.js';

export const MAX_QA_HISTORY = 20;

export function validateQuestion(rawQuestion) {
  const text = typeof rawQuestion === 'string' ? rawQuestion.trim() : '';
  if (text.length === 0) {
    return {
      ok: false,
      text: '',
      error: 'Please enter a question about the match.',
    };
  }
  if (text.length > MAX_ASK_QUESTION_LENGTH) {
    return {
      ok: false,
      text,
      error: `Question must be at most ${MAX_ASK_QUESTION_LENGTH} characters.`,
    };
  }
  return { ok: true, text, error: '' };
}

export function appendQaEntry(history = [], entry, maxEntries = MAX_QA_HISTORY) {
  const next = [...(Array.isArray(history) ? history : []), entry];
  if (maxEntries > 0 && next.length > maxEntries) {
    return next.slice(-maxEntries);
  }
  return next;
}

/**
 * Manages public AI Cricket Assistant Q&A and AI Innings Summary state.
 * - Both endpoints are public (`auth: false`).
 * - Prevents duplicate concurrent questions, clears input only on confirmed 200,
 *   preserves drafts on failure, never auto-retries, and protects innings switches
 *   and unmounts against stale responses.
 */
export function useAiAssistant({ matchId, maxHistory = MAX_QA_HISTORY } = {}) {
  const [question, setQuestion] = useState('');
  const [qaHistory, setQaHistory] = useState([]);
  const [isAsking, setIsAsking] = useState(false);
  const [askError, setAskError] = useState('');
  const [askErrorKind, setAskErrorKind] = useState(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  const [selectedInnings, setSelectedInningsState] = useState(1);
  const [summary, setSummary] = useState('');
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState('');

  const mountedRef = useRef(true);
  const askingRef = useRef(false);
  const entryCounterRef = useRef(0);
  const summaryRequestRef = useRef(0);
  const summaryAbortRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      summaryAbortRef.current?.abort();
    };
  }, []);

  // Reset Q&A history when match changes.
  useEffect(() => {
    setQaHistory([]);
    setAskError('');
    setAskErrorKind(null);
    setCooldownSeconds(0);
  }, [matchId]);

  // Real server-provided Retry-After countdown (never invented when absent).
  useEffect(() => {
    if (cooldownSeconds <= 0) {
      return undefined;
    }
    const timer = setInterval(() => {
      setCooldownSeconds((prev) => {
        if (prev <= 1) {
          setAskError((current) =>
            current.includes('too quickly') ? '' : current
          );
          setAskErrorKind((kind) => (kind === 'rate_limit' ? null : kind));
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSeconds > 0]);

  const fetchSummary = useCallback(
    async (innings = selectedInnings) => {
      if (innings !== 1 && innings !== 2) {
        return;
      }

      summaryAbortRef.current?.abort();
      const controller = new AbortController();
      summaryAbortRef.current = controller;
      const requestId = ++summaryRequestRef.current;

      setSummaryLoading(true);
      setSummaryError('');

      try {
        const data = await getInningsSummaryRequest(matchId, {
          innings,
          signal: controller.signal,
        });
        if (!mountedRef.current || requestId !== summaryRequestRef.current) {
          return;
        }
        const text = typeof data?.summary === 'string' ? data.summary.trim() : '';
        setSummary(text);
      } catch (err) {
        if (
          err?.name === 'AbortError' ||
          !mountedRef.current ||
          requestId !== summaryRequestRef.current
        ) {
          return;
        }
        if (err?.status === 503) {
          setSummaryError('AI innings summary is temporarily unavailable. Please try again shortly.');
        } else {
          setSummaryError(err?.message || 'Unable to load innings summary.');
        }
        setSummary('');
      } finally {
        if (mountedRef.current && requestId === summaryRequestRef.current) {
          setSummaryLoading(false);
        }
      }
    },
    [matchId, selectedInnings]
  );

  // Load summary when match or selected innings changes; clear previous innings summary immediately.
  useEffect(() => {
    setSummary('');
    fetchSummary(selectedInnings);
    return () => {
      summaryAbortRef.current?.abort();
    };
  }, [fetchSummary, selectedInnings]);

  const setSelectedInnings = useCallback((nextInnings) => {
    if (nextInnings !== 1 && nextInnings !== 2) {
      return;
    }
    setSelectedInningsState(nextInnings);
  }, []);

  const refreshSummary = useCallback(() => {
    fetchSummary(selectedInnings);
  }, [fetchSummary, selectedInnings]);

  const clearAskError = useCallback(() => {
    setAskError('');
    setAskErrorKind(null);
  }, []);

  const askQuestion = useCallback(
    async (overrideText = null) => {
      if (askingRef.current || cooldownSeconds > 0) {
        return { ok: false };
      }

      const raw = overrideText !== null ? overrideText : question;
      if (overrideText !== null) {
        setQuestion(overrideText);
      }

      const validation = validateQuestion(raw);
      if (!validation.ok) {
        setAskErrorKind('validation');
        setAskError(validation.error);
        return { ok: false };
      }

      askingRef.current = true;
      setIsAsking(true);
      setAskError('');
      setAskErrorKind(null);

      try {
        const data = await askMatchQuestionRequest(matchId, {
          question: validation.text,
        });
        if (!mountedRef.current) {
          return { ok: false };
        }

        const answer = typeof data?.answer === 'string' ? data.answer.trim() : '';
        if (!answer) {
          setAskErrorKind('unavailable');
          setAskError('The AI assistant returned an empty response. Please try again.');
          return { ok: false };
        }

        entryCounterRef.current += 1;
        const entry = {
          id: `qa-${entryCounterRef.current}`,
          question: validation.text,
          answer,
          createdAt: new Date().toISOString(),
        };
        setQaHistory((prev) => appendQaEntry(prev, entry, maxHistory));
        setQuestion('');
        return { ok: true, entry };
      } catch (err) {
        if (!mountedRef.current) {
          return { ok: false };
        }
        const status = err?.status ?? 0;

        if (status === 429) {
          setAskErrorKind('rate_limit');
          const retrySec =
            Number.isInteger(err?.retryAfterSeconds) && err.retryAfterSeconds > 0
              ? err.retryAfterSeconds
              : null;
          if (retrySec !== null) {
            setCooldownSeconds(retrySec);
            setAskError(
              `You're asking questions too quickly. Please wait ${retrySec}s before trying again.`
            );
          } else {
            setAskError(
              err?.message || "You're asking questions too quickly. Please wait a moment."
            );
          }
        } else if (status === 503) {
          setAskErrorKind('unavailable');
          setAskError(
            'The AI cricket assistant is temporarily unavailable. Your question has been kept — please try again shortly.'
          );
        } else {
          setAskErrorKind('error');
          setAskError(err?.message || 'Unable to get an answer. Your question has been kept.');
        }

        return { ok: false, error: err };
      } finally {
        askingRef.current = false;
        if (mountedRef.current) {
          setIsAsking(false);
        }
      }
    },
    [matchId, question, cooldownSeconds, maxHistory]
  );

  return {
    question,
    setQuestion,
    qaHistory,
    isAsking,
    askError,
    askErrorKind,
    cooldownSeconds,
    askQuestion,
    clearAskError,
    selectedInnings,
    setSelectedInnings,
    summary,
    summaryLoading,
    summaryError,
    refreshSummary,
  };
}
