import { z } from 'zod';
import { parseTrustedProxyIps } from '../utils/proxyTrust.js';

const NON_NEGATIVE_INT_PATTERN = /^\d+$/;
const JWT_EXPIRES_IN_PATTERN = /^(?:[1-9]\d*|[1-9]\d*(?:ms|s|m|h|d|w|y))$/i;
const GEMINI_MODEL_PATTERN = /^[A-Za-z0-9._-]+$/;
const PLACEHOLDER_JWT_SECRET = 'replace_with_a_long_random_secret';
const PLACEHOLDER_GEMINI_KEY = 'replace_with_your_gemini_api_key';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const HOST_DISALLOWED_CHARS_PATTERN = /[\u0000-\u001f\u007f\s/?#]/;

const hostSchema = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    if (raw === undefined) {
      return undefined;
    }
    if (CONTROL_CHAR_PATTERN.test(raw)) {
      ctx.addIssue({
        code: 'custom',
        message: 'must be a valid bind hostname or IP address without a URL scheme',
      });
      return z.NEVER;
    }
    const trimmed = raw.trim();
    if (trimmed === '') {
      return undefined;
    }
    if (HOST_DISALLOWED_CHARS_PATTERN.test(trimmed) || trimmed.includes('://')) {
      ctx.addIssue({
        code: 'custom',
        message: 'must be a valid bind hostname or IP address without a URL scheme',
      });
      return z.NEVER;
    }
    return trimmed;
  });

const databaseUrlSchema = z
  .string()
  .trim()
  .optional()
  .transform((raw, ctx) => {
    if (raw === undefined || raw === '') {
      return undefined;
    }
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: 'must be a valid postgresql:// or postgres:// URL',
      });
      return z.NEVER;
    }
    if (
      (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') ||
      !parsed.hostname
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'must be a valid postgresql:// or postgres:// URL',
      });
      return z.NEVER;
    }
    return raw;
  });

const booleanFlagSchema = z
  .string()
  .trim()
  .optional()
  .transform((raw, ctx) => {
    if (raw === undefined || raw === '' || raw === 'false') {
      return false;
    }
    if (raw === 'true') {
      return true;
    }
    ctx.addIssue({
      code: 'custom',
      message: "must be 'true' or 'false'",
    });
    return z.NEVER;
  });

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
  HOST: hostSchema,
  DATABASE_URL: databaseUrlSchema,
  CORS_ORIGIN: z.string().trim().default('http://localhost:5173'),
  TRUST_PROXY: trustProxySchema,
  TRUSTED_PROXY_IPS: trustedProxyIpsSchema,
  WS_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(50_000).default(500),
  WS_MAX_CONNECTIONS_PER_IP: z.coerce.number().int().min(1).max(10_000).default(100),
  JWT_SECRET: z.string().trim().optional(),
  JWT_EXPIRES_IN: z
    .string()
    .trim()
    .default('7d')
    .refine((value) => JWT_EXPIRES_IN_PATTERN.test(value), {
      message: "must be a positive integer seconds value or duration like '7d', '24h', '30m'",
    }),
  AI_PROVIDER: z.enum(['gemini', 'mock']).default('gemini'),
  ALLOW_MOCK_AI_IN_PRODUCTION: booleanFlagSchema,
  GEMINI_API_KEY: z.string().trim().optional(),
  GEMINI_MODEL: z
    .string()
    .trim()
    .default('gemini-3.5-flash-lite')
    .refine((value) => GEMINI_MODEL_PATTERN.test(value), {
      message: 'must be a valid non-empty Gemini model identifier',
    }),
});

function validateCorsOrigins(rawCorsOrigin) {
  const entries = rawCorsOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  for (const origin of entries) {
    if (origin === '*') {
      continue;
    }
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(
        'Invalid environment configuration: CORS_ORIGIN: must contain valid http(s) origins without paths or trailing slashes'
      );
    }
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    const hasNoCredentials = !parsed.username && !parsed.password;
    if (!isHttp || !hasNoCredentials || origin !== parsed.origin) {
      throw new Error(
        'Invalid environment configuration: CORS_ORIGIN: must contain valid http(s) origins without paths or trailing slashes'
      );
    }
  }

  return entries;
}

/**
 * Validates and normalizes environment variables.
 * Kept pure (accepts `source`) so startup fails fast in production
 * while unit tests can validate edge cases without mutating process.env.
 * Never includes secret values, credentials, or raw connection strings in errors.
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
  const corsOrigins = validateCorsOrigins(data.CORS_ORIGIN);

  if (data.NODE_ENV === 'production') {
    const missing = [];
    if (!data.DATABASE_URL) missing.push('DATABASE_URL');
    if (
      !data.JWT_SECRET ||
      data.JWT_SECRET.length < 32 ||
      data.JWT_SECRET === PLACEHOLDER_JWT_SECRET
    ) {
      missing.push('JWT_SECRET (minimum 32 non-placeholder characters)');
    }
    if (corsOrigins.length === 0 || corsOrigins.includes('*')) {
      missing.push('CORS_ORIGIN (explicit origin allowlist required)');
    }
    if (missing.length > 0) {
      throw new Error(
        `Missing required production environment variables: ${missing.join(', ')}`
      );
    }
    if (data.AI_PROVIDER === 'mock' && !data.ALLOW_MOCK_AI_IN_PRODUCTION) {
      throw new Error(
        'Invalid environment configuration: AI_PROVIDER=mock is disabled in production unless ALLOW_MOCK_AI_IN_PRODUCTION=true is explicitly set'
      );
    }
  }

  return Object.freeze({
    nodeEnv: data.NODE_ENV,
    port: data.PORT,
    host: data.HOST,
    databaseUrl: data.DATABASE_URL || '',
    corsOrigins,
    trustProxy: data.TRUST_PROXY,
    trustedProxyIps: data.TRUSTED_PROXY_IPS,
    wsMaxConnections: data.WS_MAX_CONNECTIONS,
    wsMaxConnectionsPerIp: data.WS_MAX_CONNECTIONS_PER_IP,
    jwtSecret: data.JWT_SECRET || '',
    jwtExpiresIn: data.JWT_EXPIRES_IN,
    aiProvider: data.AI_PROVIDER,
    allowMockAiInProduction: data.ALLOW_MOCK_AI_IN_PRODUCTION,
    geminiApiKey: data.GEMINI_API_KEY || '',
    geminiModel: data.GEMINI_MODEL,
  });
}

/**
 * Returns non-fatal startup diagnostics for operators without exposing any secrets,
 * API keys, connection strings, or raw environment values.
 */
export function getStartupDiagnostics(env) {
  const diagnostics = [];

  if (!env.databaseUrl) {
    diagnostics.push({
      level: 'warn',
      code: 'DATABASE_URL_MISSING',
      message: 'DATABASE_URL is not set; /health will report database as not_configured.',
    });
  }

  if (env.aiProvider === 'gemini') {
    if (!env.geminiApiKey) {
      diagnostics.push({
        level: 'warn',
        code: 'GEMINI_API_KEY_MISSING',
        message:
          'AI_PROVIDER=gemini but GEMINI_API_KEY is missing; /ask, /summary, and chat moderation will return 503 until configured.',
      });
    } else if (env.geminiApiKey === PLACEHOLDER_GEMINI_KEY) {
      diagnostics.push({
        level: 'warn',
        code: 'GEMINI_API_KEY_PLACEHOLDER',
        message:
          'GEMINI_API_KEY appears to be the .env.example placeholder; live Gemini calls will fail with 503 until replaced.',
      });
    }
  } else if (env.aiProvider === 'mock') {
    diagnostics.push({
      level: 'warn',
      code: 'AI_PROVIDER_MOCK',
      message:
        env.nodeEnv === 'production'
          ? 'AI_PROVIDER=mock is explicitly enabled in production via ALLOW_MOCK_AI_IN_PRODUCTION=true; AI responses and moderation are deterministic mocks.'
          : 'AI_PROVIDER=mock is enabled; AI responses and moderation are deterministic mocks.',
    });
  }

  if (typeof env.trustProxy === 'number' && env.trustProxy > 0 && env.trustedProxyIps.length === 0) {
    diagnostics.push({
      level: 'warn',
      code: 'TRUSTED_PROXY_IPS_EMPTY',
      message:
        'TRUST_PROXY is a positive hop count, but TRUSTED_PROXY_IPS is empty; zero proxies will be trusted and forwarded IP headers will be ignored.',
    });
  } else if (env.trustProxy === false && env.trustedProxyIps.length > 0) {
    diagnostics.push({
      level: 'warn',
      code: 'TRUST_PROXY_DISABLED_WITH_ALLOWLIST',
      message:
        'TRUSTED_PROXY_IPS is configured, but TRUST_PROXY is false; forwarded IP headers will be ignored.',
    });
  }

  if (env.wsMaxConnectionsPerIp > env.wsMaxConnections) {
    diagnostics.push({
      level: 'warn',
      code: 'WS_LIMIT_PER_IP_EXCEEDS_TOTAL',
      message:
        'WS_MAX_CONNECTIONS_PER_IP exceeds WS_MAX_CONNECTIONS; the global limit will cap connections first.',
    });
  }

  if (env.nodeEnv === 'production') {
    const hasHttpOrigin = env.corsOrigins.some((origin) => origin.startsWith('http://'));
    if (hasHttpOrigin) {
      diagnostics.push({
        level: 'warn',
        code: 'CORS_ORIGIN_INSECURE_HTTP',
        message:
          'Production CORS_ORIGIN includes an http:// origin; prefer https:// for production traffic.',
      });
    }
  }

  return diagnostics;
}
