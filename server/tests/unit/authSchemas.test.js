import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_EMAIL_LENGTH,
  MAX_NAME_LENGTH,
  MAX_PASSWORD_BYTES,
  loginSchema,
  signupSchema,
} from '../../src/validators/authSchemas.js';

describe('signupSchema', () => {
  it('accepts valid signup input and normalizes name and email without trimming password', () => {
    const result = signupSchema.safeParse({
      name: '  Virat Kohli  ',
      email: '  Player.One@Example.COM  ',
      password: '  pass with spaces  ',
    });

    assert.equal(result.success, true);
    assert.deepEqual(result.data, {
      name: 'Virat Kohli',
      email: 'player.one@example.com',
      password: '  pass with spaces  ',
    });
  });

  it('rejects missing required fields', () => {
    const result = signupSchema.safeParse({});
    assert.equal(result.success, false);
    const paths = result.error.issues.map((issue) => issue.path.join('.'));
    assert.ok(paths.includes('name'));
    assert.ok(paths.includes('email'));
    assert.ok(paths.includes('password'));
  });

  it('rejects whitespace-only name, email, and empty password', () => {
    const result = signupSchema.safeParse({
      name: '   ',
      email: '   ',
      password: '',
    });

    assert.equal(result.success, false);
    const paths = result.error.issues.map((issue) => issue.path.join('.'));
    assert.ok(paths.includes('name'));
    assert.ok(paths.includes('email'));
    assert.ok(paths.includes('password'));
  });

  it('rejects invalid email formats and overly long email or name values', () => {
    const badEmail = signupSchema.safeParse({
      name: 'Player',
      email: '  not-an-email  ',
      password: 'Maple-river-dusk-orbit',
    });
    assert.equal(badEmail.success, false);
    assert.equal(badEmail.error.issues[0].path[0], 'email');

    const longName = signupSchema.safeParse({
      name: 'A'.repeat(MAX_NAME_LENGTH + 1),
      email: 'player@example.com',
      password: 'Maple-river-dusk-orbit',
    });
    assert.equal(longName.success, false);
    assert.equal(longName.error.issues[0].path[0], 'name');

    const longEmail = signupSchema.safeParse({
      name: 'Player',
      email: `${'a'.repeat(MAX_EMAIL_LENGTH)}@example.com`,
      password: 'Maple-river-dusk-orbit',
    });
    assert.equal(longEmail.success, false);
    assert.equal(longEmail.error.issues[0].path[0], 'email');
  });

  it('accepts a 72-byte ASCII password and rejects a 73-byte ASCII password without leaking it', () => {
    const exact = signupSchema.safeParse({
      name: 'Player',
      email: 'player@example.com',
      password: 'Maple-river-dusk-orbit copper-pine-lantern velvet-cloud-sparrow'.padEnd(MAX_PASSWORD_BYTES, '!'),
    });
    assert.equal(exact.success, true);

    const tooLongSecret = 'X'.repeat(MAX_PASSWORD_BYTES + 1);
    const tooLong = signupSchema.safeParse({
      name: 'Player',
      email: 'player@example.com',
      password: tooLongSecret,
    });
    assert.equal(tooLong.success, false);
    assert.equal(tooLong.error.issues[0].path[0], 'password');
    assert.match(tooLong.error.issues[0].message, /72 bytes/);
    assert.equal(tooLong.error.issues[0].message.includes(tooLongSecret), false);
    assert.equal(JSON.stringify(tooLong.error.issues).includes(tooLongSecret), false);
  });

  it('validates multibyte UTF-8 passwords by byte length rather than character count', () => {
    // 'é' is 2 bytes in UTF-8: 36 chars = 72 bytes (valid), 37 chars = 74 bytes (invalid).
    const validAccent = signupSchema.safeParse({
      name: 'Player',
      email: 'player@example.com',
      password: 'éàèùôöäëïîüçñåæøßœ' + 'ÄÖÜéÀÊÎÏÛÇÑÅÆØŒÈÙÔ',
    });
    assert.equal(validAccent.success, true);

    const invalidAccent = signupSchema.safeParse({
      name: 'Player',
      email: 'player@example.com',
      password: 'é'.repeat(37),
    });
    assert.equal(invalidAccent.success, false);
    assert.equal(invalidAccent.error.issues[0].path[0], 'password');

    // '🔐' is 4 bytes in UTF-8 (length 2 in UTF-16): 18 = 72 bytes (valid), 19 = 76 bytes (invalid).
    const validEmoji = signupSchema.safeParse({
      name: 'Player',
      email: 'player@example.com',
      password: '🔐🦉🌲🌙🐝🍀🍉🌻🦋🐙🐳🦊🐬🐨🍓🍒🍍🥝',
    });
    assert.equal(validEmoji.success, true);

    const invalidEmoji = signupSchema.safeParse({
      name: 'Player',
      email: 'player@example.com',
      password: '🔐'.repeat(19),
    });
    assert.equal(invalidEmoji.success, false);
    assert.equal(invalidEmoji.error.issues[0].path[0], 'password');
  });

  it('rejects unexpected fields such as role on signup', () => {
    const result = signupSchema.safeParse({
      name: 'Player',
      email: 'player@example.com',
      password: 'Maple-river-dusk-orbit',
      role: 'admin',
    });

    assert.equal(result.success, false);
    assert.equal(result.error.issues[0].code, 'unrecognized_keys');
    assert.ok(result.error.issues[0].keys.includes('role'));
  });

  it('never leaks submitted passwords in error messages for non-string or oversized values', () => {
    const secret = 'SuperSecretPasswordValue!' + 'Z'.repeat(60);
    const result = signupSchema.safeParse({
      name: 'Player',
      email: 'bad-email',
      password: secret,
    });

    assert.equal(result.success, false);
    assert.equal(JSON.stringify(result.error.issues).includes(secret), false);
  });
});

describe('loginSchema', () => {
  it('accepts valid login input and normalizes email', () => {
    const result = loginSchema.safeParse({
      email: '  USER@Example.com ',
      password: 'myPassword123',
    });

    assert.equal(result.success, true);
    assert.deepEqual(result.data, {
      email: 'user@example.com',
      password: 'myPassword123',
    });
  });

  it('rejects missing fields, invalid email, and oversized multibyte password', () => {
    const missing = loginSchema.safeParse({});
    assert.equal(missing.success, false);

    const badEmail = loginSchema.safeParse({
      email: 'invalid@',
      password: 'myPassword123',
    });
    assert.equal(badEmail.success, false);
    assert.equal(badEmail.error.issues[0].path[0], 'email');

    const tooLongUtf8 = loginSchema.safeParse({
      email: 'user@example.com',
      password: '₹'.repeat(25), // 3 bytes each in UTF-8 => 75 bytes > 72 bytes
    });
    assert.equal(tooLongUtf8.success, false);
    assert.equal(tooLongUtf8.error.issues[0].path[0], 'password');
  });

  it('rejects unexpected fields such as name or role on login', () => {
    const withRole = loginSchema.safeParse({
      email: 'user@example.com',
      password: 'myPassword123',
      role: 'scorer',
    });
    assert.equal(withRole.success, false);
    assert.equal(withRole.error.issues[0].code, 'unrecognized_keys');

    const withName = loginSchema.safeParse({
      email: 'user@example.com',
      password: 'myPassword123',
      name: 'Extra',
    });
    assert.equal(withName.success, false);
    assert.equal(withName.error.issues[0].code, 'unrecognized_keys');
  });
});
