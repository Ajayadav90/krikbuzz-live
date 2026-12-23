/**
 * Display and mapping utilities for Krikbuzz Live.
 * Keeps backend zero-based `over_number` strictly distinct from human-readable over labels.
 */

export const EVENT_VISUAL_MAP = Object.freeze({
  DOT: Object.freeze({
    category: 'dot',
    shortLabel: '0',
    label: 'Dot',
    badgeClass: 'border-slate-700 bg-slate-800/90 text-slate-300',
  }),
  RUN: Object.freeze({
    category: 'run',
    shortLabel: 'R',
    label: 'Run',
    badgeClass: 'border-slate-600 bg-slate-800 text-slate-100',
  }),
  FOUR: Object.freeze({
    category: 'four',
    shortLabel: '4',
    label: 'Four',
    badgeClass: 'border-sky-500/60 bg-sky-500/15 text-sky-300',
  }),
  SIX: Object.freeze({
    category: 'six',
    shortLabel: '6',
    label: 'Six',
    badgeClass: 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300',
  }),
  WICKET: Object.freeze({
    category: 'wicket',
    shortLabel: 'W',
    label: 'Wicket',
    badgeClass: 'border-rose-500/60 bg-rose-500/15 text-rose-300',
  }),
  WIDE: Object.freeze({
    category: 'extra',
    shortLabel: 'Wd',
    label: 'Wide',
    badgeClass: 'border-amber-500/60 bg-amber-500/15 text-amber-300',
  }),
  NO_BALL: Object.freeze({
    category: 'extra',
    shortLabel: 'Nb',
    label: 'No ball',
    badgeClass: 'border-amber-500/60 bg-amber-500/15 text-amber-300',
  }),
  BYE: Object.freeze({
    category: 'extra',
    shortLabel: 'B',
    label: 'Bye',
    badgeClass: 'border-slate-600 bg-slate-800/80 text-slate-200',
  }),
  LEG_BYE: Object.freeze({
    category: 'extra',
    shortLabel: 'Lb',
    label: 'Leg bye',
    badgeClass: 'border-slate-600 bg-slate-800/80 text-slate-200',
  }),
});

const FALLBACK_EVENT_META = Object.freeze({
  category: 'unknown',
  shortLabel: '•',
  label: 'Ball',
  badgeClass: 'border-slate-700 bg-slate-800/80 text-slate-300',
});

const CONNECTION_STATUS_LABELS = Object.freeze({
  idle: 'Not connected',
  connecting: 'Connecting',
  replaying: 'Syncing replay',
  connected: 'Connected',
  live: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
  error: 'Connection error',
});

/**
 * Converts a backend zero-based over_number (e.g. 0) into a human-readable
 * cricket over label (e.g. "Over 1"). Never modifies the underlying API value.
 */
export function formatOverLabel(overNumber) {
  if (!Number.isInteger(overNumber) || overNumber < 0) {
    return 'Over —';
  }
  return `Over ${overNumber + 1}`;
}

/**
 * Formats a delivery coordinate from zero-based over_number and 1-based ball_number
 * into standard cricket notation (e.g. over 0, ball 4 -> "0.4").
 */
export function formatBallNotation(overNumber, ballNumber) {
  if (
    !Number.isInteger(overNumber) ||
    overNumber < 0 ||
    !Number.isInteger(ballNumber) ||
    ballNumber < 1
  ) {
    return '—';
  }
  return `${overNumber}.${ballNumber}`;
}

/**
 * Formats a numeric run rate to two decimal places safely.
 */
export function formatRunRate(runRate) {
  const num = Number(runRate);
  if (runRate === null || runRate === undefined || !Number.isFinite(num) || num < 0) {
    return '0.00';
  }
  return num.toFixed(2);
}

/**
 * Formats an ISO timestamp string or Date into a compact local time (e.g. "17:30").
 */
export function formatTimestamp(value) {
  if (!value) {
    return '—';
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return '—';
  }
}

/**
 * Maps a canonical backend cricket event_type to consistent visual metadata.
 * For RUN deliveries, displays the actual run count when supplied.
 */
export function getEventMeta(eventType, runs = null) {
  const normalized = typeof eventType === 'string' ? eventType.trim().toUpperCase() : '';
  const base = EVENT_VISUAL_MAP[normalized] ?? FALLBACK_EVENT_META;

  if (normalized === 'RUN' && Number.isInteger(runs) && runs >= 0) {
    return {
      ...base,
      shortLabel: String(runs),
      label: runs === 1 ? '1 run' : `${runs} runs`,
    };
  }

  return base;
}

/**
 * Formats WebSocket connection states into concise user-facing labels.
 */
export function formatConnectionStatus(status) {
  const key = typeof status === 'string' ? status.trim().toLowerCase() : '';
  return CONNECTION_STATUS_LABELS[key] ?? 'Unknown status';
}
