import pg from 'pg';

const { Pool } = pg;

let pool = null;

export function createPool(databaseUrl) {
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to create a PostgreSQL pool');
  }
  return new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export function initPool(databaseUrl) {
  if (!pool && databaseUrl) {
    pool = createPool(databaseUrl);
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
