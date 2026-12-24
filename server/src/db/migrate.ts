import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { pool } from './pool.js';
import { verifyAlreadyApplied } from './schemaVerify.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Overridable only for tests that need to exercise this runner against a
// synthetic set of migration files (e.g. to reproduce a mid-migration
// implicit-commit failure deterministically) without touching this app's
// real migration history. Production never sets this.
const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR ?? path.join(here, 'migrations');

function splitStatements(sql: string): string[] {
  // Strip `-- ` line comments before splitting on `;`: a migration's own
  // prose comments will sometimes contain a semicolon, and a naive split on
  // the raw text breaks mid-statement when they do.
  const withoutComments = sql
    .split('\n')
    .map((line) => (line.trim().startsWith('--') ? '' : line))
    .join('\n');
  return withoutComments
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

// MySQL/MariaDB implicitly commits the current transaction around most DDL
// statements (CREATE TABLE, ALTER TABLE, DROP ... -- see
// https://dev.mysql.com/doc/refman/8.0/en/implicit-commit.html). That means
// wrapping a migration's statements in BEGIN/COMMIT does NOT make a DDL
// migration atomic: if statement 3 of 5 fails, statements 1 and 2 are
// already permanently committed to the database regardless of the
// `conn.rollback()` call below -- that rollback only ever undoes genuine
// DML inside the same migration (useful for a migration that mixes DDL with
// data backfills), never the DDL that ran before it.
//
// The previous version of this file's own doc comment claimed "either all
// of a migration's statements land or none do", which was simply false for
// every DDL migration this app has -- a migration that failed halfway left
// the database in a partially-applied state with no record of that in
// schema_migrations, so retrying it would blow up again on the very
// statement that already succeeded (e.g. "Duplicate column name" on an
// ADD COLUMN that had, in fact, already been added).
//
// The fix here isn't to pretend DDL can be rolled back -- it can't -- it's
// to make re-running a partially-applied migration SAFE: each statement is
// executed individually, and if it fails with an error that specifically
// means "this exact structural change is already in place" (a column, key,
// or constraint that already exists, or one that's already been dropped),
// that's treated as POSSIBLE proof the statement already succeeded on an
// earlier, interrupted run -- but only possible. An error code alone only
// proves "something by that name already exists/is gone"; it says nothing
// about whether that something actually matches what this migration
// defines. A column could already exist with the wrong type, the wrong
// nullability, or the wrong default -- e.g. a hand-applied hotfix, a
// differently-worded earlier draft of this same migration file, or manual
// DBA surgery -- and blindly trusting the error code would mark the
// migration "fully applied" while the schema is actually wrong, with no
// error and no warning. Reproduced directly: manually create a column as
// `VARCHAR(10) NULL`, then run a migration that does
// `ADD COLUMN ... INT NOT NULL DEFAULT 0` -- the old code silently accepted
// the mismatched column.
//
// So before skipping any of these errors, verifyAlreadyApplied() queries
// information_schema for what's actually there and compares it field by
// field against what the statement asked for (schemaVerify.ts). A real
// match is skipped, same as before. A mismatch -- or a statement shape
// schemaVerify.ts doesn't recognize confidently enough to check -- aborts
// the migration loudly instead of guessing. Any OTHER error (not in
// ALREADY_APPLIED_DDL_ERRNOS at all) still aborts the migration
// immediately and leaves it unrecorded, exactly as before.
const ALREADY_APPLIED_DDL_ERRNOS = new Set([
  1050, // ER_TABLE_EXISTS_ERROR -- CREATE TABLE already succeeded (defensive; all CREATE TABLEs here use IF NOT EXISTS already)
  1060, // ER_DUP_FIELDNAME -- ALTER TABLE ... ADD COLUMN already succeeded
  1061, // ER_DUP_KEYNAME -- ALTER TABLE ... ADD KEY/UNIQUE KEY already succeeded
  1091, // ER_CANT_DROP_FIELD_OR_KEY -- ALTER TABLE ... DROP COLUMN/KEY/FOREIGN KEY already succeeded (nothing left to drop)
  1826, // ER_FK_DUP_NAME -- ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY already succeeded (constraint name already exists)
]);

function isAlreadyAppliedDdlErrno(errno: unknown): errno is number {
  return typeof errno === 'number' && ALREADY_APPLIED_DDL_ERRNOS.has(errno);
}

/** Applies every migration in migrations/ that hasn't been applied to this
 * database yet, in filename order, tracked in schema_migrations. Statements
 * within a migration are executed one at a time; an error that indicates a
 * structural change has already taken effect is tolerated (see
 * ALREADY_APPLIED_DDL_ERRNOS above and the comment on implicit commit), so a
 * migration that failed partway through on an earlier run can be safely
 * re-applied to completion. A later run only retries migrations that never
 * got recorded as fully applied. */
async function migrate() {
  const conn = await pool.getConnection();
  try {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name        VARCHAR(255) PRIMARY KEY,
        applied_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const [appliedRows] = await conn.query<any[]>('SELECT name FROM schema_migrations');
    const applied = new Set((appliedRows as any[]).map((r) => r.name));

    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    let appliedCount = 0;
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      const statements = splitStatements(sql);

      await conn.beginTransaction();
      try {
        for (const statement of statements) {
          try {
            await conn.query(statement);
          } catch (err: any) {
            if (isAlreadyAppliedDdlErrno(err?.errno)) {
              // Throws its own detailed error if the actual schema doesn't
              // match what this statement defines -- see the comment above.
              await verifyAlreadyApplied(conn, statement, err.errno);
              continue;
            }
            throw err;
          }
        }
        await conn.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
        await conn.commit();
        appliedCount++;
        console.log(`Applied ${file}`);
      } catch (err) {
        // Undoes any DML this migration did before the failure; does
        // NOT undo any DDL that already implicitly committed (see the
        // comment above isAlreadyAppliedDdlError) -- that's exactly why
        // that tolerance list exists, so the next run can get past it.
        await conn.rollback();
        // `cause` keeps the original error (and its stack trace, pointing
        // at the actual failing statement) attached instead of discarding
        // it in favor of just this summary message -- useful when
        // debugging a failed migration from a log that only shows the
        // top-level error by default.
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
    }

    console.log(appliedCount === 0 ? 'Database already up to date.' : `Applied ${appliedCount} migration(s).`);
  } finally {
    conn.release();
    await pool.end();
  }
}

migrate().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
