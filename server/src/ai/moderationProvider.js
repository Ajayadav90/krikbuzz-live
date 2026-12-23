import { createGeminiModerationProvider } from './geminiModerationProvider.js';
import { createMockModerationProvider } from './mockModerationProvider.js';

/**
 * Selects the configured chat moderation provider based on AI_PROVIDER.
 * Never silently falls back to mock moderation when 'gemini' is selected.
 */
export function createModerationProvider({
  env,
  fetchFn,
  timeoutMs,
  logger = console,
} = {}) {
  const provider = env?.aiProvider || 'gemini';

  if (provider === 'mock') {
    return createMockModerationProvider();
  }

  if (provider === 'gemini') {
    return createGeminiModerationProvider({
      apiKey: env?.geminiApiKey || '',
      model: env?.geminiModel,
      timeoutMs,
      fetchFn,
      logger,
    });
  }

  throw new TypeError(`Unsupported AI moderation provider: ${String(provider)}`);
}
