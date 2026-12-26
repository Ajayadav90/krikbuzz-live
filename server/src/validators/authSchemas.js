import { z } from 'zod';
import { passwordStrength, MAX_PASSWORD_BYTES } from './passwordStrength.js';

export const MAX_NAME_LENGTH = 100;
export const MAX_EMAIL_LENGTH = 254;
export { MAX_PASSWORD_BYTES };

const nameSchema = z
  .string({ error: 'Name is required' })
  .trim()
  .min(1, { error: 'Name is required' })
  .max(MAX_NAME_LENGTH, { error: `Name must be at most ${MAX_NAME_LENGTH} characters` });

// Trim and lowercase before validating email format so padded/mixed-case input is normalized cleanly.
const emailSchema = z
  .string({ error: 'Email is required' })
  .trim()
  .toLowerCase()
  .min(1, { error: 'Email is required' })
  .max(MAX_EMAIL_LENGTH, { error: `Email must be at most ${MAX_EMAIL_LENGTH} characters` })
  .pipe(z.email({ error: 'Invalid email address' }));

// Passwords are never trimmed; enforce bcrypt's 72-byte UTF-8 input limit by byte length.
const passwordSchema = z
  .string({ error: 'Password is required' })
  .min(1, { error: 'Password is required' })
  .refine(
    (value) => typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES,
    { error: `Password must not exceed ${MAX_PASSWORD_BYTES} bytes` }
  );

/**
 * Accepts exactly { name, email, password }. Rejects unexpected fields (such as role).
 */
export const signupSchema = z.strictObject({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
}).superRefine((input, ctx) => {
  const check = passwordStrength(input.password, input);
  if (!check.accepted && input.password && Buffer.byteLength(input.password, 'utf8') <= MAX_PASSWORD_BYTES) {
    ctx.addIssue({ code: 'custom', path: ['password'], message: check.message });
  }
});

/**
 * Accepts exactly { email, password }. Rejects unexpected fields.
 */
export const loginSchema = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
});
