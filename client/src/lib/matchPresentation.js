import { getInningsViewModel } from './matchState.js';

// These are explicitly fictional display identities for the simulated demo only.
// The server stores innings rather than team rosters; never claim player data exists.
const DEMO_TEAMS = Object.freeze([
  Object.freeze({ name: 'Hyderabad Hawks', short: 'HYH', nickname: 'Hawks', initials: 'H', color: 'green' }),
  Object.freeze({ name: 'Mumbai Blazers', short: 'MBZ', nickname: 'Blazers', initials: 'B', color: 'blue' }),
]);

function demoTeams(fixture) {
  return Array.isArray(fixture) && fixture.length === 2 && fixture.every(team =>
    typeof team?.name === 'string' && typeof team.short === 'string' && typeof team.nickname === 'string')
    ? fixture : DEMO_TEAMS;
}

export function getInningsLabel(matchId, number, compact = false, fixture = null) {
  const team = matchId === 'demo' ? demoTeams(fixture)[number - 1] : null;
  return team ? (compact ? team.short : team.name) : `${compact ? 'Inn' : 'Innings'} ${number}`;
}

export function getMatchPresentation(matchId, score, fixture = null) {
  const isDemo = matchId === 'demo';
  const teams = isDemo ? demoTeams(score?.fixture ?? fixture) : [
    { name: 'First innings', short: 'Inn 1', initials: '1', color: 'green' },
    { name: 'Second innings', short: 'Inn 2', initials: '2', color: 'blue' },
  ];
  const model = getInningsViewModel(score);
  const innings = teams.map((team, index) => {
    const number = index + 1;
    const data = score?.innings?.[number];
    const known = Number.isInteger(data?.total_runs) && data.total_runs >= 0 &&
      Number.isInteger(data?.wickets) && data.wickets >= 0 &&
      typeof data?.overs === 'string' && /^\d+\.[0-5]$/.test(data.overs) &&
      Number.isInteger(data?.total_deliveries) && data.total_deliveries > 0;
    return { ...team, number, data: known ? data : null, active: model?.currentInnings === number };
  });
  const active = innings.find((row) => row.active);
  // A missing first-innings snapshot must never become an inferred target of 1.
  const target = innings[0].data ? model?.target ?? null : null;
  const complete = Boolean(model?.isMatchComplete && target !== null && innings[1].data);
  const inningsBreak = Boolean(model?.isInningsBreak && innings[0].data);
  const maxOvers = model?.maxOvers ?? null;
  const legalBalls = inningsBreak ? 0 : active?.data?.legal_balls;
  const ballsRemaining = maxOvers !== null && Number.isInteger(legalBalls)
    ? Math.max(0, maxOvers * 6 - legalBalls) : null;
  const runsNeeded = target !== null && (inningsBreak || active?.number === 2)
    ? Math.max(0, target - (inningsBreak ? 0 : active.data?.total_runs ?? target)) : null;
  const requiredRate = !complete && runsNeeded !== null && ballsRemaining > 0
    ? runsNeeded * 6 / ballsRemaining : null;
  let context = 'Waiting for the first delivery.';
  if (model && active?.data) {
    if (complete && model.completionReason === 'target_reached') {
      const remaining = Math.max(0, 10 - active.data.wickets);
      context = `${teams[1].name} win by ${remaining} ${remaining === 1 ? 'wicket' : 'wickets'}.`;
    } else if (complete && ['all_out', 'overs_exhausted'].includes(model.completionReason)) {
      const margin = target - 1 - active.data.total_runs;
      context = margin === 0 ? 'Match tied.' : `${teams[0].name} win by ${margin} ${margin === 1 ? 'run' : 'runs'}.`;
    } else if (inningsBreak && target !== null) {
      context = `${teams[1].name} to chase ${target}${maxOvers ? ` in ${maxOvers} overs` : ''}.`;
    } else if (model.currentInnings === 2 && target !== null) {
      const needed = Math.max(0, target - active.data.total_runs);
      context = `${teams[1].name} need ${needed} ${needed === 1 ? 'run' : 'runs'}${ballsRemaining !== null ? ` off ${ballsRemaining} ${ballsRemaining === 1 ? 'ball' : 'balls'}` : ' to win'}.`;
    } else {
      context = model.currentInnings === 2 ? 'Chase score available; target not yet known.' : `${active.name} batting first.`;
    }
  } else if (model) {
    context = 'Waiting for the innings score.';
  }
  return { isDemo, innings, active, context, target, complete, inningsBreak, maxOvers, ballsRemaining, requiredRate,
    title: isDemo ? `${teams[0].nickname} vs ${teams[1].nickname}` : 'Live cricket' };
}
