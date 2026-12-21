import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { parseEnv } from '../config/env.js';
import { initPool, getPool, closePool } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const DEFAULT_ENV_PATH = path.resolve(__dirname, '../../.env');

const ENSURE_MIGRATIONS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`;

/**
 * Applies all unapplied .sql files in `migrationsDir` in lexicographic order.
 * Each migration executes inside its own PostgreSQL transaction alongside its
 * schema_migrations insert so partial migrations can never leave dirty state.
 */
export async function runMigrations({
  pool,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
  logger = console,
}) {
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const migrationFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const client = await pool.connect();
  const applied = [];
  const skipped = [];

  try {
    await client.query(ENSURE_MIGRATIONS_TABLE_SQL);

    const { rows } = await client.query('SELECT version FROM schema_migrations');
    const appliedVersions = new Set(rows.map((row) => row.version));

    for (const filename of migrationFiles) {
      if (appliedVersions.has(filename)) {
        skipped.push(filename);
        continue;
      }

      const filePath = path.join(migrationsDir, filename);
      const sql = await readFile(filePath, 'utf8');

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          [filename]
        );
        await client.query('COMMIT');
        applied.push(filename);
        logger.log(`[migrate] Applied ${filename}`);
      } catch (err) {
        await client.query('ROLLBACK');
        logger.error(`[migrate] Failed ${filename} — transaction rolled back`);
        throw err;
      }
    }

    return { applied, skipped };
  } finally {
    client.release();
  }
}

async function main() {
  dotenv.config({ path: DEFAULT_ENV_PATH });

  const env = parseEnv(process.env);
  if (!env.databaseUrl) {
    throw new Error('DATABASE_URL is not configured in server/.env');
  }

  initPool(env.databaseUrl);
  try {
    const result = await runMigrations({ pool: getPool() });
    console.log(
      `[migrate] Complete. Applied: ${result.applied.length}, Skipped: ${result.skipped.length}`
    );
  } finally {
    await closePool();
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  main().catch((err) => {
    console.error('[migrate] Error:', err.code || 'MIGRATION_ERROR', err.message);
    process.exit(1);
  });
}
