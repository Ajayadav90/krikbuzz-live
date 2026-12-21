import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createAuthService } from '../../src/services/authService.js';
import { AppError } from '../../src/utils/errors.js';
import { verifyAccessToken } from '../../src/utils/jwt.js';
import { hashPassword, verifyPassword } from '../../src/utils/password.js';

function createTestJwtConfig() {
  return {
    jwtSecret: crypto.randomBytes(32).toString('hex'),
    jwtExpiresIn: '1h',
  };
}

describe('authService', () => {
  it('requires a database client with a query method', () => {
    assert.throws(() => createAuthService({}), /query method/);
    assert.throws(() => createAuthService({ db: {} }), /query method/);
  });

  describe('signup', () => {
    it('hashes password, normalizes email, forces role "user", and returns only safe fields', async () => {
      const captured = [];
      const db = {
        async query(sql, params) {
          captured.push({ sql, params });
          return {
            rows: [
              {
                id: '550e8400-e29b-41d4-a716-446655440000',
                name: params[0],
                email: params[1],
                role: params[3],
                password_hash: params[2], // simulate extra column returned unexpectedly
              },
            ],
          };
        },
      };

      const service = createAuthService({ db, jwtConfig: createTestJwtConfig() });
      const plain = 'StrongTestPass!123';
      const user = await service.signup({
        name: '  Virat Kohli  ',
        email: '  Virat@Example.COM  ',
        password: plain,
        role: 'admin', // must always be ignored server-side
      });

      assert.equal(captured.length, 1);
      assert.match(captured[0].sql, /INSERT INTO users/i);
      assert.match(captured[0].sql, /\$1,\s*\$2,\s*\$3,\s*\$4/);

      const [storedName, storedEmail, storedHash, storedRole] = captured[0].params;
      assert.equal(storedName, 'Virat Kohli');
      assert.equal(storedEmail, 'virat@example.com');
      assert.equal(storedRole, 'user');
      assert.notEqual(storedHash, plain);
      assert.match(storedHash, /^\$2[ab]\$12\$/);
      assert.equal(await verifyPassword(plain, storedHash), true);

      assert.deepEqual(user, {
        id: '550e8400-e29b-41d4-a716-446655440000',
        name: 'Virat Kohli',
        email: 'virat@example.com',
        role: 'user',
      });
      assert.equal('password_hash' in user, false);
    });

    it('maps PostgreSQL unique violation (23505) to AppError 409 Conflict', async () => {
      const db = {
        async query() {
          const err = new Error('duplicate key value violates unique constraint "uq_users_email"');
          err.code = '23505';
          throw err;
        },
      };

      const service = createAuthService({
        db,
        hashPasswordFn: async () => '$2b$12$stubbedhash',
      });

      await assert.rejects(
        () =>
          service.signup({
            name: 'Player',
            email: 'existing@example.com',
            password: 'ValidPassword1!',
          }),
        (err) => err instanceof AppError && err.statusCode === 409 && err.code === 'CONFLICT'
      );
    });

    it('masks internal database errors safely on signup', async () => {
      const db = {
        async query() {
          throw new Error('connection string internal detail failed');
        },
      };

      const service = createAuthService({
        db,
        hashPasswordFn: async () => '$2b$12$stubbedhash',
      });

      await assert.rejects(
        () =>
          service.signup({
            name: 'Player',
            email: 'player@example.com',
            password: 'ValidPassword1!',
          }),
        (err) =>
          err instanceof AppError &&
          err.statusCode === 500 &&
          err.code === 'INTERNAL_ERROR' &&
          !err.message.includes('connection string')
      );
    });
  });

  describe('login', () => {
    it('authenticates normalized email, returns safe user, and signs JWT with existing utility', async () => {
      const jwtConfig = createTestJwtConfig();
      const plain = 'CorrectHorseBattery!1';
      const passwordHash = await hashPassword(plain);
      const captured = [];

      const db = {
        async query(sql, params) {
          captured.push({ sql, params });
          return {
            rows: [
              {
                id: '550e8400-e29b-41d4-a716-446655440001',
                name: 'Smriti Mandhana',
                email: 'smriti@example.com',
                role: 'scorer',
                password_hash: passwordHash,
              },
            ],
          };
        },
      };

      const service = createAuthService({ db, jwtConfig });
      const result = await service.login({
        email: '  SMRITI@Example.com  ',
        password: plain,
      });

      assert.equal(captured.length, 1);
      assert.match(captured[0].sql, /WHERE LOWER\(email\) = \$1/i);
      assert.deepEqual(captured[0].params, ['smriti@example.com']);

      assert.deepEqual(result.user, {
        id: '550e8400-e29b-41d4-a716-446655440001',
        name: 'Smriti Mandhana',
        email: 'smriti@example.com',
        role: 'scorer',
      });
      assert.equal('password_hash' in result.user, false);

      const claims = verifyAccessToken(result.token, jwtConfig);
      assert.equal(claims.sub, result.user.id);
      assert.equal(claims.email, result.user.email);
      assert.equal(claims.role, result.user.role);
    });

    it('returns identical generic 401 errors for unknown email and incorrect password', async () => {
      const jwtConfig = createTestJwtConfig();
      const passwordHash = await hashPassword('CorrectPassword!1');

      const unknownEmailService = createAuthService({
        db: {
          async query() {
            return { rows: [] };
          },
        },
        jwtConfig,
      });

      const wrongPasswordService = createAuthService({
        db: {
          async query() {
            return {
              rows: [
                {
                  id: '550e8400-e29b-41d4-a716-446655440002',
                  name: 'Player',
                  email: 'player@example.com',
                  role: 'user',
                  password_hash: passwordHash,
                },
              ],
            };
          },
        },
        jwtConfig,
      });

      let unknownErr;
      let wrongPwErr;

      try {
        await unknownEmailService.login({
          email: 'nobody@example.com',
          password: 'AnyPassword!1',
        });
      } catch (err) {
        unknownErr = err;
      }

      try {
        await wrongPasswordService.login({
          email: 'player@example.com',
          password: 'WrongPassword!1',
        });
      } catch (err) {
        wrongPwErr = err;
      }

      assert.ok(unknownErr instanceof AppError);
      assert.ok(wrongPwErr instanceof AppError);
      assert.equal(unknownErr.statusCode, 401);
      assert.equal(wrongPwErr.statusCode, 401);
      assert.equal(unknownErr.code, wrongPwErr.code);
      assert.equal(unknownErr.message, wrongPwErr.message);
      assert.equal(unknownErr.message, 'Invalid email or password');
    });

    it('masks internal database errors safely on login', async () => {
      const db = {
        async query() {
          throw new Error('pg socket died with internal host info');
        },
      };

      const service = createAuthService({ db, jwtConfig: createTestJwtConfig() });

      await assert.rejects(
        () =>
          service.login({
            email: 'player@example.com',
            password: 'ValidPassword1!',
          }),
        (err) =>
          err instanceof AppError &&
          err.statusCode === 500 &&
          err.code === 'INTERNAL_ERROR' &&
          !err.message.includes('pg socket')
      );
    });
  });
});
