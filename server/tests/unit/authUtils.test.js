import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import {
  BCRYPT_SALT_ROUNDS,
  hashPassword,
  verifyPassword,
} from '../../src/utils/password.js';
import { signAccessToken, verifyAccessToken } from '../../src/utils/jwt.js';
import { AppError } from '../../src/utils/errors.js';

function createTestJwtConfig(overrides = {}) {
  return {
    jwtSecret: crypto.randomBytes(32).toString('hex'),
    jwtExpiresIn: '1h',
    ...overrides,
  };
}

const sampleUser = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  email: 'player@example.com',
  role: 'user',
};

describe('password utility', () => {
  it('uses 12 salt rounds and produces a hash different from plaintext', async () => {
    assert.equal(BCRYPT_SALT_ROUNDS, 12);
    const plain = 'StrongTestPass!123';
    const hash = await hashPassword(plain);

    assert.notEqual(hash, plain);
    assert.match(hash, /^\$2[ab]\$12\$/);
  });

  it('verifies the correct password successfully', async () => {
    const plain = 'CorrectHorseBatteryStaple!';
    const hash = await hashPassword(plain);

    assert.equal(await verifyPassword(plain, hash), true);
  });

  it('rejects an incorrect password', async () => {
    const hash = await hashPassword('CorrectPassword!1');

    assert.equal(await verifyPassword('WrongPassword!1', hash), false);
  });

  it('rejects empty or non-string passwords on hash without leaking values', async () => {
    await assert.rejects(() => hashPassword(''), /non-empty string/);
    await assert.rejects(() => hashPassword(null), /non-empty string/);
  });

  it('returns false safely for empty, non-string, or malformed hash inputs on verify', async () => {
    assert.equal(await verifyPassword('', '$2b$12$invalid'), false);
    assert.equal(await verifyPassword('password', ''), false);
    assert.equal(await verifyPassword('password', 'not-a-bcrypt-hash'), false);
    assert.equal(await verifyPassword(null, null), false);
  });
});

describe('jwt utility', () => {
  it('signs and verifies a token preserving sub, email, and role claims', () => {
    const config = createTestJwtConfig();
    const token = signAccessToken(sampleUser, config);
    const claims = verifyAccessToken(token, config);

    assert.equal(typeof token, 'string');
    assert.equal(claims.sub, sampleUser.id);
    assert.equal(claims.email, sampleUser.email);
    assert.equal(claims.role, sampleUser.role);
    assert.equal(typeof claims.iat, 'number');
    assert.equal(typeof claims.exp, 'number');
    assert.ok(claims.exp > claims.iat);
  });

  it('rejects tokens signed with a different secret', () => {
    const configA = createTestJwtConfig();
    const configB = createTestJwtConfig();
    const token = signAccessToken(sampleUser, configA);

    assert.throws(
      () => verifyAccessToken(token, configB),
      (err) => err instanceof AppError && err.statusCode === 401 && err.code === 'UNAUTHORIZED'
    );
  });

  it('rejects malformed, empty, and tampered tokens', () => {
    const config = createTestJwtConfig();
    const valid = signAccessToken(sampleUser, config);
    const [header, payload, signature] = valid.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({ sub: sampleUser.id, email: sampleUser.email, role: 'admin' })
    ).toString('base64url');
    const tampered = `${header}.${tamperedPayload}.${signature}`;

    for (const badToken of ['', '   ', 'not-a-jwt', tampered, null]) {
      assert.throws(
        () => verifyAccessToken(badToken, config),
        (err) => err instanceof AppError && err.statusCode === 401 && err.code === 'UNAUTHORIZED'
      );
    }
  });

  it('rejects unsigned alg:none tokens', () => {
    const config = createTestJwtConfig();
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: sampleUser.id, email: sampleUser.email, role: 'admin' })
    ).toString('base64url');
    const unsignedToken = `${header}.${payload}.`;

    assert.throws(
      () => verifyAccessToken(unsignedToken, config),
      (err) => err instanceof AppError && err.statusCode === 401 && err.code === 'UNAUTHORIZED'
    );
  });

  it('rejects expired tokens with 401 UNAUTHORIZED', () => {
    const config = createTestJwtConfig();
    const expiredToken = jwt.sign(
      { sub: sampleUser.id, email: sampleUser.email, role: sampleUser.role },
      config.jwtSecret,
      { algorithm: 'HS256', expiresIn: -10 }
    );

    assert.throws(
      () => verifyAccessToken(expiredToken, config),
      (err) =>
        err instanceof AppError &&
        err.statusCode === 401 &&
        err.code === 'UNAUTHORIZED' &&
        /expired/i.test(err.message)
    );
  });

  it('rejects validly signed tokens missing required claims', () => {
    const config = createTestJwtConfig();
    const incompleteToken = jwt.sign({ sub: sampleUser.id }, config.jwtSecret, {
      algorithm: 'HS256',
      expiresIn: '1h',
    });

    assert.throws(
      () => verifyAccessToken(incompleteToken, config),
      (err) => err instanceof AppError && err.statusCode === 401 && err.code === 'UNAUTHORIZED'
    );
  });

  it('fails safely when JWT_SECRET is missing or blank', () => {
    const token = signAccessToken(sampleUser, createTestJwtConfig());

    for (const badConfig of [undefined, {}, { jwtSecret: '', jwtExpiresIn: '1h' }, { jwtSecret: '   ', jwtExpiresIn: '1h' }]) {
      assert.throws(() => signAccessToken(sampleUser, badConfig), /JWT_SECRET/);
      assert.throws(() => verifyAccessToken(token, badConfig), /JWT_SECRET/);
    }
  });

  it('fails safely when JWT_EXPIRES_IN or user claims are invalid', () => {
    const config = createTestJwtConfig();

    assert.throws(
      () => signAccessToken(sampleUser, { ...config, jwtExpiresIn: '' }),
      /JWT_EXPIRES_IN/
    );
    assert.throws(
      () => signAccessToken(sampleUser, { ...config, jwtExpiresIn: 'not-a-duration' }),
      /JWT_EXPIRES_IN/
    );
    assert.throws(
      () => signAccessToken({ id: sampleUser.id, email: sampleUser.email }, config),
      /id, email, and role/
    );
  });
});
