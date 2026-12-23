import { buildApiUrl } from '../config/env.js';

/**
 * Standardized API error shape aligned with the backend error envelope:
 * { error: { code, message, details? } }.
 */
export class ApiError extends Error {
  constructor({
    status = 0,
    code = 'NETWORK_ERROR',
    message = 'Unable to reach the server. Please check your connection.',
    details = undefined,
    retryAfterSeconds = null,
    isNetworkError = false,
  } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
    this.isNetworkError = isNetworkError;
  }
}

function parseRetryAfterSeconds(headerValue) {
  if (!headerValue) {
    return null;
  }
  const trimmed = String(headerValue).trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : null;
  }
  const retryDateMs = Date.parse(trimmed);
  if (Number.isFinite(retryDateMs)) {
    const deltaSeconds = Math.ceil((retryDateMs - Date.now()) / 1000);
    return deltaSeconds > 0 ? deltaSeconds : 0;
  }
  return null;
}

async function parseResponseBody(response) {
  const contentType = response.headers?.get?.('content-type') ?? '';
  const isJson = contentType.toLowerCase().includes('application/json');

  if (response.status === 204) {
    return null;
  }

  if (isJson) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  try {
    const text = await response.text();
    return text.trim().length > 0 ? text : null;
  } catch {
    return null;
  }
}

function buildErrorFromResponse(response, body) {
  const errorPayload = body && typeof body === 'object' ? body.error : null;
  const status = response.status;
  const retryAfterSeconds = parseRetryAfterSeconds(
    response.headers?.get?.('retry-after')
  );

  const code =
    typeof errorPayload?.code === 'string' && errorPayload.code.trim().length > 0
      ? errorPayload.code
      : status >= 500
        ? 'SERVER_ERROR'
        : 'REQUEST_FAILED';

  const message =
    typeof errorPayload?.message === 'string' && errorPayload.message.trim().length > 0
      ? errorPayload.message
      : `Request failed with status ${status}.`;

  return new ApiError({
    status,
    code,
    message,
    details: errorPayload?.details,
    retryAfterSeconds,
    isNetworkError: false,
  });
}

let authBridge = {
  getToken: null,
  onUnauthorized: null,
};

/**
 * Registers runtime auth callbacks from AuthContext without introducing circular imports.
 * Only requests made with `auth: true` (or an explicit `token`) attach Authorization
 * or invoke `onUnauthorized` on HTTP 401.
 */
export function configureApiAuth({ getToken = null, onUnauthorized = null } = {}) {
  authBridge = {
    getToken: typeof getToken === 'function' ? getToken : null,
    onUnauthorized: typeof onUnauthorized === 'function' ? onUnauthorized : null,
  };
}

/**
 * Native fetch wrapper with centralized base URL, JSON serialization, optional
 * Bearer authentication, standardized ApiError mapping, and session-expiration
 * handling for authenticated requests.
 *
 * Never logs tokens, passwords, request bodies, or sensitive responses.
 */
export async function apiRequest(
  path,
  {
    method = 'GET',
    body = undefined,
    token = null,
    auth = false,
    headers = {},
    signal = undefined,
    onUnauthorized = null,
    fetchFn = globalThis.fetch,
  } = {}
) {
  const requestHeaders = {
    Accept: 'application/json',
    ...headers,
  };

  const explicitToken = typeof token === 'string' ? token.trim() : '';
  const bridgeToken =
    !explicitToken && auth && typeof authBridge.getToken === 'function'
      ? String(authBridge.getToken() ?? '').trim()
      : '';
  const resolvedToken = explicitToken || bridgeToken;
  const isAuthenticatedRequest = resolvedToken.length > 0;

  if (isAuthenticatedRequest) {
    requestHeaders.Authorization = `Bearer ${resolvedToken}`;
  }

  const hasBody = body !== undefined;
  if (hasBody) {
    requestHeaders['Content-Type'] = 'application/json';
  }

  let response;
  try {
    response = await fetchFn(buildApiUrl(path), {
      method,
      headers: requestHeaders,
      body: hasBody ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw err;
    }
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Network error. Unable to reach Krikbuzz Live API.',
      isNetworkError: true,
    });
  }

  const parsedBody = await parseResponseBody(response);

  if (!response.ok) {
    const apiError = buildErrorFromResponse(response, parsedBody);
    const unauthorizedHandler =
      typeof onUnauthorized === 'function'
        ? onUnauthorized
        : isAuthenticatedRequest
          ? authBridge.onUnauthorized
          : null;

    if (apiError.status === 401 && typeof unauthorizedHandler === 'function') {
      try {
        unauthorizedHandler(apiError, { token: resolvedToken });
      } catch {
        // Never mask the original ApiError(401) if the cleanup callback fails.
      }
    }
    throw apiError;
  }

  return parsedBody;
}

export function apiGet(path, options = {}) {
  return apiRequest(path, { ...options, method: 'GET' });
}

export function apiPost(path, body, options = {}) {
  return apiRequest(path, { ...options, method: 'POST', body });
}
