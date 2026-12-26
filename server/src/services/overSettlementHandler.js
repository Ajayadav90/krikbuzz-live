import { BALLS_PER_OVER, T20_OVERS, isLegalDelivery } from '../domain/cricketRules.js';
import { buildLeaderboardMessage } from '../ws/wsProtocol.js';

function getSafeErrorTag(err) {
  return err?.code || err?.name || 'ERROR';
}

/**
 * Creates a post-commit handler that detects when a legal delivery completes an over,
 * idempotently settles unscored predictions via predictionService, and broadcasts
 * a single leaderboard update event when one or more predictions are newly scored.
 *
 * Errors are isolated and safely logged so already-persisted balls and the live
 * simulator are never disrupted.
 */
export function createOverSettlementHandler({
  predictionService,
  broadcastEvent = () => {},
  logger = console,
} = {}) {
  if (
    !predictionService ||
    typeof predictionService.settleCompletedOver !== 'function' ||
    typeof predictionService.getLeaderboard !== 'function'
  ) {
    throw new TypeError(
      'predictionService with settleCompletedOver and getLeaderboard methods is required'
    );
  }
  if (typeof broadcastEvent !== 'function') {
    throw new TypeError('broadcastEvent must be a function');
  }

  return async function handleBallPersisted(event) {
    const matchId = event?.matchId;
    const ball = event?.ball;
    const score = event?.score;

    if (
      typeof matchId !== 'string' ||
      matchId.trim().length === 0 ||
      !ball ||
      typeof ball !== 'object' ||
      !score ||
      !Array.isArray(score.over_totals)
    ) {
      return { settled: false, reason: 'invalid_event' };
    }

    let isLegal;
    try {
      isLegal = isLegalDelivery(ball.event_type);
    } catch {
      return { settled: false, reason: 'invalid_event_type' };
    }

    // Wides and no-balls never complete an over and must not trigger settlement.
    const innings = score.innings?.[ball.innings];
    const inningsEnded = innings?.wickets >= 10 ||
      (score.max_overs === T20_OVERS && innings?.legal_balls >= T20_OVERS * BALLS_PER_OVER) || (ball.innings === 2 &&
      innings?.total_deliveries > 0 && innings.total_runs > (score.innings?.[1]?.total_runs ?? Infinity));
    if (!isLegal && !inningsEnded) {
      return { settled: false, reason: 'illegal_delivery' };
    }

    const overEntry = score.over_totals.find(
      (entry) => entry.innings === ball.innings && entry.over_number === ball.over_number
    );

    if (
      !overEntry ||
      (!inningsEnded && (overEntry.is_complete !== true ||
      overEntry.legal_balls !== BALLS_PER_OVER))
    ) {
      return { settled: false, reason: 'over_incomplete' };
    }

    // Separate challenge; score once from persisted deliveries, including extras.
    // A failure here must not prevent the mandatory runs settlement.
    if (typeof predictionService.settleCompletedEventOver === 'function' &&
        Number.isSafeInteger(ball.round_number)) {
      try {
        const eventScored = await predictionService.settleCompletedEventOver({
          matchId: matchId.trim(), innings: ball.innings, overNumber: ball.over_number,
          roundNumber: ball.round_number,
        });
        if (eventScored.length > 0) {
          await broadcastEvent(matchId.trim(), {
            type: 'event_predictions', matchId: matchId.trim(),
            roundNumber: ball.round_number, innings: ball.innings, over: ball.over_number,
          });
        }
      } catch (err) {
        logger.error(`[overSettlement] Event challenge failed code=${getSafeErrorTag(err)}`);
      }
    }

    let settlement;
    try {
      settlement = await predictionService.settleCompletedOver({
        matchId: matchId.trim(),
        innings: overEntry.innings,
        over_number: overEntry.over_number,
        total_runs: overEntry.total_runs,
      });
    } catch (err) {
      logger.error(
        `[overSettlement] Failed to settle match=${matchId.trim()} innings=${overEntry.innings} over=${overEntry.over_number} code=${getSafeErrorTag(err)}`
      );
      return { settled: false, reason: 'settlement_error' };
    }

    const scoredCount = Array.isArray(settlement?.scored) ? settlement.scored.length : 0;
    if (scoredCount === 0) {
      return { settled: false, reason: 'no_predictions_settled', settlement };
    }

    let leaderboardResult;
    try {
      leaderboardResult = await predictionService.getLeaderboard(matchId.trim());
    } catch (err) {
      logger.error(
        `[overSettlement] Failed to load leaderboard match=${matchId.trim()} innings=${overEntry.innings} over=${overEntry.over_number} code=${getSafeErrorTag(err)}`
      );
      return { settled: true, scoredCount, broadcast: false, reason: 'leaderboard_error' };
    }

    const message = buildLeaderboardMessage({
      matchId: matchId.trim(),
      innings: settlement.innings,
      over: settlement.over,
      actualRuns: settlement.actual_runs,
      actualBucket: settlement.actual_bucket,
      scoredCount,
      leaderboard: leaderboardResult?.leaderboard || [],
    });

    try {
      await broadcastEvent(matchId.trim(), message);
    } catch (err) {
      logger.error(
        `[overSettlement] Failed to broadcast leaderboard match=${matchId.trim()} innings=${overEntry.innings} over=${overEntry.over_number} code=${getSafeErrorTag(err)}`
      );
      return { settled: true, scoredCount, broadcast: false, reason: 'broadcast_error', message };
    }

    return { settled: true, scoredCount, broadcast: true, message };
  };
}
