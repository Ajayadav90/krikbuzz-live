/**
 * Cricket fans count individual overs from 1; storage, replay and prediction
 * APIs count them from 0. Convert only when rendering an AI answer or its prompt.
 */
export function toDisplayOverNumber(overIndex) {
  return Number.isSafeInteger(overIndex) && overIndex >= 0 && overIndex < Number.MAX_SAFE_INTEGER
    ? overIndex + 1
    : null;
}

/**
 * Give prose-generating providers fan-facing ordinal labels rather than raw
 * storage indices. JSON's replacer does not modify the original match context.
 * Keep completed-overs notation (e.g. 15.4), ball numbers, and all stats intact.
 */
export function serializeFanMatchContext(context) {
  return JSON.stringify(context ?? {}, (key, value) => {
    if (key === 'over_number' || key === 'current_over') {
      return toDisplayOverNumber(value);
    }
    return value;
  });
}
