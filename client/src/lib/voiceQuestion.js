import { MAX_ASK_QUESTION_LENGTH } from '../services/aiApi.js';

export function getSpeechRecognition(scope = globalThis) {
  const Recognition = scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
  return typeof Recognition === 'function' ? Recognition : null;
}

export function readVoiceTranscript(event) {
  const result = [];
  for (let i = 0; i < (event?.results?.length ?? 0); i++) {
    if (event.results[i]?.isFinal === false) continue;
    const text = event.results[i]?.[0]?.transcript;
    if (typeof text === 'string') result.push(text.trim());
  }
  return result.join(' ').trim().slice(0, MAX_ASK_QUESTION_LENGTH);
}
