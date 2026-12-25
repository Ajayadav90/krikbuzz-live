import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import {
  ALLOWED_ROLES,
  createRequireAuth,
  requireRole,
} from '../../src/middleware/auth.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import { AppError } from '../../src/utils/errors.js';

function createTestJwtConfig() {
  return {
    jwtSecret: crypto.randomBytes(32).toString('hex'),
    jwtExpiresIn: '1h',
  };
}

const sampleUser = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  email: 'player@example.com',
  role: 'user',
};

function runMiddleware(middleware, req) {
  return new Promise((resolve) => {
    middleware(req, {}, (err) => {
      resolve({ err, req });
    });
  });
}

describe('createRequireAuth middleware', () => {
  it('rejects missing Authorization header with 401 UNAUTHORIZED', async () => {
    const requireAuth = createRequireAuth({ jwtConfig: createTestJwtConfig() });
    const { err, req } = await runMiddleware(requireAuth, { headers: {} });

    assert.ok(err instanceof AppError);
    assert.equal(err.statusCode, 401);
    assert.equal(err.code, 'UNAUTHORIZED');
    assert.equal(req.user, undefined);
  });

  it('rejects non-Bearer authorization schemes and malformed headers with 401', async () => {
    const requireAuth = createRequireAuth({ jwtConfig: createTestJwtConfig() });
    const badHeaders = [
      '',
      '   ',
      'Basic dXNlcjpwYXNz',
      'Token abc.def.ghi',
      'Bearer',
      'Bearer   ',
      'Bearer token-one token-two',
    ];

    for (const authorization of badHeaders) {
      const { err, req } = await runMiddleware(requireAuth, {
        headers: { authorization },
      });
      assert.ok(err instanceof AppError);
      assert.equal(err.statusCode, 401);
      assert.equal(err.code, 'UNAUTHORIZED');
      assert.equal(req.user, undefined);
    }
  });

  it('rejects invalid and tampered JWTs with 401 UNAUTHORIZED', async () => {
    const jwtConfig = createTestJwtConfig();
    const otherConfig = createTestJwtConfig();
    const requireAuth = createRequireAuth({ jwtConfig });
    const wrongSecretToken = signAccessToken(sampleUser, otherConfig);

    for (const badToken of ['not-a-jwt', wrongSecretToken]) {
      const { err, req } = await runMiddleware(requireAuth, {
        headers: { authorization: `Bearer ${badToken}` },
      });
      assert.ok(err instanceof AppError);
      assert.equal(err.statusCode, 401);
      assert.equal(err.code, 'UNAUTHORIZED');
      assert.equal(req.user, undefined);
    }
  });

  it('rejects expired JWTs with safe 401 UNAUTHORIZED', async () => {
    const jwtConfig = createTestJwtConfig();
    const requireAuth = createRequireAuth({ jwtConfig });
    const expiredToken = jwt.sign(
      { sub: sampleUser.id, email: sampleUser.email, role: sampleUser.role },
      jwtConfig.jwtSecret,
      { algorithm: 'HS256', expiresIn: -5 }
    );

    const { err, req } = await runMiddleware(requireAuth, {
      headers: { authorization: `Bearer ${expiredToken}` },
    });

    assert.ok(err instanceof AppError);
    assert.equal(err.statusCode, 401);
    assert.equal(err.code, 'UNAUTHORIZED');
    assert.match(err.message, /expired/i);
    assert.equal(req.user, undefined);
  });

  it('rejects valid JWT carrying an unsupported role with 401', async () => {
    const jwtConfig = createTestJwtConfig();
    const requireAuth = createRequireAuth({ jwtConfig });
    const unknownRoleToken = signAccessToken(
      { ...sampleUser, role: 'superadmin' },
      jwtConfig
    );

    const { err, req } = await runMiddleware(requireAuth, {
      headers: { authorization: `Bearer ${unknownRoleToken}` },
    });

    assert.ok(err instanceof AppError);
    assert.equal(err.statusCode, 401);
    assert.equal(err.code, 'UNAUTHORIZED');
    assert.equal(req.user, undefined);
  });

  it('forwards config errors when JWT_SECRET is missing instead of masking as 401', async () => {
    const jwtConfig = createTestJwtConfig();
    const token = signAccessToken(sampleUser, jwtConfig);
    const requireAuth = createRequireAuth({
      jwtConfig: { jwtSecret: '', jwtExpiresIn: '1h' },
    });

    const { err } = await runMiddleware(requireAuth, {
      headers: { authorization: `Bearer ${token}` },
    });

    assert.ok(err instanceof Error);
    assert.equal(err instanceof AppError, false);
    assert.match(err.message, /JWT_SECRET/);
  });

  it('verifies valid JWT and attaches only safe { id, email, role } to req.user', async () => {
    const jwtConfig = createTestJwtConfig();
    const requireAuth = createRequireAuth({ jwtConfig });
    const token = signAccessToken(
      { id: sampleUser.id, email: sampleUser.email, role: 'scorer' },
      jwtConfig
    );

    const { err, req } = await runMiddleware(requireAuth, {
      headers: { authorization: `Bearer ${token}` },
    });

    assert.equal(err, undefined);
    assert.deepEqual(req.user, {
      id: sampleUser.id,
      email: sampleUser.email,
      role: 'scorer',
    });
    assert.deepEqual(Object.keys(req.user).sort(), ['email', 'id', 'role']);
  });
});

describe('requireRole middleware', () => {
  it('supports fan, legacy user, admin, and scorer roles and rejects invalid configuration', () => {
    assert.deepEqual(ALLOWED_ROLES, ['fan', 'user', 'admin', 'scorer']);
    assert.throws(() => requireRole(), /at least one allowed role/);
    assert.throws(() => requireRole('superadmin'), /Unsupported role/);
  });

  it('allows authenticated users whose role matches any permitted role', async () => {
    const guard = requireRole('admin', 'scorer');

    for (const role of ['admin', 'scorer']) {
      const { err } = await runMiddleware(guard, {
        user: { id: sampleUser.id, email: sampleUser.email, role },
      });
      assert.equal(err, undefined);
    }

    const userGuard = requireRole('user');
    const { err } = await runMiddleware(userGuard, {
      user: { id: sampleUser.id, email: sampleUser.email, role: 'user' },
    });
    assert.equal(err, undefined);
  });

  it('rejects authenticated users with insufficient role with 403 FORBIDDEN', async () => {
    const guard = requireRole('admin', 'scorer');
    const { err } = await runMiddleware(guard, {
      user: { id: sampleUser.id, email: sampleUser.email, role: 'user' },
    });

    assert.ok(err instanceof AppError);
    assert.equal(err.statusCode, 403);
    assert.equal(err.code, 'FORBIDDEN');
  });

  it('rejects unauthenticated requests with 401 UNAUTHORIZED', async () => {
    const guard = requireRole('user');
    const { err } = await runMiddleware(guard, {});

    assert.ok(err instanceof AppError);
    assert.equal(err.statusCode, 401);
    assert.equal(err.code, 'UNAUTHORIZED');
  });

  it('ignores role values supplied in request body or query parameters', async () => {
    const jwtConfig = createTestJwtConfig();
    const requireAuth = createRequireAuth({ jwtConfig });
    const guard = requireRole('admin');
    const userToken = signAccessToken(sampleUser, jwtConfig);

    const req = {
      headers: { authorization: `Bearer ${userToken}` },
      body: { role: 'admin' },
      query: { role: 'admin' },
      params: { role: 'admin' },
    };

    const authResult = await runMiddleware(requireAuth, req);
    assert.equal(authResult.err, undefined);
    assert.equal(req.user.role, 'user');

    const roleResult = await runMiddleware(guard, req);
    assert.ok(roleResult.err instanceof AppError);
    assert.equal(roleResult.err.statusCode, 403);
    assert.equal(roleResult.err.code, 'FORBIDDEN');
  });
});
