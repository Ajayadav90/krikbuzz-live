/**
 * Delivery publication never awaits the model. Identical ball outcomes share
 * generated commentary, bounding free-tier model calls without inventing facts.
 * A deterministic line remains available if the provider fails or the queue is full.
 */
export function createCommentaryService({ provider, matchQueries, broadcast, logger = console, maxEntries = 64, retryMs = 60000 }) {
  const cache = new Map();
  const pending = new Map();
  const failedUntil = new Map();
  let stopped = false;

  async function enrich({ matchId, ball }) {
    if (stopped || !ball || !provider?.commentOnBall) return;
    const { event_type, runs, extras } = ball;
    const key = JSON.stringify([event_type, runs, extras]);
    if ((failedUntil.get(key) ?? 0) > Date.now()) return;
    try {
      let line = cache.get(key);
      if (!line) {
        let request = pending.get(key);
        if (!request) {
          if (pending.size + cache.size >= maxEntries) return;
          request = Promise.resolve().then(() => provider.commentOnBall({ event_type, runs, extras }));
          pending.set(key, request);
        }
        try {
          const raw = await request;
          line = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
          if (!line || line.length > 240) throw new Error('INVALID_COMMENTARY');
          // A model must not claim a different numeric outcome.
          const allowed = new Set([String(runs), String(extras), String(runs + extras)]);
          if ((line.match(/\d+(?:\.\d+)?/g) ?? []).some(n => !allowed.has(n))) throw new Error('UNGROUNDED_COMMENTARY');
          cache.set(key, line);
          failedUntil.delete(key);
        } finally {
          if (pending.get(key) === request) pending.delete(key);
        }
      }
      if (stopped) return;
      const source = provider.providerName === 'gemini' ? 'gemini' : 'mock';
      const updated = await matchQueries.updateBallCommentary(matchId, ball.seq, line, source);
      if (updated && !stopped) broadcast(matchId, {
        type: 'commentary', matchId, seq: ball.seq,
        commentary: updated.commentary, source,
      });
    } catch {
      if (failedUntil.size >= maxEntries) failedUntil.delete(failedUntil.keys().next().value);
      failedUntil.set(key, Date.now() + retryMs);
      logger.warn?.('[commentary] AI commentary unavailable; factual fallback kept');
    }
  }
  return { enrich, stop: () => { stopped = true; } };
}
