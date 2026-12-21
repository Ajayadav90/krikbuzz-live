import { signupSchema, loginSchema } from '../validators/authSchemas.js';
import { signAccessToken } from '../utils/jwt.js';

function toSafeUserResponse(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };
}

/**
 * Creates HTTP handlers for POST /api/auth/signup and POST /api/auth/login.
 * Reuses existing Zod schemas, authService, and signAccessToken (no duplicated logic).
 */
export function createAuthController({
  authService,
  jwtConfig,
  signAccessTokenFn = signAccessToken,
} = {}) {
  if (
    !authService ||
    typeof authService.signup !== 'function' ||
    typeof authService.login !== 'function'
  ) {
    throw new TypeError('authService with signup and login methods is required');
  }

  async function signup(req, res) {
    const input = signupSchema.parse(req.body ?? {});
    const user = await authService.signup(input);
    const token = signAccessTokenFn(user, jwtConfig);

    return res.status(201).json({
      token,
      user: toSafeUserResponse(user),
    });
  }

  async function login(req, res) {
    const input = loginSchema.parse(req.body ?? {});
    const { token, user } = await authService.login(input);

    return res.status(200).json({
      token,
      user: toSafeUserResponse(user),
    });
  }

  return { signup, login };
}
