import { AppError } from '../utils/errors.js';
import { verifyAccessToken } from '../utils/jwt.js';

export const ALLOWED_ROLES = Object.freeze(['fan', 'user', 'admin', 'scorer']);
const ALLOWED_ROLE_SET = new Set(ALLOWED_ROLES);

function extractBearerToken(authorizationHeader) {
  if (typeof authorizationHeader !== 'string') {
    return null;
  }

  const trimmed = authorizationHeader.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const parts = trimmed.split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || parts[1].length === 0) {
    return null;
  }

  return parts[1];
}

/**
 * Creates Express middleware that authenticates requests using a Bearer JWT.
 * Reuses verifyAccessToken so signature/expiration checks are never duplicated.
 * Attaches only { id, email, role } to req.user and never logs tokens or secrets.
 */
export function createRequireAuth({
  jwtConfig,
  verifyAccessTokenFn = verifyAccessToken,
} = {}) {
  return function requireAuth(req, _res, next) {
    const token = extractBearerToken(req.headers?.authorization);
    if (!token) {
      return next(AppError.unauthorized('Authentication required'));
    }

    let claims;
    try {
      claims = verifyAccessTokenFn(token, jwtConfig);
    } catch (err) {
      return next(err);
    }

    if (
      !claims ||
      typeof claims.sub !== 'string' ||
      claims.sub.trim().length === 0 ||
      typeof claims.email !== 'string' ||
      claims.email.trim().length === 0 ||
      !ALLOWED_ROLE_SET.has(claims.role)
    ) {
      return next(AppError.unauthorized('Invalid authentication token'));
    }

    req.user = Object.freeze({
      id: claims.sub,
      email: claims.email,
      role: claims.role,
    });

    return next();
  };
}

/**
 * Creates Express middleware restricting access to users whose verified JWT role
 * matches one of the allowed roles ('user', 'admin', 'scorer').
 * Ignores any role values supplied in request body, query, or params.
 */
export function requireRole(...allowedRoles) {
  if (allowedRoles.length === 0) {
    throw new TypeError('requireRole requires at least one allowed role');
  }

  for (const role of allowedRoles) {
    if (!ALLOWED_ROLE_SET.has(role)) {
      throw new TypeError(`Unsupported role: ${String(role)}`);
    }
  }

  const permittedRoles = new Set(allowedRoles);

  return function authorizeRole(req, _res, next) {
    if (!req.user) {
      return next(AppError.unauthorized('Authentication required'));
    }

    if (!permittedRoles.has(req.user.role)) {
      return next(AppError.forbidden('Insufficient permissions'));
    }

    return next();
  };
}
