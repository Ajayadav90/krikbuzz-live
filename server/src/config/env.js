import { z } from 'zod';
import { parseTrustedProxyIps } from '../utils/proxyTrust.js';

const NON_NEGATIVE_INT_PATTERN = /^\d+$/;

const trustProxySchema = z
  .string()
  .trim()
  .optional()
  .transform((raw, ctx) => {
    if (raw === undefined || raw === '' || raw === 'false') {
      return false;
    }
    if (NON_NEGATIVE_INT_PATTERN.test(raw)) {
      const hops = Number(raw);
      if (Number.isSafeInteger(hops) && hops >= 0) {
        return hops;
      }
    }
    ctx.addIssue({
      code: 'custom',
      message: "must be 'false' or a non-negative integer hop count",
    });
    return z.NEVER;
  });

const trustedProxyIpsSchema = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    try {
      return parseTrustedProxyIps(raw);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err.message,
      });
      return z.NEVER;
    }
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  DATABASE_URL: z.string().trim().optional(),
  CORS_ORIGIN: z.string().trim().default('http://localhost:5173'),
  TRUST_PROXY: trustProxySchema,
  TRUSTED_PROXY_IPS: trustedProxyIpsSchema,
  WS_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(50_000).default(500),
  WS_MAX_CONNECTIONS_PER_IP: z.coerce.number().int().min(1).max(10_000).default(10),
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
    trustProxy: data.TRUST_PROXY,
    trustedProxyIps: data.TRUSTED_PROXY_IPS,
    wsMaxConnections: data.WS_MAX_CONNECTIONS,
    wsMaxConnectionsPerIp: data.WS_MAX_CONNECTIONS_PER_IP,
    jwtSecret: data.JWT_SECRET || '',
    jwtExpiresIn: data.JWT_EXPIRES_IN,
    aiProvider: data.AI_PROVIDER,
    geminiApiKey: data.GEMINI_API_KEY || '',
    geminiModel: data.GEMINI_MODEL,
  });
}
