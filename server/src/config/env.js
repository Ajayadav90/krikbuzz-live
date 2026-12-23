import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  DATABASE_URL: z.string().trim().optional(),
  CORS_ORIGIN: z.string().trim().default('http://localhost:5173'),
  JWT_SECRET: z.string().trim().optional(),
  JWT_EXPIRES_IN: z.string().trim().default('7d'),
  AI_PROVIDER: z.enum(['gemini', 'mock']).default('gemini'),
  GEMINI_API_KEY: z.string().trim().optional(),
  GEMINI_MODEL: z.string().trim().default('gemini-3.5-flash-lite'),
});

/**
 * Validates and normalizes environment variables.
 * Kept pure (accepts `source`) so startup fails fast in production
 * while unit tests can validate edge cases without mutating process.env.
 */
export function parseEnv(source = process.env) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  const data = result.data;
  const corsOrigins = data.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (data.NODE_ENV === 'production') {
    const missing = [];
    if (!data.DATABASE_URL) missing.push('DATABASE_URL');
    if (!data.JWT_SECRET || data.JWT_SECRET.length < 32) {
      missing.push('JWT_SECRET (minimum 32 characters)');
    }
    if (corsOrigins.length === 0 || corsOrigins.includes('*')) {
      missing.push('CORS_ORIGIN (explicit origin allowlist required)');
    }
    if (missing.length > 0) {
      throw new Error(
        `Missing required production environment variables: ${missing.join(', ')}`
      );
    }
  }

  return Object.freeze({
    nodeEnv: data.NODE_ENV,
    port: data.PORT,
    databaseUrl: data.DATABASE_URL || '',
    corsOrigins,
    jwtSecret: data.JWT_SECRET || '',
    jwtExpiresIn: data.JWT_EXPIRES_IN,
    aiProvider: data.AI_PROVIDER,
    geminiApiKey: data.GEMINI_API_KEY || '',
    geminiModel: data.GEMINI_MODEL,
  });
}
