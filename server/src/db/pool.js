import pg from 'pg';

const { Pool } = pg;

let pool = null;

export function createPool(databaseUrl, { logger = console } = {}) {
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to create a PostgreSQL pool');
  }
  const created = new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
  });

  created.on('error', (err) => {
    const code = err?.code || err?.name || 'DB_POOL_ERROR';
    try {
      logger?.error?.(`[db] Unexpected idle client error code=${code}`);
    } catch {
      // Never throw inside an EventEmitter error listener.
    }
  });

  return created;
}

export function initPool(databaseUrl, options) {
  if (!pool && databaseUrl) {
    pool = createPool(databaseUrl, options);
  }
  return pool;
}

export function getPool() {
  if (!pool) {
    throw new Error('PostgreSQL pool has not been initialized');
  }
  return pool;
}

/**
 * Lightweight readiness check used by GET /health.
 * Returns status without exposing connection strings or credentials.
 */
export async function checkDatabaseConnection() {
  if (!pool) {
    return { status: 'not_configured' };
  }
  try {
    await pool.query('SELECT 1');
    return { status: 'connected' };
  } catch (err) {
    return { status: 'error', code: err.code || 'DB_ERROR' };
  }
}

export async function closePool() {
  if (pool) {
    const activePool = pool;
    pool = null;
    await activePool.end();
  }
}
