import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../../src/db/migrate.js';

function createMockPool({ appliedVersions = [], failOn = null } = {}) {
  const queries = [];
  const applied = new Set(appliedVersions);
  let released = false;

  const client = {
    async query(sql, params) {
      const normalized = sql.trim().replace(/\s+/g, ' ');
      queries.push({ sql: normalized, params });

      if (normalized.startsWith('SELECT version FROM schema_migrations')) {
        return { rows: [...applied].map((version) => ({ version })) };
      }
      if (failOn && normalized.includes(failOn)) {
        throw new Error('simulated SQL failure');
      }
      if (normalized.startsWith('INSERT INTO schema_migrations')) {
        applied.add(params[0]);
      }
      return { rows: [] };
    },
    release() {
      released = true;
    },
  };

  return {
    pool: {
      async connect() {
        return client;
      },
    },
    queries,
    applied,
    isReleased: () => released,
  };
}

const silentLogger = { log() {}, error() {} };

describe('runMigrations', () => {
  it('applies pending SQL migrations in order inside transactions and skips already applied ones', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'krikbuzz-mig-'));
    try {
      await writeFile(path.join(dir, '001_first.sql'), 'CREATE TABLE t1 (id INT);');
      await writeFile(path.join(dir, '002_second.sql'), 'CREATE TABLE t2 (id INT);');
      await writeFile(path.join(dir, 'README.txt'), 'ignored');

      const mock = createMockPool({ appliedVersions: ['001_first.sql'] });
      const result = await runMigrations({
        pool: mock.pool,
        migrationsDir: dir,
        logger: silentLogger,
      });

      assert.deepEqual(result.applied, ['002_second.sql']);
      assert.deepEqual(result.skipped, ['001_first.sql']);
      assert.equal(mock.isReleased(), true);

      const sqlList = mock.queries.map((q) => q.sql);
      const beginIdx = sqlList.indexOf('BEGIN');
      const applyIdx = sqlList.indexOf('CREATE TABLE t2 (id INT);');
      const trackIdx = sqlList.findIndex((s) => s.startsWith('INSERT INTO schema_migrations'));
      const commitIdx = sqlList.indexOf('COMMIT');

      assert.ok(beginIdx < applyIdx && applyIdx < trackIdx && trackIdx < commitIdx);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rolls back the transaction and releases the client when a migration fails', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'krikbuzz-mig-'));
    try {
      await writeFile(path.join(dir, '001_broken.sql'), 'BROKEN SQL;');

      const mock = createMockPool({ failOn: 'BROKEN SQL' });
      await assert.rejects(
        () =>
          runMigrations({
            pool: mock.pool,
            migrationsDir: dir,
            logger: silentLogger,
          }),
        /simulated SQL failure/
      );

      const sqlList = mock.queries.map((q) => q.sql);
      assert.ok(sqlList.includes('BEGIN'));
      assert.ok(sqlList.includes('ROLLBACK'));
      assert.ok(!sqlList.includes('COMMIT'));
      assert.equal(mock.applied.size, 0);
      assert.equal(mock.isReleased(), true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('001_initial_schema.sql constraints', () => {
  it('enforces allowed values on predictions.bucket with a CHECK constraint', async () => {
    const schemaPath = new URL('../../src/db/migrations/001_initial_schema.sql', import.meta.url);
    const sql = await readFile(schemaPath, 'utf8');

    assert.match(
      sql,
      /bucket\s+TEXT\s+NOT\s+NULL\s+CONSTRAINT\s+chk_predictions_bucket\s+CHECK\s*\(\s*bucket\s+IN\s*\(\s*'0-5'\s*,\s*'6-10'\s*,\s*'11\+'\s*\)\s*\)/i
    );
  });
});
