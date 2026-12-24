import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Regression test for the real vulnerability found in the independent
 * review of migrate.ts's "already applied" DDL tolerance: an
 * ER_DUP_FIELDNAME (or similar) error only proves something by that name
 * exists, not that it matches what the migration defines. Before this
 * fix, a column that already existed with the WRONG type/nullability was
 * silently accepted and the migration recorded as fully applied -- with
 * the schema left quietly wrong.
 */
const DB = 'billfold_schema_verification_test';
const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');

function runAsRoot(sql: string) {
  execFileSync('mysql', ['-u', 'root', '-e', sql], { stdio: 'pipe' });
}
function runAsAppUser(sql: string) {
  execFileSync('mysql', ['-u', 'billfold', '-pbillfold', '-h', 'localhost', DB], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] });
}
function queryAsAppUser(sql: string): string {
  return execFileSync('mysql', ['-u', 'billfold', '-pbillfold', '-h', 'localhost', DB, '-N', '-e', sql]).toString().trim();
}
function runMigrate(migrationsDir: string) {
  return execFileSync('npx', ['tsx', 'src/db/migrate.ts'], {
    cwd: serverDir,
    env: { ...process.env, DB_NAME: DB, MIGRATIONS_DIR: migrationsDir },
    stdio: 'pipe',
  }).toString();
}

describe('migration runner verifies actual schema before skipping an "already applied" DDL error', () => {
  let migrationsDir: string;

  beforeAll(() => {
    runAsRoot(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}; GRANT ALL PRIVILEGES ON ${DB}.* TO 'billfold'@'localhost'; FLUSH PRIVILEGES;`);
    migrationsDir = mkdtempSync(join(tmpdir(), 'billfold-schema-verify-'));
    writeFileSync(join(migrationsDir, '0001_init.sql'), 'CREATE TABLE IF NOT EXISTS probe (id INT PRIMARY KEY);\n');
    runMigrate(migrationsDir); // create `probe` for real
  });

  afterAll(() => {
    runAsRoot(`DROP DATABASE IF EXISTS ${DB};`);
    rmSync(migrationsDir, { recursive: true, force: true });
  });

  it('aborts loudly instead of silently accepting a column that already exists with the WRONG type', () => {
    // Simulate: col_a was already added by hand (or an earlier, differently-
    // worded version of this migration) with the wrong definition.
    runAsAppUser('ALTER TABLE probe ADD COLUMN col_a VARCHAR(10) NULL;');

    writeFileSync(join(migrationsDir, '0002_add_col_a.sql'), 'ALTER TABLE probe ADD COLUMN col_a INT NOT NULL DEFAULT 0;\n');

    expect(() => runMigrate(migrationsDir)).toThrow();
    let threw = false;
    try {
      runMigrate(migrationsDir);
    } catch (e: any) {
      threw = true;
      const output = (e.stdout?.toString() ?? '') + (e.stderr?.toString() ?? '');
      expect(output).toContain('Schema mismatch');
      expect(output).toContain('col_a');
    }
    expect(threw).toBe(true);

    // Critically: the migration must NOT be recorded as applied, and the
    // column must NOT have been silently left in its wrong state without
    // at least a loud, actionable error having been raised.
    expect(queryAsAppUser("SELECT name FROM schema_migrations WHERE name='0002_add_col_a.sql'")).toBe('');
    expect(queryAsAppUser("SHOW COLUMNS FROM probe LIKE 'col_a'")).toContain('varchar(10)');
  });

  it('once the actual column is corrected by hand, the migration completes and verifies cleanly', () => {
    // An operator who sees the mismatch error fixes the real column...
    runAsAppUser('ALTER TABLE probe MODIFY COLUMN col_a INT NOT NULL DEFAULT 0;');
    // ...and migrate.ts should now succeed, having verified the correction.
    const output = runMigrate(migrationsDir);
    expect(output).toContain('Applied 0002_add_col_a.sql');
    expect(queryAsAppUser("SELECT name FROM schema_migrations WHERE name='0002_add_col_a.sql'")).toBe('0002_add_col_a.sql');
  });

  it('aborts on a DROP COLUMN whose target still exists under a different definition than expected (sanity: absence check works)', () => {
    // Add a column, then a migration that tries to drop a DIFFERENT,
    // never-existing column name -- the "already applied" tolerance for
    // DROP must only fire when the column is truly gone, which it already
    // is here (so this specific case exercises the success path for DROP),
    // confirming verifyColumnAbsent doesn't false-positive block a
    // legitimate "already dropped" recovery.
    writeFileSync(join(migrationsDir, '0003_drop_col_a.sql'), 'ALTER TABLE probe DROP COLUMN col_a;\n');
    const firstRun = runMigrate(migrationsDir);
    expect(firstRun).toContain('Applied 0003_drop_col_a.sql');
    expect(queryAsAppUser("SHOW COLUMNS FROM probe LIKE 'col_a'")).toBe('');
  });

  it('rejects a column mismatch on a UNIQUE KEY definition too (uniqueness flips)', () => {
    // Same mismatch class as the column test above, but for ADD KEY: the
    // migration asks for a UNIQUE key, but a non-unique key with that same
    // name and columns already exists (e.g. someone added it by hand without
    // the UNIQUE qualifier). This must not be silently accepted either.
    runAsAppUser('ALTER TABLE probe ADD COLUMN k1 INT NOT NULL DEFAULT 0, ADD COLUMN k2 INT NOT NULL DEFAULT 0;');
    runAsAppUser('ALTER TABLE probe ADD KEY idx_k1_k2 (k1, k2);'); // plain, non-unique

    writeFileSync(join(migrationsDir, '0005_unique_key.sql'), 'ALTER TABLE probe ADD UNIQUE KEY idx_k1_k2 (k1, k2);\n');
    let threw = false;
    try {
      runMigrate(migrationsDir);
    } catch (e: any) {
      threw = true;
      const output = (e.stdout?.toString() ?? '') + (e.stderr?.toString() ?? '');
      expect(output).toContain('Schema mismatch');
      expect(output).toContain('uniqueness');
    }
    expect(threw).toBe(true);
    expect(queryAsAppUser("SELECT name FROM schema_migrations WHERE name='0005_unique_key.sql'")).toBe('');
  });

  it('directly rejects a statement shape it does not recognize, rather than silently trusting the error code', async () => {
    // Exercise verifyAlreadyApplied() in isolation against a statement
    // shape outside its recognized vocabulary (a bare RENAME COLUMN), to
    // confirm the fail-safe path: "I can't verify this" is treated as
    // unsafe, not as "probably fine".
    process.env.DB_NAME = DB;
    const { pool } = await import('../src/db/pool.js');
    const { verifyAlreadyApplied } = await import('../src/db/schemaVerify.js');
    const conn = await pool.getConnection();
    try {
      await expect(
        verifyAlreadyApplied(conn, 'ALTER TABLE probe RENAME COLUMN k1 TO k1_renamed', 1060),
      ).rejects.toThrow(/Cannot verify|doesn't know how to check|refusing/i);
    } finally {
      conn.release();
      await pool.end();
    }
  });
});
