import { useCallback, useEffect, useRef, useState } from 'react';
import { acceptRoundTransition, selectLatestResult } from '../lib/liveRoundState.js';
import { apiRequest } from '../lib/apiClient.js';
import { DEFAULT_MATCH_ID, buildWsUrl } from '../config/env.js';

export const MAX_RECENT_BALLS = 60;
const BASE_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 15_000;
const WS_CLOSE_NORMAL = 1000;
const WS_CLOSE_OVERFLOW = 1013;

/**
 * Safely parses a raw WebSocket text frame into a message object with a string `type`.
 */
export function parseIncomingMessage(rawData) {
  if (typeof rawData !== 'string') {
    return null;
  }
  try {
    const parsed = JSON.parse(rawData);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    if (typeof parsed.type !== 'string' || parsed.type.trim().length === 0) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Validates that a parsed `ball` message matches the authoritative backend contract.
 */
export function isValidBallEvent(message, expectedMatchId) {
  if (!message || message.type !== 'ball') {
    return false;
  }
  if (
    typeof message.matchId !== 'string' ||
    message.matchId.trim() !== String(expectedMatchId).trim()
  ) {
    return false;
  }
  if (!Number.isSafeInteger(message.seq) || message.seq < 1) {
    return false;
  }

  const { ball, score } = message;
  if (!ball || typeof ball !== 'object' || Array.isArray(ball)) {
    return false;
  }
  if (ball.seq !== message.seq) {
    return false;
  }
  if (
    !Number.isInteger(ball.innings) ||
    (ball.innings !== 1 && ball.innings !== 2) ||
    !Number.isInteger(ball.over_number) ||
    ball.over_number < 0 ||
    !Number.isInteger(ball.ball_number) ||
    ball.ball_number < 1 ||
    !Number.isInteger(ball.runs) ||
    ball.runs < 0 ||
    !Number.isInteger(ball.extras) ||
    ball.extras < 0 ||
    !Number.isInteger(ball.total_runs) ||
    ball.total_runs < 0 ||
    typeof ball.event_type !== 'string' ||
    ball.event_type.trim().length === 0
  ) {
    return false;
  }

  if (!score || typeof score !== 'object' || Array.isArray(score)) {
    return false;
  }
  if (
    !Number.isInteger(score.total_runs) ||
    score.total_runs < 0 ||
    !Number.isInteger(score.wickets) ||
    score.wickets < 0 ||
    typeof score.overs !== 'string'
  ) {
    return false;
  }

  return true;
}

/**
 * Pure reducer for incoming validated ball events:
 * - Rejects duplicates (`seq <= lastSeq`).
 * - Detects mid-stream sequence gaps (`lastSeq > 0 && seq > lastSeq + 1`) so callers
 *   can reconnect with `since=lastSeq` instead of silently dropping missed deliveries.
 * - Keeps the latest authoritative backend score snapshot and a bounded newest-first feed.
 */
export function reduceBallEvent(state, message, maxRecentBalls = MAX_RECENT_BALLS) {
  const { lastSeq, balls } = state;

  if (message.seq <= lastSeq) {
    return { accepted: false, reason: 'duplicate', state };
  }

  if (lastSeq > 0 && message.seq > lastSeq + 1) {
    return {
      accepted: false,
      reason: 'gap',
      expectedSeq: lastSeq + 1,
      receivedSeq: message.seq,
      state,
    };
  }

  const roundNumber = message.ball.round_number ?? 1;
  const isNewRound = roundNumber !== (state.roundNumber ?? balls[0]?.round_number ?? 1);
  const nextBalls = [message.ball, ...(isNewRound ? [] : balls)].slice(0, maxRecentBalls);
  return {
    accepted: true,
    reason: 'ok',
    state: {
      lastSeq: message.seq,
      score: message.score,
      balls: nextBalls,
      roundNumber,
      fixture: message.score.fixture ?? (isNewRound ? null : state.fixture ?? null),
      latestResult: selectLatestResult(state.latestResult, message.score.result),

    },
  };
}

/**
 * Exponential backoff capped at 15s with up to 30% positive jitter.
 */
export function computeBackoffDelayMs(attempt, rng = Math.random) {
  const safeAttempt = Math.max(0, Number.isInteger(attempt) ? attempt : 0);
  const base = Math.min(MAX_RECONNECT_DELAY_MS, BASE_RECONNECT_DELAY_MS * 2 ** safeAttempt);
  const unit = Number(rng());
  const jitterFactor = Number.isFinite(unit) && unit >= 0 && unit < 1 ? unit * 0.3 : 0;
  return Math.round(base * (1 + jitterFactor));
}

function getInitialOfflineState() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Connects to `/ws?matchId=<id>&since=<seq>` through the configured WS endpoint
 * (Vite `/ws` proxy in development). Handles replay, live delivery, duplicate
 * rejection, gap-triggered replay reconnects, exponential backoff, offline/online
 * transitions, bounded feed memory, and React StrictMode cleanup safely.
 */
export function useMatchSocket(
  matchId = DEFAULT_MATCH_ID,
  {
    maxRecentBalls = MAX_RECENT_BALLS,
    onLeaderboardEvent = null,
    onEventPredictionSettled = null,
    onChatEvent = null,
  } = {}
) {
  const normalizedMatchId =
    typeof matchId === 'string' && matchId.trim().length > 0
      ? matchId.trim()
      : DEFAULT_MATCH_ID;

  const [status, setStatus] = useState(() =>
    getInitialOfflineState() ? 'offline' : 'connecting'
  );
  const [score, setScore] = useState(null);
  const [balls, setBalls] = useState([]);
  const [lastSeq, setLastSeq] = useState(0);
  const [roundNumber, setRoundNumber] = useState(1);
  const [fixture, setFixture] = useState(null);
  const [latestResult, setLatestResult] = useState(null);
  const [error, setError] = useState(null);
  const [retryCount, setRetryCount] = useState(0);

  // Refs survive reconnects without forcing socket teardowns.
  const matchStateRef = useRef({ lastSeq: 0, score: null, balls: [], roundNumber: 1, fixture: null, latestResult: null });
  const manualReconnectRef = useRef(null);
  const onLeaderboardRef = useRef(onLeaderboardEvent);
  onLeaderboardRef.current = onLeaderboardEvent;
  const onEventPredictionRef = useRef(onEventPredictionSettled);
  onEventPredictionRef.current = onEventPredictionSettled;
  const onChatRef = useRef(onChatEvent);
  onChatRef.current = onChatEvent;

  useEffect(() => {
    let disposed = false;
    let activeSocket = null;
    let reconnectTimer = null;
    let generation = 0;
    let attempt = 0;
    const bootstrapController = new AbortController();

    // Reset state cleanly when matchId changes.
    matchStateRef.current = { lastSeq: 0, score: null, balls: [], roundNumber: 1, fixture: null, latestResult: null };
    setScore(null);
    setBalls([]);
    setLastSeq(0);
    setRoundNumber(1);
    setFixture(null);
    setLatestResult(null);
    setError(null);
    setRetryCount(0);

    function clearReconnectTimer() {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    }

    function closeActiveSocket() {
      const socket = activeSocket;
      activeSocket = null;
      if (!socket) {
        return;
      }
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (
        socket.readyState === WebSocket.OPEN ||
        socket.readyState === WebSocket.CONNECTING
      ) {
        try {
          socket.close(WS_CLOSE_NORMAL, 'Client cleanup');
        } catch {
          // Ignore close errors during teardown.
        }
      }
    }

    function scheduleReconnect(reasonMessage = null) {
      if (disposed || reconnectTimer !== null) {
        return;
      }
      if (getInitialOfflineState()) {
        setStatus('offline');
        setError('You appear to be offline. Waiting for connection to resume.');
        return;
      }

      const delayMs = computeBackoffDelayMs(attempt);
      attempt += 1;
      setRetryCount(attempt);
      setStatus('reconnecting');
      setError(reasonMessage || 'Live stream disconnected. Reconnecting to replay missed balls.');

      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!disposed) {
          connect(true);
        }
      }, delayMs);
    }

    function connect(isReconnect = false) {
      if (disposed) {
        return;
      }
      clearReconnectTimer();
      closeActiveSocket();

      if (getInitialOfflineState()) {
        setStatus('offline');
        setError('You appear to be offline. Live updates will resume once online.');
        return;
      }

      const currentGeneration = ++generation;
      const since = matchStateRef.current.lastSeq;
      const url = buildWsUrl({ matchId: normalizedMatchId, since });

      setStatus(isReconnect ? 'reconnecting' : 'connecting');

      let socket;
      try {
        socket = new WebSocket(url);
      } catch {
        setStatus('error');
        setError('Unable to initialize live WebSocket connection.');
        scheduleReconnect('Unable to connect to live stream. Retrying shortly.');
        return;
      }

      activeSocket = socket;

      socket.onopen = () => {
        if (disposed || generation !== currentGeneration || activeSocket !== socket) {
          return;
        }
        setStatus('connected');
        setError(null);
      };

      socket.onmessage = (event) => {
        if (disposed || generation !== currentGeneration || activeSocket !== socket) {
          return;
        }

        const message = parseIncomingMessage(event?.data);
        if (!message) {
          return;
        }

        // Handle leaderboard broadcast without affecting ball sequence state.
        if (message.type === 'leaderboard') {
          if (
            typeof message.matchId === 'string' &&
            message.matchId.trim() === normalizedMatchId &&
            Array.isArray(message.leaderboard)
          ) {
            onLeaderboardRef.current?.(message);
          }
          return;
        }

        if (message.type === 'event_predictions') {
          if (message.matchId === normalizedMatchId) onEventPredictionRef.current?.(message);
          return;
        }

        // Handle chat broadcast without affecting ball sequence state or backoff.
        if (message.type === 'chat') {
          const chatMessage = message.message;
          if (
            typeof message.matchId === 'string' &&
            message.matchId.trim() === normalizedMatchId &&
            chatMessage &&
            typeof chatMessage === 'object' &&
            typeof chatMessage.id === 'string' &&
            chatMessage.id.trim().length > 0 &&
            typeof chatMessage.text === 'string'
          ) {
            onChatRef.current?.(message);
          }
          return;
        }

        if (message.type === 'round' && message.matchId === normalizedMatchId) {
          const state = acceptRoundTransition(matchStateRef.current, message);
          if (state !== matchStateRef.current) {
            matchStateRef.current = state;
            setScore(null);
            setBalls([]);
            setRoundNumber(state.roundNumber);
            setFixture(state.fixture);
            setLatestResult(state.latestResult);
          }
          return;
        }
        if (message.type === 'commentary' && message.matchId === normalizedMatchId &&
            Number.isSafeInteger(message.seq) && typeof message.commentary === 'string') {
          const updated = matchStateRef.current.balls.map(ball => ball.seq === message.seq
            ? { ...ball, commentary: message.commentary, commentary_source: message.source } : ball);
          matchStateRef.current = { ...matchStateRef.current, balls: updated };
          setBalls(updated);
          return;
        }
        if (message.type !== 'ball') {
          return;
        }

        if (!isValidBallEvent(message, normalizedMatchId)) {
          return;
        }

        const result = reduceBallEvent(matchStateRef.current, message, maxRecentBalls);
        if (!result.accepted) {
          if (result.reason === 'gap') {
            // Reconnect immediately from last processed seq to replay missing deliveries.
            closeActiveSocket();
            scheduleReconnect('Syncing missed deliveries from server...');
          }
          return;
        }

        matchStateRef.current = result.state;
        attempt = 0;
        setRetryCount(0);
        setScore(result.state.score);
        setBalls(result.state.balls);
        setLastSeq(result.state.lastSeq);
        setRoundNumber(result.state.roundNumber);
        setFixture(result.state.fixture);
        setLatestResult(result.state.latestResult);
      };

      socket.onerror = () => {
        if (disposed || generation !== currentGeneration || activeSocket !== socket) {
          return;
        }
        setStatus('error');
        setError('Live stream encountered a connection error.');
      };

      socket.onclose = (event) => {
        if (disposed || generation !== currentGeneration || activeSocket !== socket) {
          return;
        }
        activeSocket = null;

        if (getInitialOfflineState()) {
          setStatus('offline');
          setError('You appear to be offline. Waiting for network connection.');
          return;
        }

        const message =
          event?.code === WS_CLOSE_OVERFLOW
            ? 'Live replay queue filled up. Reconnecting to catch up.'
            : 'Live stream disconnected. Reconnecting to replay missed balls.';
        scheduleReconnect(message);
      };
    }

    function handleOnline() {
      if (disposed) {
        return;
      }
      setError(null);
      connect(true);
    }

    function handleOffline() {
      if (disposed) {
        return;
      }
      clearReconnectTimer();
      closeActiveSocket();
      setStatus('offline');
      setError('You appear to be offline. Live updates will resume once online.');
    }

    manualReconnectRef.current = () => {
      if (disposed) {
        return;
      }
      attempt = 0;
      setRetryCount(0);
      setError(null);
      connect(true);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // New viewers get the current scorecard and cursor. Reconnects always use
    // the last processed sequence to receive every missed delivery in order.
    const bootstrapTimeout = setTimeout(() => bootstrapController.abort(), 20000);
    apiRequest(`/api/matches/${encodeURIComponent(normalizedMatchId)}/state`, { signal: bootstrapController.signal })
      .then(data => {
        if (disposed || generation !== 0 || !Number.isSafeInteger(data?.lastSeq) || !Array.isArray(data.balls)) return;
        const recent = [...data.balls].reverse().slice(0, maxRecentBalls);
        const initialScore = recent.length ? data.score : null;
        const initialRound = data.match?.round_number ?? 1;
        const initialFixture = data.score?.fixture ?? null;
        const initialResult = selectLatestResult(
          selectLatestResult(null, data.previousResult), initialScore?.result
        );
        matchStateRef.current = { lastSeq: data.lastSeq, balls: recent, score: initialScore,
          roundNumber: initialRound, fixture: initialFixture, latestResult: initialResult };
        setLastSeq(data.lastSeq);
        setBalls(recent);
        setScore(initialScore);
        setRoundNumber(initialRound);
        setFixture(initialFixture);
        setLatestResult(initialResult);
      })
      .catch(() => { /* Older backend or cold start: fall back to contract replay. */ })
      .finally(() => { clearTimeout(bootstrapTimeout); if (!disposed && generation === 0) connect(false); });

    return () => {
      disposed = true;
      clearTimeout(bootstrapTimeout);
      bootstrapController.abort();
      manualReconnectRef.current = null;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      clearReconnectTimer();
      closeActiveSocket();
    };
  }, [normalizedMatchId, maxRecentBalls]);

  const reconnect = useCallback(() => {
    manualReconnectRef.current?.();
  }, []);

  return {
    status,
    score,
    balls,
    lastSeq,
    roundNumber,
    fixture,
    latestResult,
    error,
    retryCount,
    reconnect,
  };
}
