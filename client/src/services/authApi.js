import { ApiError, apiPost } from '../lib/apiClient.js';
import { sanitizeUser } from '../lib/authSession.js';

function normalizeAuthResponse(data) {
  const token = typeof data?.token === 'string' ? data.token.trim() : '';
  const user = sanitizeUser(data?.user);

  if (!token || !user) {
    throw new ApiError({
      status: 500,
      code: 'INVALID_AUTH_RESPONSE',
      message: 'Received an unexpected authentication response from the server.',
    });
  }

  return { token, user };
}

/**
 * Registers a new user via POST /api/auth/signup.
 * Returns `{ token, user: { id, name, email, role } }`.
 * Never logs credentials or tokens.
 */
export async function signupRequest({ name, email, password }, options = {}) {
  const data = await apiPost(
    '/api/auth/signup',
    { name, email, password },
    { ...options, auth: false }
  );
  return normalizeAuthResponse(data);
}

/**
 * Authenticates an existing user via POST /api/auth/login.
 * Returns `{ token, user: { id, name, email, role } }`.
 * Never logs credentials or tokens.
 */
export async function loginRequest({ email, password }, options = {}) {
  const data = await apiPost(
    '/api/auth/login',
    { email, password },
    { ...options, auth: false }
  );
  return normalizeAuthResponse(data);
}
