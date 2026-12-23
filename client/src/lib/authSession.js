export const AUTH_STORAGE_KEY = 'krikbuzz_auth';

function getDefaultStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function decodeBase64Url(segment) {
  if (typeof segment !== 'string' || segment.length === 0) {
    return null;
  }
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(paddingLength);

  try {
    if (typeof atob === 'function') {
      const binary = atob(padded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder().decode(bytes);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8');
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Decodes a JWT payload segment strictly to inspect non-authoritative UI claims
 * such as `exp`. Never verifies signatures — the backend remains authoritative.
 */
export function decodeJwtPayload(token) {
  if (typeof token !== 'string') {
    return null;
  }
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
    return null;
  }
  const jsonText = decodeBase64Url(parts[1]);
  if (!jsonText) {
    return null;
  }
  try {
    const payload = JSON.parse(jsonText);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Returns true only if the token is a structurally valid JWT with a future `exp`.
 */
export function isTokenUsable(token, nowMs = Date.now()) {
  const payload = decodeJwtPayload(token);
  if (!payload) {
    return false;
  }
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    return false;
  }
  return payload.exp * 1000 > nowMs;
}

/**
 * Projects only safe public/account fields. Never stores passwords or extras.
 */
export function sanitizeUser(user) {
  if (!user || typeof user !== 'object' || Array.isArray(user)) {
    return null;
  }
  const { id, name, email, role } = user;
  if (
    typeof id !== 'string' ||
    id.trim().length === 0 ||
    typeof name !== 'string' ||
    name.trim().length === 0 ||
    typeof email !== 'string' ||
    email.trim().length === 0 ||
    typeof role !== 'string' ||
    role.trim().length === 0
  ) {
    return null;
  }
  return {
    id: id.trim(),
    name: name.trim(),
    email: email.trim(),
    role: role.trim(),
  };
}

/**
 * Safely reads and validates `{ token, user }` from localStorage.
 * Discards malformed or expired sessions immediately without crashing.
 */
export function loadStoredSession(storage = getDefaultStorage(), nowMs = Date.now()) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null;
  }
  let raw;
  try {
    raw = storage.getItem(AUTH_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearStoredSession(storage);
    return null;
  }

  const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
  const user = sanitizeUser(parsed?.user);

  if (!token || !user || !isTokenUsable(token, nowMs)) {
    clearStoredSession(storage);
    return null;
  }

  return { token, user };
}

/**
 * Persists `{ token, user }` safely in localStorage. Never stores passwords.
 */
export function saveStoredSession(session, storage = getDefaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function') {
    return false;
  }
  const token = typeof session?.token === 'string' ? session.token.trim() : '';
  const user = sanitizeUser(session?.user);
  if (!token || !user) {
    return false;
  }
  try {
    storage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ token, user }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Clears the stored auth session safely.
 */
export function clearStoredSession(storage = getDefaultStorage()) {
  if (!storage || typeof storage.removeItem !== 'function') {
    return;
  }
  try {
    storage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors in restricted environments.
  }
}
