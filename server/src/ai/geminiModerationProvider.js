import { AppError } from '../utils/errors.js';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_MODERATION_TIMEOUT_MS,
  MODERATION_CATEGORIES,
  MODERATION_SYSTEM_INSTRUCTION,
  formatAllowedResult,
  formatRejectedResult,
  moderationDecisionSchema,
  wrapUntrustedMessage,
} from './moderationPolicy.js';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_OUTPUT_TOKENS = 64;
const UNAVAILABLE_MESSAGE = 'Chat moderation is temporarily unavailable';

function createUnavailableError() {
  return new AppError(503, 'MODERATION_UNAVAILABLE', UNAVAILABLE_MESSAGE);
}

/**
 * Creates a Gemini REST API moderation adapter using native fetch.
 * - Authenticates strictly via the x-goog-api-key header (never in URL query params).
 * - Enforces a request timeout, limited output tokens, and Zod-validated JSON output.
 * - Fails closed with 503 MODERATION_UNAVAILABLE on missing keys, HTTP errors,
 *   timeouts, network errors, or malformed/ambiguous responses.
 * - Never retries automatically and never logs keys, URLs with secrets, chat text,
 *   or raw provider responses.
 */
export function createGeminiModerationProvider({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  timeoutMs = DEFAULT_MODERATION_TIMEOUT_MS,
  fetchFn = globalThis.fetch,
  logger = console,
} = {}) {
  if (typeof model !== 'string' || model.trim().length === 0) {
    throw new TypeError('Gemini model must be a non-empty string');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError('timeoutMs must be a positive integer');
  }
  if (typeof fetchFn !== 'function') {
    throw new TypeError('fetchFn must be a function');
  }

  const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const trimmedModel = model.trim();
  const endpointUrl = `${GEMINI_API_BASE}/${encodeURIComponent(trimmedModel)}:generateContent`;

  async function moderateMessage({ text } = {}) {
    if (!trimmedKey) {
      logger.error('[moderation] Gemini provider unavailable code=MISSING_API_KEY');
      throw createUnavailableError();
    }

    const requestBody = {
      systemInstruction: {
        parts: [{ text: MODERATION_SYSTEM_INSTRUCTION }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: wrapUntrustedMessage(text) }],
        },
      ],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            allowed: { type: 'BOOLEAN' },
            category: {
              type: 'STRING',
              nullable: true,
              enum: [...MODERATION_CATEGORIES],
            },
          },
          required: ['allowed', 'category'],
        },
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    let response;
    try {
      response = await fetchFn(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': trimmedKey,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
    } catch (err) {
      const code = err?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR';
      logger.error(`[moderation] Gemini provider unavailable code=${code}`);
      throw createUnavailableError();
    } finally {
      clearTimeout(timer);
    }

    if (!response || !response.ok) {
      const status = Number.isInteger(response?.status) ? `HTTP_${response.status}` : 'HTTP_ERROR';
      logger.error(`[moderation] Gemini provider unavailable code=${status}`);
      throw createUnavailableError();
    }

    let envelope;
    try {
      envelope = await response.json();
    } catch {
      logger.error('[moderation] Gemini provider unavailable code=INVALID_ENVELOPE_JSON');
      throw createUnavailableError();
    }

    const rawDecisionText = envelope?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof rawDecisionText !== 'string' || rawDecisionText.trim().length === 0) {
      logger.error('[moderation] Gemini provider unavailable code=EMPTY_CANDIDATE');
      throw createUnavailableError();
    }

    let parsedJson;
    try {
      parsedJson = JSON.parse(rawDecisionText);
    } catch {
      logger.error('[moderation] Gemini provider unavailable code=INVALID_DECISION_JSON');
      throw createUnavailableError();
    }

    const validated = moderationDecisionSchema.safeParse(parsedJson);
    if (!validated.success) {
      logger.error('[moderation] Gemini provider unavailable code=INVALID_DECISION_SCHEMA');
      throw createUnavailableError();
    }

    return validated.data.allowed
      ? formatAllowedResult()
      : formatRejectedResult(validated.data.category);
  }

  return {
    providerName: 'gemini',
    model: trimmedModel,
    moderateMessage,
  };
}
