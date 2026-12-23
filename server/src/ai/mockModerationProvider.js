import { formatAllowedResult, formatRejectedResult } from './moderationPolicy.js';

const MOCK_RULES = Object.freeze([
  {
    category: 'threat',
    pattern: /\b(i will kill you|kill you|gonna hurt you|shoot you|bomb the)\b/i,
  },
  {
    category: 'self_harm',
    pattern: /\b(kill yourself|kys|end your life)\b/i,
  },
  {
    category: 'hate_speech',
    pattern: /\b(hate speech sample|go back to where you came from|subhuman)\b/i,
  },
  {
    category: 'sexual_content',
    pattern: /\b(explicit sexual|send nudes|nsfw porn)\b/i,
  },
  {
    category: 'harassment',
    pattern: /\b(you are pathetic loser|shut up idiot|harass you)\b/i,
  },
  {
    category: 'abuse',
    pattern: /\b(abusive attack sample|die trash)\b/i,
  },
]);

/**
 * Deterministic, dependency-free moderation provider for tests and local offline
 * development when AI_PROVIDER=mock. Never used as a silent fallback for Gemini.
 */
export function createMockModerationProvider() {
  async function moderateMessage({ text } = {}) {
    const content = typeof text === 'string' ? text : '';
    for (const rule of MOCK_RULES) {
      if (rule.pattern.test(content)) {
        return formatRejectedResult(rule.category);
      }
    }
    return formatAllowedResult();
  }

  return {
    providerName: 'mock',
    moderateMessage,
  };
}
