import jwt from 'jsonwebtoken';
import { AppError } from './errors.js';

const JWT_ALGORITHM = 'HS256';

function assertJwtSecret(config) {
  const secret = config?.jwtSecret;
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    throw new Error('JWT_SECRET is not configured');
  }
  return secret;
}

function assertJwtExpiresIn(config) {
  const expiresIn = config?.jwtExpiresIn;
  const isValidString = typeof expiresIn === 'string' && expiresIn.trim().length > 0;
  const isValidNumber =
    typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0;

  if (!isValidString && !isValidNumber) {
    throw new Error('JWT_EXPIRES_IN is not configured validly');
  }
  return isValidString ? expiresIn.trim() : expiresIn;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Signs an access JWT using HS256 and configured { jwtSecret, jwtExpiresIn }.
 * Uses the standard `sub` claim for user ID alongside `email` and `role`.
 */
export function signAccessToken(user, config) {
  const secret = assertJwtSecret(config);
  const expiresIn = assertJwtExpiresIn(config);

  if (
    !user ||
    !isNonEmptyString(user.id) ||
    !isNonEmptyString(user.email) ||
    !isNonEmptyString(user.role)
  ) {
    throw new TypeError('Token payload requires non-empty id, email, and role strings');
  }

  const payload = {
    sub: user.id,
    email: user.email,
    role: user.role,
  };

  try {
    return jwt.sign(payload, secret, {
      algorithm: JWT_ALGORITHM,
      expiresIn,
    });
  } catch {
    throw new Error('Invalid JWT_EXPIRES_IN configuration');
  }
}

/**
 * Verifies an access JWT signature, algorithm (HS256), expiration, and required claims.
 * Throws a config Error if JWT_SECRET is missing, or AppError(401) for invalid/expired tokens.
 */
export function verifyAccessToken(token, config) {
  const secret = assertJwtSecret(config);

  if (typeof token !== 'string' || token.trim().length === 0) {
    throw AppError.unauthorized('Invalid authentication token');
  }

  let decoded;
  try {
    decoded = jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
    });
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      throw AppError.unauthorized('Authentication token has expired');
    }
    throw AppError.unauthorized('Invalid authentication token');
  }

  if (
    !decoded ||
    typeof decoded !== 'object' ||
    !isNonEmptyString(decoded.sub) ||
    !isNonEmptyString(decoded.email) ||
    !isNonEmptyString(decoded.role)
  ) {
    throw AppError.unauthorized('Invalid authentication token');
  }

  return {
    sub: decoded.sub,
    email: decoded.email,
    role: decoded.role,
    iat: decoded.iat,
    exp: decoded.exp,
  };
}
