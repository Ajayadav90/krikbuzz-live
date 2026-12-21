import { AppError } from '../utils/errors.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { signAccessToken } from '../utils/jwt.js';

const DEFAULT_USER_ROLE = 'user';
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';
const GENERIC_DATABASE_ERROR_MESSAGE = 'Unable to process request';

const INSERT_USER_SQL = `
  INSERT INTO users (name, email, password_hash, role)
  VALUES ($1, $2, $3, $4)
  RETURNING id, name, email, role
`;

const FIND_USER_BY_EMAIL_SQL = `
  SELECT id, name, email, role, password_hash
  FROM users
  WHERE LOWER(email) = $1
  LIMIT 1
`;

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function toSafeUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
  };
}

function createDatabaseError() {
  return new AppError(500, 'INTERNAL_ERROR', GENERIC_DATABASE_ERROR_MESSAGE);
}

/**
 * Creates the authentication service with injected database and crypto dependencies.
 * Never logs or exposes passwords, password hashes, JWTs, secrets, or internal DB errors.
 */
export function createAuthService({
  db,
  jwtConfig,
  hashPasswordFn = hashPassword,
  verifyPasswordFn = verifyPassword,
  signAccessTokenFn = signAccessToken,
} = {}) {
  if (!db || typeof db.query !== 'function') {
    throw new TypeError('Database client with a query method is required');
  }

  /**
   * Registers a new user from validated { name, email, password } input.
   * Always assigns the server-enforced 'user' role and returns a safe user object.
   */
  async function signup({ name, email, password }) {
    const normalizedName = typeof name === 'string' ? name.trim() : '';
    const normalizedEmail = normalizeEmail(email);
    const passwordHash = await hashPasswordFn(password);

    let result;
    try {
      result = await db.query(INSERT_USER_SQL, [
        normalizedName,
        normalizedEmail,
        passwordHash,
        DEFAULT_USER_ROLE,
      ]);
    } catch (err) {
      if (err?.code === '23505') {
        throw AppError.conflict('An account with this email already exists');
      }
      throw createDatabaseError();
    }

    const row = result?.rows?.[0];
    if (!row) {
      throw createDatabaseError();
    }

    return toSafeUser(row);
  }

  /**
   * Authenticates an existing user using normalized email and password.
   * Returns a safe user object and signed access token, or a generic 401 error.
   */
  async function login({ email, password }) {
    const normalizedEmail = normalizeEmail(email);

    let result;
    try {
      result = await db.query(FIND_USER_BY_EMAIL_SQL, [normalizedEmail]);
    } catch {
      throw createDatabaseError();
    }

    const row = result?.rows?.[0];
    if (!row) {
      throw AppError.unauthorized(INVALID_CREDENTIALS_MESSAGE);
    }

    const isValidPassword = await verifyPasswordFn(password, row.password_hash);
    if (!isValidPassword) {
      throw AppError.unauthorized(INVALID_CREDENTIALS_MESSAGE);
    }

    const user = toSafeUser(row);
    const token = signAccessTokenFn(user, jwtConfig);

    return { user, token };
  }

  return { signup, login };
}
