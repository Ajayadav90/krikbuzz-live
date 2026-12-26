// Fictional teams, not real-world fixtures. The persisted index makes every
// historical round's team identities stable across deploys and reconnects.
const HAWKS = { name: 'Hyderabad Hawks', short: 'HYH', nickname: 'Hawks' };
const BLAZERS = { name: 'Mumbai Blazers', short: 'MBZ', nickname: 'Blazers' };
const KINGSMEN = { name: 'Chennai Kingsmen', short: 'CHK', nickname: 'Kingsmen' };
const FALCONS = { name: 'Delhi Falcons', short: 'DLF', nickname: 'Falcons' };
const TITANS = { name: 'Bengaluru Titans', short: 'BGT', nickname: 'Titans' };
const KNIGHTSMEN = { name: 'Kolkata Knightsmen', short: 'KKN', nickname: 'Knightsmen' };

const FIXTURES = [
  [HAWKS, BLAZERS],
  [KINGSMEN, FALCONS],
  [TITANS, KNIGHTSMEN],
  [BLAZERS, FALCONS],
  [HAWKS, KINGSMEN],
];
export const DEMO_FIXTURE_COUNT = FIXTURES.length;

export function getDemoFixture(index = 0) {
  const selected = FIXTURES[index] ?? FIXTURES[0];
  return selected.map((team, i) => ({
    ...team, initials: team.nickname[0], color: i === 0 ? 'green' : 'blue',
  }));
}

// The result uses the completed round's score and fixture, not the new match.
export function buildDemoResult(roundNumber, score, fixture) {
  if (!Number.isSafeInteger(roundNumber) || roundNumber < 1 || !Array.isArray(fixture) || fixture.length !== 2) return null;
  const first = score?.innings?.[1];
  const second = score?.innings?.[2];
  if (!first?.total_deliveries || !second?.total_deliveries) return null;
  const reached = second.total_runs > first.total_runs;
  const exhausted = second.wickets >= 10 ||
    (score.max_overs === 20 && second.legal_balls >= 120);
  if (!reached && !exhausted) return null;
  const margin = reached ? 10 - second.wickets : first.total_runs - second.total_runs;
  const winner = reached ? fixture[1] : margin > 0 ? fixture[0] : null;
  const unit = reached ? 'wicket' : 'run';
  return {
    roundNumber,
    lastSeq: score.last_seq,
    text: winner ? `${winner.name} won by ${margin} ${unit}${margin === 1 ? '' : 's'}.` : 'Match tied.',
    teams: fixture.map((team, i) => {
      const innings = i === 0 ? first : second;
      return { name: team.name, short: team.short, runs: innings.total_runs, wickets: innings.wickets, overs: innings.overs };
    }),
  };
}

export function addDemoPresentation(score, { matchId, roundNumber, fixtureIndex }) {
  if (matchId !== 'demo' || !Number.isInteger(fixtureIndex)) return score;
  const fixture = getDemoFixture(fixtureIndex);
  const result = buildDemoResult(roundNumber, score, fixture);
  return { ...score, fixture, ...(result ? { result } : {}) };
}
