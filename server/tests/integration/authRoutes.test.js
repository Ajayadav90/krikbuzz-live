import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createAuthService } from '../../src/services/authService.js';
import { verifyAccessToken } from '../../src/utils/jwt.js';
import { hashPassword } from '../../src/utils/password.js';

function createTestEnv() {
  return parseEnv({
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:5173',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    JWT_EXPIRES_IN: '1h',
  });
}

function buildApp({ env = createTestEnv(), db, authService } = {}) {
  const jwtConfig = {
    jwtSecret: env.jwtSecret,
    jwtExpiresIn: env.jwtExpiresIn,
  };
  const service =
    authService ||
    createAuthService({
      db: db || { async query() { return { rows: [] }; } },
      jwtConfig,
    });

  const app = createApp({
    env,
    dbHealthCheck: async () => ({ status: 'connected' }),
    authService: service,
  });

  return { app, env, jwtConfig };
}

describe('auth API routes', () => {
  describe('POST /api/auth/signup', () => {
    it('returns 201 with exact { token, user: { id, name, email, role } } shape for an eligible eight-character password', async () => {
      const { app, jwtConfig } = buildApp({
        db: {
          async query(_sql, params) {
            return {
              rows: [
                {
                  id: '550e8400-e29b-41d4-a716-446655440000',
                  name: params[0],
                  email: params[1],
                  role: params[3],
                  password_hash: params[2], // must never leak into response
                },
              ],
            };
          },
        },
      });

      const res = await request(app)
        .post('/api/auth/signup')
        .send({
          name: '  Virat Kohli  ',
          email: '  Virat@Example.COM ',
          password: 'Q7m!3Kp2',
        });

      assert.equal(res.status, 201);
      assert.deepEqual(Object.keys(res.body).sort(), ['token', 'user']);
      assert.deepEqual(Object.keys(res.body.user).sort(), ['email', 'id', 'name', 'role']);
      assert.deepEqual(res.body.user, {
        id: '550e8400-e29b-41d4-a716-446655440000',
        name: 'Virat Kohli',
        email: 'virat@example.com',
        role: 'fan',
      });
      assert.equal('password' in res.body.user, false);
      assert.equal('password_hash' in res.body.user, false);
      assert.equal('token' in res.body.user, false);

      const claims = verifyAccessToken(res.body.token, jwtConfig);
      assert.equal(claims.sub, res.body.user.id);
      assert.equal(claims.email, res.body.user.email);
      assert.equal(claims.role, 'fan');
    });

    it('rejects short and predictable signup passwords before account creation', async () => {
      let called = false;
      const { app } = buildApp({authService:{
        signup: async () => {called=true; throw new Error('must not create account');},
        login: async () => ({})
      }});
      for (const password of ['Q7m!3Kp', '12345678', 'Password123456789!']) {
        const response = await request(app).post('/api/auth/signup').send({
          name:'New Fan',email:'unique@example.test',password
        });
        assert.equal(response.status,400);
        assert.equal(called,false);
        assert.equal(response.body.error.code,'VALIDATION_ERROR');
        assert.ok(!JSON.stringify(response.body).includes(password));
      }
    });

    it('returns 400 VALIDATION_ERROR for invalid signup payloads without leaking password', async () => {
      const oversizedPassword = 'S'.repeat(80);
      const { app } = buildApp();

      const badEmail = await request(app).post('/api/auth/signup').send({
        name: 'Player',
        email: 'not-an-email',
        password: 'Maple-river-dusk-orbit',
      });
      assert.equal(badEmail.status, 400);
      assert.equal(badEmail.body.error.code, 'VALIDATION_ERROR');

      const missing = await request(app).post('/api/auth/signup').send({});
      assert.equal(missing.status, 400);
      assert.equal(missing.body.error.code, 'VALIDATION_ERROR');

      const tooLong = await request(app).post('/api/auth/signup').send({
        name: 'Player',
        email: 'player@example.com',
        password: oversizedPassword,
      });
      assert.equal(tooLong.status, 400);
      assert.equal(tooLong.body.error.code, 'VALIDATION_ERROR');
      assert.equal(JSON.stringify(tooLong.body).includes(oversizedPassword), false);
    });

    it('rejects unexpected fields such as role with 400', async () => {
      let called = false;
      const { app } = buildApp({
        authService: {
          async signup() {
            called = true;
            return {};
          },
          async login() {
            return {};
          },
        },
      });

      const res = await request(app).post('/api/auth/signup').send({
        name: 'Player',
        email: 'player@example.com',
        password: 'Maple-river-dusk-orbit',
        role: 'admin',
      });

      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
      assert.equal(called, false);
    });

    it('returns 409 CONFLICT when signup email already exists', async () => {
      const { app } = buildApp({
        db: {
          async query() {
            const err = new Error('duplicate key value violates unique constraint "uq_users_email"');
            err.code = '23505';
            throw err;
          },
        },
      });

      const res = await request(app).post('/api/auth/signup').send({
        name: 'Player',
        email: 'existing@example.com',
        password: 'Maple-river-dusk-orbit',
      });

      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'CONFLICT');
    });

    it('masks internal database errors safely with 500 INTERNAL_ERROR', async () => {
      const { app } = buildApp({
        db: {
          async query() {
            throw new Error('sensitive db host detail');
          },
        },
      });

      const res = await request(app).post('/api/auth/signup').send({
        name: 'Player',
        email: 'player@example.com',
        password: 'Maple-river-dusk-orbit',
      });

      assert.equal(res.status, 500);
      assert.equal(res.body.error.code, 'INTERNAL_ERROR');
      assert.equal(JSON.stringify(res.body).includes('sensitive db host'), false);
    });
  });

  it('does not expose unused email-verification routes', async () => {
    const { app } = buildApp();
    assert.equal((await request(app).get('/api/auth/me')).status,404);
    assert.equal((await request(app).post('/api/auth/email-verification/request').send({})).status,404);
    assert.equal((await request(app).post('/api/auth/email-verification/confirm').send({code:'123456'})).status,404);
  });

  describe('POST /api/auth/login', () => {
    it('returns 200 with exact { token, user: { id, name, email, role } } shape for legacy passwords', async () => {
      const plain = 'oldpass';
      const passwordHash = await hashPassword(plain);

      const { app, jwtConfig } = buildApp({
        db: {
          async query() {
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
        },
      });

      const res = await request(app).post('/api/auth/login').send({
        email: '  SMRITI@Example.com ',
        password: plain,
      });

      assert.equal(res.status, 200);
      assert.deepEqual(Object.keys(res.body).sort(), ['token', 'user']);
      assert.deepEqual(Object.keys(res.body.user).sort(), ['email', 'id', 'name', 'role']);
      assert.deepEqual(res.body.user, {
        id: '550e8400-e29b-41d4-a716-446655440001',
        name: 'Smriti Mandhana',
        email: 'smriti@example.com',
        role: 'scorer',
      });
      assert.equal('password' in res.body.user, false);
      assert.equal('password_hash' in res.body.user, false);
      assert.equal('token' in res.body.user, false);

      const claims = verifyAccessToken(res.body.token, jwtConfig);
      assert.equal(claims.sub, res.body.user.id);
      assert.equal(claims.email, res.body.user.email);
      assert.equal(claims.role, res.body.user.role);
    });

    it('returns 400 VALIDATION_ERROR for invalid login payloads and unexpected fields', async () => {
      const { app } = buildApp();

      const missing = await request(app).post('/api/auth/login').send({});
      assert.equal(missing.status, 400);
      assert.equal(missing.body.error.code, 'VALIDATION_ERROR');

      const withRole = await request(app).post('/api/auth/login').send({
        email: 'user@example.com',
        password: 'Maple-river-dusk-orbit',
        role: 'admin',
      });
      assert.equal(withRole.status, 400);
      assert.equal(withRole.body.error.code, 'VALIDATION_ERROR');
    });

    it('returns identical generic 401 UNAUTHORIZED for unknown email and wrong password', async () => {
      const passwordHash = await hashPassword('CorrectPassword!1');

      const unknownApp = buildApp({
        db: { async query() { return { rows: [] }; } },
      }).app;

      const wrongPwApp = buildApp({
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
      }).app;

      const resUnknown = await request(unknownApp).post('/api/auth/login').send({
        email: 'nobody@example.com',
        password: 'AnyPassword!1',
      });
      const resWrong = await request(wrongPwApp).post('/api/auth/login').send({
        email: 'player@example.com',
        password: 'WrongPassword!1',
      });

      assert.equal(resUnknown.status, 401);
      assert.equal(resWrong.status, 401);
      assert.deepEqual(resUnknown.body, resWrong.body);
      assert.equal(resUnknown.body.error.code, 'UNAUTHORIZED');
    });
  });

  describe('existing health contract preserved', () => {
    it('GET /api/health still returns 200 with exact body { status: "ok" }', async () => {
      const { app } = buildApp();
      const res = await request(app).get('/api/health');

      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { status: 'ok' });
      assert.deepEqual(Object.keys(res.body), ['status']);
    });
  });
});
