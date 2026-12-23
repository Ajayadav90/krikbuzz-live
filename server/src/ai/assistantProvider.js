import { createGeminiAssistantProvider } from './geminiAssistantProvider.js';
import { createMockAssistantProvider } from './mockAssistantProvider.js';

/**
 * Selects the configured AI cricket assistant provider based on AI_PROVIDER.
 * Never silently falls back to mock generation when 'gemini' is selected.
 */
export function createAssistantProvider({
  env,
  fetchFn,
  timeoutMs,
  logger = console,
} = {}) {
  const provider = env?.aiProvider || 'gemini';

  if (provider === 'mock') {
    return createMockAssistantProvider();
  }

  if (provider === 'gemini') {
    return createGeminiAssistantProvider({
      apiKey: env?.geminiApiKey || '',
      model: env?.geminiModel,
      timeoutMs,
      fetchFn,
      logger,
    });
  }

  throw new TypeError(`Unsupported AI assistant provider: ${String(provider)}`);
}
