import { AppError } from '../utils/errors.js';
import {
  ASSISTANT_SYSTEM_INSTRUCTION,
  ASSISTANT_UNAVAILABLE_MESSAGE,
  DEFAULT_ASSISTANT_MAX_OUTPUT_TOKENS,
  DEFAULT_ASSISTANT_TEMPERATURE,
  DEFAULT_ASSISTANT_TIMEOUT_MS,
  DEFAULT_GEMINI_MODEL,
  buildAssistantUserPrompt,
  normalizeAnswerText,
} from './assistantPolicy.js';
import {
  DEFAULT_SUMMARY_MAX_OUTPUT_TOKENS,
  DEFAULT_SUMMARY_TEMPERATURE,
  INNINGS_SUMMARY_SYSTEM_INSTRUCTION,
  buildInningsSummaryPrompt,
} from './inningsSummaryPolicy.js';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

function createUnavailableError() {
  return new AppError(503, 'AI_UNAVAILABLE', ASSISTANT_UNAVAILABLE_MESSAGE);
}

function extractCandidateText(envelope) {
  const parts = envelope?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return null;
  }

  const textSegments = [];
  for (const part of parts) {
    if (part?.thought === true) {
      continue;
    }
    if (typeof part?.text === 'string') {
      textSegments.push(part.text);
    }
  }

  if (textSegments.length === 0) {
    return null;
  }

  return normalizeAnswerText(textSegments.join(''));
}

/**
 * Creates a Gemini REST API generation adapter for the AI cricket assistant.
 * - Uses the configured model and authenticates strictly via x-goog-api-key header.
 * - Uses native fetch with an 8s timeout and zero automatic retries.
 * - Sends thinkingConfig.thinkingLevel='MINIMAL' with temperature 0.2 and maxOutputTokens 300.
 * - Maps all failures to 503 AI_UNAVAILABLE without exposing secrets, questions,
 *   answers, or raw provider responses.
 */
export function createGeminiAssistantProvider({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  timeoutMs = DEFAULT_ASSISTANT_TIMEOUT_MS,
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

  async function generateText({
    logPrefix,
    systemInstruction,
    userPrompt,
    temperature,
    maxOutputTokens,
  }) {
    if (!trimmedKey) {
      logger.error(`[${logPrefix}] Gemini provider unavailable code=MISSING_API_KEY`);
      throw createUnavailableError();
    }

    const requestBody = {
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        temperature,
        maxOutputTokens,
        thinkingConfig: {
          thinkingLevel: 'MINIMAL',
        },
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    try {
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
        logger.error(`[${logPrefix}] Gemini provider unavailable code=${code}`);
        throw createUnavailableError();
      }

      if (!response || !response.ok) {
        const status = Number.isInteger(response?.status) ? `HTTP_${response.status}` : 'HTTP_ERROR';
        logger.error(`[${logPrefix}] Gemini provider unavailable code=${status}`);
        throw createUnavailableError();
      }

      let envelope;
      try {
        envelope = await response.json();
      } catch (err) {
        const code = err?.name === 'AbortError' ? 'TIMEOUT' : 'INVALID_ENVELOPE_JSON';
        logger.error(`[${logPrefix}] Gemini provider unavailable code=${code}`);
        throw createUnavailableError();
      }

      const text = extractCandidateText(envelope);
      if (!text) {
        logger.error(`[${logPrefix}] Gemini provider unavailable code=EMPTY_CANDIDATE`);
        throw createUnavailableError();
      }

      return text;
    } finally {
      clearTimeout(timer);
    }
  }

  async function answerQuestion({ context, question } = {}) {
    return generateText({
      logPrefix: 'assistant',
      systemInstruction: ASSISTANT_SYSTEM_INSTRUCTION,
      userPrompt: buildAssistantUserPrompt({ context, question }),
      temperature: DEFAULT_ASSISTANT_TEMPERATURE,
      maxOutputTokens: DEFAULT_ASSISTANT_MAX_OUTPUT_TOKENS,
    });
  }

  async function summarizeInnings({ context } = {}) {
    return generateText({
      logPrefix: 'summary',
      systemInstruction: INNINGS_SUMMARY_SYSTEM_INSTRUCTION,
      userPrompt: buildInningsSummaryPrompt({ context }),
      temperature: DEFAULT_SUMMARY_TEMPERATURE,
      maxOutputTokens: DEFAULT_SUMMARY_MAX_OUTPUT_TOKENS,
    });
  }

  return {
    providerName: 'gemini',
    model: trimmedModel,
    answerQuestion,
    summarizeInnings,
  };
}
