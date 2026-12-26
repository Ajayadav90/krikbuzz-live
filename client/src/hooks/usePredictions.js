import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getLeaderboardRequest,
  getCombinedLeaderboardRequest,
  getMyCombinedPredictionsRequest,
  submitCombinedPredictionRequest,
  getMyPredictionsRequest,
  submitPredictionRequest,
} from '../services/predictionApi.js';
import { getNextEligibleTarget } from '../lib/matchState.js';

export { getNextEligibleTarget };

export const PREDICTION_BUCKETS = Object.freeze([
  Object.freeze({ value: '0-5', label: '0–5 runs' }),
  Object.freeze({ value: '6-10', label: '6–10 runs' }),
  Object.freeze({ value: '11+', label: '11+ runs' }),
]);

/**
 * Manages public leaderboard loading/WS updates, authenticated personal prediction
 * history, and prediction submission for a single match.
 * Never calculates points or modifies leaderboard rankings client-side.
 */
export function usePredictions({ matchId, isAuthenticated, userId, combined = false }) {
  const accountKey = isAuthenticated ? `${matchId}:${userId ?? 'signed-in'}` : null;
  const accountKeyRef = useRef(accountKey);
  accountKeyRef.current = accountKey;
  const [historyOwner, setHistoryOwner] = useState(null);
  const [historyRound, setHistoryRound] = useState(null);
  const [myEventPredictions, setMyEventPredictions] = useState([]);
  const submitRef = useRef(null);
  const [leaderboard, setLeaderboard] = useState([]);
  const [leaderboardLoading, setLeaderboardLoading] = useState(true);
  const [leaderboardError, setLeaderboardError] = useState('');
  const [lastSettlement, setLastSettlement] = useState(null);

  const [myPredictions, setMyPredictions] = useState([]);
  const [predictionsLoading, setPredictionsLoading] = useState(false);
  const [predictionsError, setPredictionsError] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');

  // Independent monotonic request IDs prevent stale overlapping refreshes from overwriting newer state.
  const leaderboardRequestRef = useRef(0);
  const myPredictionsRequestRef = useRef(0);

  const refreshLeaderboard = useCallback(
    async ({ signal } = {}) => {
      const requestId = ++leaderboardRequestRef.current;
      setLeaderboardLoading(true);
      setLeaderboardError('');
      try {
        const data = await (combined ? getCombinedLeaderboardRequest : getLeaderboardRequest)(matchId, { signal });
        if (requestId !== leaderboardRequestRef.current) {
          return;
        }
        setLeaderboard(Array.isArray(data?.leaderboard) ? data.leaderboard : []);
      } catch (err) {
        if (err?.name === 'AbortError' || requestId !== leaderboardRequestRef.current) {
          return;
        }
        setLeaderboardError(err?.message || 'Unable to load leaderboard.');
      } finally {
        if (requestId === leaderboardRequestRef.current) {
          setLeaderboardLoading(false);
        }
      }
    },
    [matchId, combined]
  );

  const refreshMyPredictions = useCallback(
    async ({ signal, silent = false } = {}) => {
      if (!isAuthenticated) {
        myPredictionsRequestRef.current += 1;
        setMyPredictions([]);
        setMyEventPredictions([]);
        setHistoryOwner(null);
        setHistoryRound(null);
        setPredictionsError('');
        setPredictionsLoading(false);
        return;
      }
      const requestId = ++myPredictionsRequestRef.current;
      if (!silent) {
        setPredictionsLoading(true);
      }
      setPredictionsError('');
      try {
        const data = await (combined ? getMyCombinedPredictionsRequest : getMyPredictionsRequest)(matchId, { signal });
        if (requestId !== myPredictionsRequestRef.current || accountKeyRef.current !== accountKey) {
          return;
        }
        setMyPredictions(Array.isArray(data?.predictions) ? data.predictions : []);
        setMyEventPredictions(Array.isArray(data?.eventPredictions) ? data.eventPredictions : []);
        setHistoryRound(data?.roundNumber ?? null);
        setHistoryOwner(accountKey);
      } catch (err) {
        if (err?.name === 'AbortError' || requestId !== myPredictionsRequestRef.current || accountKeyRef.current !== accountKey) {
          return;
        }
        setPredictionsError(err?.message || 'Unable to load your predictions.');
      } finally {
        if (requestId === myPredictionsRequestRef.current && accountKeyRef.current === accountKey) {
          setPredictionsLoading(false);
        }
      }
    },
    [matchId, isAuthenticated, accountKey, combined]
  );

  // Load public leaderboard immediately on mount / matchId change (no auth required).
  useEffect(() => {
    const controller = new AbortController();
    setLastSettlement(null);
    refreshLeaderboard({ signal: controller.signal });
    return () => controller.abort();
  }, [refreshLeaderboard]);

  // Load personal prediction history when authenticated; clear immediately on sign-out.
  useEffect(() => {
    // User changes invalidate the previous user's history and submit feedback.
    myPredictionsRequestRef.current += 1;
    submitRef.current = null;
    setIsSubmitting(false);
    setSubmitError('');
    setSubmitSuccess('');
    setHistoryOwner(null);
    setHistoryRound(null);
    setMyPredictions([]);
    setMyEventPredictions([]);
    if (!isAuthenticated) {
      setMyPredictions([]);
      setPredictionsError('');
      setPredictionsLoading(false);
      setSubmitError('');
      setSubmitSuccess('');
      return undefined;
    }
    const controller = new AbortController();
    refreshMyPredictions({ signal: controller.signal });
    return () => controller.abort();
  }, [isAuthenticated, accountKey, refreshMyPredictions]);

  const applyLeaderboardEvent = useCallback(
    (event) => {
      if (!event || !Array.isArray(event.leaderboard)) {
        return;
      }
      // The existing wire leaderboard is runs-only. In combined mode, fetch
      // authoritative combined totals rather than replacing them with runs-only data.
      if (combined) {
        refreshLeaderboard();
      } else {
        leaderboardRequestRef.current += 1;
        setLeaderboard(event.leaderboard);
        setLeaderboardError('');
        setLeaderboardLoading(false);
      }
      if (
        Number.isInteger(event.innings) &&
        Number.isInteger(event.over) &&
        Number.isInteger(event.actualRuns) &&
        typeof event.actualBucket === 'string'
      ) {
        setLastSettlement({
          innings: event.innings,
          over: event.over,
          actualRuns: event.actualRuns,
          actualBucket: event.actualBucket,
          scoredCount: Number.isInteger(event.scoredCount) ? event.scoredCount : 0,
        });
      }
      // Silently refresh signed-in user's prediction history so points/status stay synced.
      if (isAuthenticated) {
        refreshMyPredictions({ silent: true });
      }
    },
    [isAuthenticated, refreshMyPredictions, combined, refreshLeaderboard]
  );

  const submitPrediction = useCallback(
    async ({ innings, over, bucket, roundNumber, event }) => {
      if (submitRef.current || !isAuthenticated) return { ok: false };
      const request = {};
      submitRef.current = request;
      setSubmitError('');
      setSubmitSuccess('');
      setIsSubmitting(true);
      try {
        const data = await (combined ? submitCombinedPredictionRequest : submitPredictionRequest)(matchId, {
          innings, over, bucket, roundNumber, event,
        });
        if (submitRef.current !== request || accountKeyRef.current !== accountKey) return { ok: false };
        setSubmitSuccess('Prediction submitted!');
        await Promise.all([refreshMyPredictions({ silent: true }), refreshLeaderboard()]);
        return { ok: true, prediction: data?.prediction ?? null };
      } catch (err) {
        if (submitRef.current === request && accountKeyRef.current === accountKey) {
          setSubmitError(err?.message || 'Unable to submit prediction.');
          // A lost response or duplicate from another tab may already be stored.
          await refreshMyPredictions({ silent: true });
        }
        return { ok: false, error: err };
      } finally {
        if (submitRef.current === request && accountKeyRef.current === accountKey) {
          submitRef.current = null;
          setIsSubmitting(false);
        }
      }
    },
    [matchId, refreshMyPredictions, refreshLeaderboard, isAuthenticated, accountKey, combined]
  );

  const clearFeedback = useCallback(() => {
    setSubmitError('');
    setSubmitSuccess('');
  }, []);

  const clearSubmitSuccess = useCallback(() => {
    setSubmitSuccess('');
  }, []);

  return {
    leaderboard,
    leaderboardLoading,
    leaderboardError,
    lastSettlement,
    myPredictions: historyOwner === accountKey ? myPredictions : [],
    myEventPredictions: historyOwner === accountKey ? myEventPredictions : [],
    historyReady: Boolean(accountKey && historyOwner === accountKey),
    historyRound,
    predictionsLoading,
    predictionsError,
    isSubmitting,
    submitError,
    submitSuccess,
    refreshLeaderboard,
    refreshMyPredictions,
    applyLeaderboardEvent,
    submitPrediction,
    clearFeedback,
    clearSubmitSuccess,
  };
}
