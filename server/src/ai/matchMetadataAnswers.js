// Exact, server-owned fixture facts do not require a model call. Match only
// clear questions about current metadata; let other questions use the normal
// classifier rather than guessing from an isolated keyword.
const TEAMS_QUESTION = /^(?:(?:which|what) (?:two )?teams(?: (?:are |will be )?(?:currently |being )?(?:playing|participating|competing|participate|compete)(?: in (?:this|the|current) (?:match|fixture|game))?| (?:are )?in (?:this|the|current) (?:match|fixture|game))?|who (?:are|is) playing(?: in (?:this|the|current) (?:match|fixture|game))?|(?:who are|name|list) the (?:two )?teams|(?:current |participating )?teams)$/i;
const FORMAT_QUESTION = /^(?:(?:what|which) (?:is (?:the )?)?(?:match )?format(?: (?:match is (?:it|this)|is (?:it|this(?: match)?|the match)|of (?:this|the|current) match))?|(?:what|which) (?:type|kind) of match(?: is (?:it|this))?|(?:is this|is it) (?:a )?t20(?: match)?|(?:match )?format|(?:how many|number of) overs per (?:side|team|innings))$/i;

export function getExplicitMetadataIntents(question) {
  if (typeof question !== 'string') return null;
  const cleaned = question.trim().toLowerCase()
    .replace(/^(?:hey|hi|hello)[,\s]+/, '')
    .replace(/^please\s+/, '')
    .replace(/[?.!]+$/, '').trim();
  if (!cleaned) return null;
  const clauses = cleaned.split(/\s+(?:and|also)\s+|\s*[?;,]\s*/)
    .map(clause => clause.trim().replace(/^please\s+/, '')).filter(Boolean);
  if (clauses.length === 0 || clauses.length > 4) return null;
  const intents = [];
  for (const clause of clauses) {
    if (TEAMS_QUESTION.test(clause)) intents.push('TEAMS');
    else if (FORMAT_QUESTION.test(clause)) intents.push('FORMAT');
    else return null;
  }
  return [...new Set(intents)];
}

export function answerMetadataIntent(context, intent) {
  if (intent === 'TEAMS') {
    const teams = context?.match?.teams;
    return Array.isArray(teams) && teams.length === 2 && teams.every(team => typeof team === 'string' && team.trim())
      ? `${teams[0]} and ${teams[1]} are playing in this simulated fixture.`
      : 'Team identities are not recorded for this match.';
  }
  if (intent === 'FORMAT') {
    return context?.match_state?.max_overs === 20
      ? 'This is a simulated T20 match: 20 overs per team, with six legal deliveries per over.'
      : 'This is a simulated two-innings match without a recorded overs limit.';
  }
  return null;
}

export function answerExplicitMetadataQuestion(context, question) {
  const intents = getExplicitMetadataIntents(question);
  return intents ? intents.map(intent => answerMetadataIntent(context, intent)).join(' ') : null;
}
