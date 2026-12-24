import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

/**
 * Regression test for a real limitation in the migration runner: MySQL and
 * MariaDB implicitly commit the current transaction around DDL statements
 * (CREATE TABLE, ALTER TABLE, ...), so wrapping a migration's statements in
 * BEGIN/ROLLBACK does NOT make it atomic -- if a migration has two ALTER
 * TABLE statements and the process dies (or any error occurs) after the
 * first one succeeds but before the second one runs, that first change is
 * permanently committed even though the migration was never recorded as
 * applied in schema_migrations. Re-running migrate.ts unmodified used to
 * blow up again on that same already-applied first statement ("Duplicate
 * column name") instead of recognizing it as already done and moving on to
 * finish the migration.
 *
 * This builds a throwaway database and a throwaway, synthetic migrations
 * folder (via the MIGRATIONS_DIR env override, which exists only for this
 * kind of test) containing a migration with two ADD COLUMN statements,
 * manually applies just the first one directly -- reproducing exactly the
 * database state a real interrupted migration would leave behind -- and
 * then runs the real, unmodified migrate.ts against it to confirm it
 * completes the migration instead of failing on the already-applied
 * statement.
 */
const DB = 'billfold_migration_recovery_test';
const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');

function runAsRoot(sql: string) {
  execFileSync('mysql', ['-u', 'root', '-e', sql], { stdio: 'pipe' });
}

function runAsAppUser(sql: string) {
  execFileSync('mysql', ['-u', 'billfold', '-pbillfold', '-h', 'localhost', DB], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] });
}

function queryAsAppUser(sql: string): string[] {
  return execFileSync('mysql', ['-u', 'billfold', '-pbillfold', '-h', 'localhost', DB, '-N', '-e', sql])
    .toString()
    .trim()
    .split('\n')
    .filter(Boolean);
}

function runMigrate(migrationsDir: string) {
  return execFileSync('npx', ['tsx', 'src/db/migrate.ts'], {
    cwd: serverDir,
    env: { ...process.env, DB_NAME: DB, MIGRATIONS_DIR: migrationsDir },
    stdio: 'pipe',
  }).toString();
}

describe('migration runner recovers from a partially-applied DDL migration', () => {
  let migrationsDir: string;

  beforeAll(() => {
    runAsRoot(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}; GRANT ALL PRIVILEGES ON ${DB}.* TO 'billfold'@'localhost'; FLUSH PRIVILEGES;`);

    migrationsDir = mkdtempSync(join(tmpdir(), 'billfold-migrations-'));
    // Only the baseline migration exists yet -- 0002 is added to the
    // directory later, after confirming 0001 alone applies cleanly, so
    // this first `migrate` run can't race ahead and apply both at once.
    writeFileSync(join(migrationsDir, '0001_init.sql'), 'CREATE TABLE IF NOT EXISTS probe (id INT PRIMARY KEY);\n');
  });

  afterAll(() => {
    runAsRoot(`DROP DATABASE IF EXISTS ${DB};`);
    rmSync(migrationsDir, { recursive: true, force: true });
  });

  it('applies the baseline migration cleanly first', () => {
    const output = runMigrate(migrationsDir);
    expect(output).toContain('Applied 0001_init.sql');
    expect(queryAsAppUser("SHOW TABLES LIKE 'probe'")).toEqual(['probe']);
  });

  it('reproduces a real interrupted-migration state: first statement committed, migration unrecorded', () => {
    // The migration that will be "interrupted": two independent DDL
    // statements, either of which MariaDB implicitly commits on its own.
    // Added to the directory only now, not in beforeAll, so the previous
    // test's migrate run genuinely only saw 0001.
    writeFileSync(
      join(migrationsDir, '0002_two_columns.sql'),
      'ALTER TABLE probe ADD COLUMN col_a INT NOT NULL DEFAULT 0;\n' +
      'ALTER TABLE probe ADD COLUMN col_b INT NOT NULL DEFAULT 0;\n',
    );

    // This is NOT going through migrate.ts -- it's manually recreating
    // exactly the database state that a process crash between the two
    // ALTER TABLE statements would leave: col_a exists, col_b doesn't, and
    // schema_migrations has no row for 0002 at all.
    runAsAppUser('ALTER TABLE probe ADD COLUMN col_a INT NOT NULL DEFAULT 0;');

    expect(queryAsAppUser('SHOW COLUMNS FROM probe LIKE \'col_a\'').length).toBe(1);
    expect(queryAsAppUser('SHOW COLUMNS FROM probe LIKE \'col_b\'').length).toBe(0);
    expect(queryAsAppUser("SELECT name FROM schema_migrations WHERE name = '0002_two_columns.sql'").length).toBe(0);
  });

  it('completes the interrupted migration on retry instead of failing on the already-applied statement', () => {
    // The real, unmodified migrate.ts, run exactly as it would be in
    // production or CI. Before the fix, this would throw: "Migration
    // 0002_two_columns.sql failed: Duplicate column name 'col_a'" --
    // a true statement, but the wrong conclusion, since col_a being there
    // already is exactly what a correct recovery should tolerate.
    const output = runMigrate(migrationsDir);
    expect(output).toContain('Applied 0002_two_columns.sql');

    expect(queryAsAppUser('SHOW COLUMNS FROM probe LIKE \'col_a\'').length).toBe(1);
    expect(queryAsAppUser('SHOW COLUMNS FROM probe LIKE \'col_b\'').length).toBe(1);
    expect(queryAsAppUser("SELECT name FROM schema_migrations WHERE name = '0002_two_columns.sql'").length).toBe(1);
  });

  it('is idempotent: running migrate again does nothing and reports the database as up to date', () => {
    const output = runMigrate(migrationsDir);
    expect(output).toContain('Database already up to date.');
  });

  it('still correctly FAILS a migration with a genuinely new, unrecoverable error, rather than silently swallowing it', () => {
    writeFileSync(
      join(migrationsDir, '0003_genuinely_broken.sql'),
      'ALTER TABLE probe ADD COLUMN col_c INT NOT NULL DEFAULT 0;\n' +
      'ALTER TABLE this_table_does_not_exist ADD COLUMN whatever INT;\n',
    );

    expect(() => runMigrate(migrationsDir)).toThrow();

    // The first statement's effect (implicitly committed, same as ever)
    // persists even though the migration as a whole correctly failed --
    // this is the real, honest limitation the doc comment in migrate.ts
    // now describes, not something this fix pretends to solve.
    expect(queryAsAppUser('SHOW COLUMNS FROM probe LIKE \'col_c\'').length).toBe(1);
    expect(queryAsAppUser("SELECT name FROM schema_migrations WHERE name = '0003_genuinely_broken.sql'").length).toBe(0);
  });
});
