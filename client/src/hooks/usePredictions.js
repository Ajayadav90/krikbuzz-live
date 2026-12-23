import { useCallback, useEffect, useState } from 'react';
import {
  getLeaderboardRequest,
  getMyPredictionsRequest,
  submitPredictionRequest,
} from '../services/predictionApi.js';

export const PREDICTION_BUCKETS = Object.freeze([
  Object.freeze({ value: '0-5', label: '0–5 runs' }),
  Object.freeze({ value: '6-10', label: '6–10 runs' }),
  Object.freeze({ value: '11+', label: '11+ runs' }),
]);

/**
 * Derives the next eligible prediction target matching backend predictionQueries rules:
 *   hasPassed = latestBall.innings > targetInnings ||
 *               (latestBall.innings === targetInnings && latestBall.over_number >= targetOver)
 *
 * Returns `{ innings, over }` with zero-based `over`, or `null` when it cannot be
 * safely determined yet (or when innings 1 is all out with innings 2 not started).
 * The backend remains authoritative for terminal match states and race locking.
 */
export function getNextEligibleTarget({ status, score, balls }) {
  const latestBall = Array.isArray(balls) && balls.length > 0 ? balls[0] : null;

  if (latestBall) {
    const innings = latestBall.innings;
    if (innings !== 1 && innings !== 2) {
      return null;
    }

    const inningsWickets = score?.innings?.[innings]?.wickets;
    if (Number.isInteger(inningsWickets) && inningsWickets >= 10) {
      return null;
    }

    return {
      innings,
      over: latestBall.over_number + 1,
    };
  }

  // Only treat over 0 as eligible once connected and confirmed 0 deliveries exist.
  if (status === 'connected' && !score) {
    return {
      innings: 1,
      over: 0,
    };
  }

  return null;
}

/**
 * Manages public leaderboard loading/WS updates, authenticated personal prediction
 * history, and prediction submission for a single match.
 * Never calculates points or modifies leaderboard rankings client-side.
 */
export function usePredictions({ matchId, isAuthenticated }) {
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

  const refreshLeaderboard = useCallback(
    async ({ signal } = {}) => {
      setLeaderboardLoading(true);
      setLeaderboardError('');
      try {
        const data = await getLeaderboardRequest(matchId, { signal });
        setLeaderboard(Array.isArray(data?.leaderboard) ? data.leaderboard : []);
      } catch (err) {
        if (err?.name === 'AbortError') {
          return;
        }
        setLeaderboardError(err?.message || 'Unable to load leaderboard.');
      } finally {
        setLeaderboardLoading(false);
      }
    },
    [matchId]
  );

  const refreshMyPredictions = useCallback(
    async ({ signal, silent = false } = {}) => {
      if (!isAuthenticated) {
        setMyPredictions([]);
        setPredictionsError('');
        setPredictionsLoading(false);
        return;
      }
      if (!silent) {
        setPredictionsLoading(true);
      }
      setPredictionsError('');
      try {
        const data = await getMyPredictionsRequest(matchId, { signal });
        setMyPredictions(Array.isArray(data?.predictions) ? data.predictions : []);
      } catch (err) {
        if (err?.name === 'AbortError') {
          return;
        }
        setPredictionsError(err?.message || 'Unable to load your predictions.');
      } finally {
        if (!silent) {
          setPredictionsLoading(false);
        }
      }
    },
    [matchId, isAuthenticated]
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
  }, [isAuthenticated, refreshMyPredictions]);

  const applyLeaderboardEvent = useCallback(
    (event) => {
      if (!event || !Array.isArray(event.leaderboard)) {
        return;
      }
      setLeaderboard(event.leaderboard);
      setLeaderboardError('');
      setLeaderboardLoading(false);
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
    [isAuthenticated, refreshMyPredictions]
  );

  const submitPrediction = useCallback(
    async ({ innings, over, bucket }) => {
      setSubmitError('');
      setSubmitSuccess('');
      setIsSubmitting(true);
      try {
        const data = await submitPredictionRequest(matchId, {
          innings,
          over,
          bucket,
        });
        setSubmitSuccess('Prediction submitted!');
        await refreshMyPredictions({ silent: true });
        return { ok: true, prediction: data?.prediction ?? null };
      } catch (err) {
        setSubmitError(err?.message || 'Unable to submit prediction.');
        return { ok: false, error: err };
      } finally {
        setIsSubmitting(false);
      }
    },
    [matchId, refreshMyPredictions]
  );

  const clearFeedback = useCallback(() => {
    setSubmitError('');
    setSubmitSuccess('');
  }, []);

  return {
    leaderboard,
    leaderboardLoading,
    leaderboardError,
    lastSettlement,
    myPredictions,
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
  };
}
