// Fans enter their own run estimate. The contest API records its range, not an
// exact numerical guess. Never calculate or change awarded points here.
export function parseRunEstimate(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const runs = Number(raw);
  if (!Number.isSafeInteger(runs) || runs < 0) return null;
  return { runs, bucket: runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+' };
}

export function predictionDraftEntry(draft, targetKey) {
  return draft?.targetKey === targetKey ? parseRunEstimate(draft.value) : null;
}

export function buildPredictionPayload(target, targetKey, draft) {
  const entry = predictionDraftEntry(draft, targetKey);
  if (!target || !entry || ![1,2].includes(target.innings) ||
      !Number.isInteger(target.over) || target.over < 0) return null;
  return { innings: target.innings, over: target.over, bucket: entry.bucket };
}

export function formatPredictionRange(bucket) {
  return typeof bucket === 'string' ? bucket.replace('-', '–') : '—';
}

// Use persisted outcome and points (not a new scoring rule). An adjacent miss
// receives contest partial credit but is not counted as a correct range.
const VALID_RANGES = new Set(['0-5', '6-10', '11+']);

export function predictionOutcome(prediction) {
  if (prediction?.scored_at == null) return { kind: 'pending', label: 'Pending' };
  if (!VALID_RANGES.has(prediction.bucket) || !VALID_RANGES.has(prediction.actual_bucket)) {
    return { kind: 'settled', label: 'Settled' };
  }
  if (prediction.points === 10 && prediction.bucket === prediction.actual_bucket) {
    return { kind: 'correct', label: 'Correct range' };
  }
  if (prediction.points === 3 && prediction.bucket !== prediction.actual_bucket) {
    return { kind: 'near', label: 'Near miss' };
  }
  if (prediction.points === 0 && prediction.bucket !== prediction.actual_bucket) {
    return { kind: 'miss', label: 'Missed' };
  }
  return { kind: 'settled', label: 'Settled' };
}

export function predictionAccuracy(rows) {
  const counts = { correct: 0, near: 0, miss: 0, pending: 0, settled: 0 };
  for (const row of rows) counts[predictionOutcome(row).kind]++;
  return counts;
}

export const EVENT_PREDICTION_OPTIONS = Object.freeze([
  ['WICKET', 'Wicket'],
  ['WIDE', 'Wide'],
  ['NO_BALL', 'No-ball'],
  ['FOUR', 'Four'],
  ['SIX', 'Six'],
]);

export function formatPredictionEvent(event) {
  return EVENT_PREDICTION_OPTIONS.find(([value]) => value === event)?.[1] ?? 'No event pick';
}

// A single history item per fixture/innings/over, including historical event-only entries.
export function mergePredictionHistory(runPredictions = [], eventPredictions = [], roundNumber) {
  const rows = new Map();
  for (const [kind, predictions] of [['run', runPredictions], ['event', eventPredictions]]) {
    for (const prediction of predictions) {
      if ((prediction.round_number ?? 1) !== roundNumber) continue;
      const key = `${roundNumber}:${prediction.innings}:${prediction.over_number}`;
      const row = rows.get(key) ?? {
        key, innings: prediction.innings, over_number: prediction.over_number, run: null, event: null,
      };
      row[kind] = prediction;
      rows.set(key, row);
    }
  }
  return [...rows.values()].sort((a, b) => a.innings - b.innings || a.over_number - b.over_number);
}

export function buildCombinedPredictionPayload(target, targetKey, draft, roundNumber) {
  const payload = buildPredictionPayload(target, targetKey, draft);
  if (!payload || !Number.isSafeInteger(roundNumber) || roundNumber < 1 ||
      targetKey !== `${roundNumber}:${target.innings}:${target.over}`) return null;
  const event = draft.event ?? null;
  if (event !== null && !EVENT_PREDICTION_OPTIONS.some(([value]) => value === event)) return null;
  return { ...payload, roundNumber, event };
}
