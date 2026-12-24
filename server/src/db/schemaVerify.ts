import type { PoolConnection } from 'mysql2/promise';

/**
 * migrate.ts tolerates specific "this structural change already exists/is
 * already gone" MySQL errors so a migration interrupted by implicit-commit
 * can be safely re-applied (see the comment there). That tolerance was
 * previously unconditional: ANY duplicate-column/duplicate-key/duplicate-FK
 * error was treated as proof the statement had already succeeded, with no
 * check that what's actually there matches what the migration asked for.
 *
 * Reproduced directly against a real database: manually create a column as
 * `col_a VARCHAR(10) NULL`, then run a migration whose statement is
 * `ALTER TABLE t ADD COLUMN col_a INT NOT NULL DEFAULT 0`. The old code
 * caught the resulting ER_DUP_FIELDNAME, treated it as "already applied",
 * and recorded the migration as fully applied in schema_migrations -- while
 * the actual column stayed `varchar(10) NULL`. No error, no warning, wrong
 * schema from then on.
 *
 * This module closes that hole: before treating any "already applied"
 * error as safe to skip, it queries information_schema for what actually
 * exists and compares it, field by field, against what the failed
 * statement asked for. A real match is skipped as before. A mismatch, or a
 * statement shape this module doesn't recognize well enough to verify
 * confidently, throws a detailed error instead of silently passing --
 * "I can't prove this is safe" is treated the same as "this is unsafe".
 *
 * This understands exactly the DDL vocabulary this app's own migrations
 * use (ADD COLUMN, ADD [UNIQUE] KEY, ADD CONSTRAINT ... FOREIGN KEY, DROP
 * COLUMN/KEY/FOREIGN KEY, CREATE TABLE IF NOT EXISTS) -- it is deliberately
 * not a general SQL parser. A future migration using DDL shaped
 * differently from all of these will fail the "recognized shape" check
 * below and abort loudly rather than guess.
 */

function normalizeTypeFromSql(rawType: string): string {
  let t = rawType.trim().toLowerCase().replace(/\s+/g, ' ');
  if (t === 'integer') t = 'int';
  // MariaDB/MySQL always report a display width for integer columns in
  // information_schema.COLUMN_TYPE (e.g. "int(11)") even when the
  // migration's SQL just says "INT" with no width -- that width is
  // cosmetic and never changes query semantics, so it's stripped from both
  // sides before comparing. VARCHAR/DECIMAL/etc. sizes are NOT stripped:
  // varchar(10) and varchar(40) are genuinely different and must compare
  // as different.
  if (/^(tinyint|smallint|mediumint|int|bigint)\b/.test(t)) {
    t = t.replace(/\(\d+\)(\s*unsigned)?/, '$1').trim();
  }
  return t;
}

function normalizeDefault(raw: string | null): string | null {
  if (raw === null) return null;
  let v = raw.trim();
  if (/^current_timestamp(\(\))?$/i.test(v)) return 'current_timestamp()';
  if (/^null$/i.test(v)) return null;
  if (/^'.*'$/.test(v)) v = v.slice(1, -1);
  return v.toLowerCase();
}

interface ParsedColumn {
  name: string;
  type: string;
  notNull: boolean;
  default: string | null; // null = "no DEFAULT clause present", not "DEFAULT NULL"
}

/** Parses one column definition fragment, e.g.
 * "col_a INT NOT NULL DEFAULT 0" or "subscription_event_at DATETIME NULL". */
function parseColumnDef(def: string): ParsedColumn | null {
  const m = def
    .trim()
    .match(/^`?(\w+)`?\s+([a-zA-Z]+(?:\s*\([^)]*\))?(?:\s+unsigned)?)\s*(.*)$/i);
  if (!m) return null;
  const [, name, type, rest] = m;
  const notNull = /\bnot\s+null\b/i.test(rest);
  const defaultMatch = rest.match(/\bdefault\s+('[^']*'|current_timestamp(?:\(\))?|\S+)/i);
  return {
    name,
    type: normalizeTypeFromSql(type),
    notNull,
    default: defaultMatch ? normalizeDefault(defaultMatch[1]) : null,
  };
}

async function fetchActualColumn(conn: PoolConnection, table: string, column: string) {
  const [rows] = await conn.query<any[]>(
    `SELECT COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column],
  );
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
}

async function verifyColumnMatches(conn: PoolConnection, table: string, columnDefSql: string, context: string) {
  const parsed = parseColumnDef(columnDefSql);
  if (!parsed) {
    throw new Error(
      `Cannot verify "${context}": the column definition "${columnDefSql}" doesn't match a recognized shape. Refusing to assume it's already correctly applied.`,
    );
  }
  const actual = await fetchActualColumn(conn, table, parsed.name);
  if (!actual) {
    throw new Error(`Cannot verify "${context}": column ${table}.${parsed.name} does not actually exist, despite the duplicate-column error.`);
  }
  const actualType = normalizeTypeFromSql(actual.COLUMN_TYPE);
  const actualNotNull = actual.IS_NULLABLE === 'NO';
  const actualDefault = normalizeDefault(actual.COLUMN_DEFAULT);

  const mismatches: string[] = [];
  if (actualType !== parsed.type) mismatches.push(`type: migration expects "${parsed.type}", actual is "${actualType}"`);
  if (actualNotNull !== parsed.notNull) {
    mismatches.push(`nullability: migration expects ${parsed.notNull ? 'NOT NULL' : 'NULL'}, actual is ${actualNotNull ? 'NOT NULL' : 'NULL'}`);
  }
  // Only compare DEFAULT when the migration statement actually asserts one
  // -- a column with no DEFAULT clause in the migration isn't asserting
  // anything about what the default should be.
  if (parsed.default !== null && actualDefault !== parsed.default) {
    mismatches.push(`default: migration expects "${parsed.default}", actual is "${actualDefault ?? 'NULL'}"`);
  }

  if (mismatches.length > 0) {
    throw new Error(
      `Schema mismatch on ${table}.${parsed.name} (${context}): the column already exists but does NOT match what this migration defines. ` +
        mismatches.join('; ') +
        '. Refusing to silently treat this migration as applied -- fix the actual column definition by hand, then re-run migrations.',
    );
  }
}

async function verifyColumnAbsent(conn: PoolConnection, table: string, column: string, context: string) {
  const actual = await fetchActualColumn(conn, table, column);
  if (actual) {
    throw new Error(`Cannot verify "${context}": column ${table}.${column} still exists, despite the "can't drop" error claiming it's already gone.`);
  }
}

async function fetchActualKeyColumns(conn: PoolConnection, table: string, keyName: string) {
  const [rows] = await conn.query<any[]>(
    `SELECT NON_UNIQUE, COLUMN_NAME FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? ORDER BY SEQ_IN_INDEX`,
    [table, keyName],
  );
  return rows as Array<{ NON_UNIQUE: number; COLUMN_NAME: string }>;
}

async function verifyKeyMatches(conn: PoolConnection, table: string, isUnique: boolean, keyName: string, columnsSql: string, context: string) {
  const expectedColumns = columnsSql.split(',').map((c) => c.trim().replace(/^`|`$/g, ''));
  const actualRows = await fetchActualKeyColumns(conn, table, keyName);
  if (actualRows.length === 0) {
    throw new Error(`Cannot verify "${context}": key ${table}.${keyName} does not actually exist, despite the duplicate-key-name error.`);
  }
  const actualColumns = actualRows.map((r) => r.COLUMN_NAME);
  const actualUnique = actualRows[0].NON_UNIQUE === 0;

  const mismatches: string[] = [];
  if (actualUnique !== isUnique) mismatches.push(`uniqueness: migration expects ${isUnique ? 'UNIQUE' : 'non-unique'}, actual is ${actualUnique ? 'UNIQUE' : 'non-unique'}`);
  if (JSON.stringify(actualColumns) !== JSON.stringify(expectedColumns)) {
    mismatches.push(`columns: migration expects (${expectedColumns.join(', ')}), actual is (${actualColumns.join(', ')})`);
  }
  if (mismatches.length > 0) {
    throw new Error(
      `Schema mismatch on key ${table}.${keyName} (${context}): ` + mismatches.join('; ') + '. Refusing to silently treat this migration as applied.',
    );
  }
}

async function verifyKeyAbsent(conn: PoolConnection, table: string, keyName: string, context: string) {
  const actualRows = await fetchActualKeyColumns(conn, table, keyName);
  if (actualRows.length > 0) {
    throw new Error(`Cannot verify "${context}": key ${table}.${keyName} still exists, despite the "can't drop" error claiming it's already gone.`);
  }
}

async function fetchActualForeignKey(conn: PoolConnection, table: string, constraintName: string) {
  const [rows] = await conn.query<any[]>(
    `SELECT k.COLUMN_NAME, k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, r.DELETE_RULE
     FROM information_schema.KEY_COLUMN_USAGE k
     JOIN information_schema.REFERENTIAL_CONSTRAINTS r
       ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
     WHERE k.TABLE_SCHEMA = DATABASE() AND k.TABLE_NAME = ? AND k.CONSTRAINT_NAME = ?
     ORDER BY k.ORDINAL_POSITION`,
    [table, constraintName],
  );
  return rows as Array<{ COLUMN_NAME: string; REFERENCED_TABLE_NAME: string; REFERENCED_COLUMN_NAME: string; DELETE_RULE: string }>;
}

async function verifyForeignKeyMatches(
  conn: PoolConnection,
  table: string,
  constraintName: string,
  localColumnsSql: string,
  refTable: string,
  refColumnsSql: string,
  onDelete: string | undefined,
  context: string,
) {
  const expectedLocal = localColumnsSql.split(',').map((c) => c.trim().replace(/^`|`$/g, ''));
  const expectedRefCols = refColumnsSql.split(',').map((c) => c.trim().replace(/^`|`$/g, ''));
  const actualRows = await fetchActualForeignKey(conn, table, constraintName);
  if (actualRows.length === 0) {
    throw new Error(`Cannot verify "${context}": foreign key ${table}.${constraintName} does not actually exist, despite the duplicate-constraint error.`);
  }
  const actualLocal = actualRows.map((r) => r.COLUMN_NAME);
  const actualRefTable = actualRows[0].REFERENCED_TABLE_NAME;
  const actualRefCols = actualRows.map((r) => r.REFERENCED_COLUMN_NAME);
  const actualDeleteRule = actualRows[0].DELETE_RULE.toUpperCase();
  const expectedDeleteRule = (onDelete ?? 'RESTRICT').toUpperCase();

  const mismatches: string[] = [];
  if (JSON.stringify(actualLocal) !== JSON.stringify(expectedLocal)) mismatches.push(`local columns: expected (${expectedLocal.join(', ')}), actual (${actualLocal.join(', ')})`);
  if (actualRefTable.toLowerCase() !== refTable.toLowerCase()) mismatches.push(`referenced table: expected ${refTable}, actual ${actualRefTable}`);
  if (JSON.stringify(actualRefCols) !== JSON.stringify(expectedRefCols)) mismatches.push(`referenced columns: expected (${expectedRefCols.join(', ')}), actual (${actualRefCols.join(', ')})`);
  if (actualDeleteRule !== expectedDeleteRule) mismatches.push(`ON DELETE: expected ${expectedDeleteRule}, actual ${actualDeleteRule}`);

  if (mismatches.length > 0) {
    throw new Error(
      `Schema mismatch on foreign key ${table}.${constraintName} (${context}): ` + mismatches.join('; ') + '. Refusing to silently treat this migration as applied.',
    );
  }
}

async function verifyForeignKeyAbsent(conn: PoolConnection, table: string, constraintName: string, context: string) {
  const actualRows = await fetchActualForeignKey(conn, table, constraintName);
  if (actualRows.length > 0) {
    throw new Error(`Cannot verify "${context}": foreign key ${table}.${constraintName} still exists, despite the "can't drop" error claiming it's already gone.`);
  }
}

async function verifyTableExists(conn: PoolConnection, table: string, context: string) {
  const [rows] = await conn.query<any[]>(
    `SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table],
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`Cannot verify "${context}": table ${table} does not actually exist, despite the table-already-exists error.`);
  }
  // CREATE TABLE IF NOT EXISTS can never actually raise ER_TABLE_EXISTS_ERROR
  // (that's the point of IF NOT EXISTS) -- every CREATE TABLE statement in
  // this app's migrations uses it, so this branch is unreachable today.
  // Table existence is confirmed above as a defensive floor; this does not
  // attempt a full column-by-column diff for a CREATE TABLE collision,
  // since no current migration can exercise that path. A migration that
  // ever drops IF NOT EXISTS would need that added here first.
}

/** Returns normally if the actual database state matches what `statement`
 * was trying to achieve (safe to treat as "already applied" and move on).
 * Throws a detailed error otherwise -- including when the statement's
 * shape isn't one this module knows how to verify. */
export async function verifyAlreadyApplied(conn: PoolConnection, statement: string, errno: number): Promise<void> {
  const s = statement.replace(/\s+/g, ' ').trim();
  const context = s.length > 160 ? s.slice(0, 160) + '…' : s;

  // ADD COLUMN (errno 1060)
  let m = s.match(/^ALTER\s+TABLE\s+`?(\w+)`?\s+ADD\s+(?:COLUMN\s+)?(.+)$/i);
  if (m && errno === 1060) {
    await verifyColumnMatches(conn, m[1], m[2], context);
    return;
  }

  // ADD [UNIQUE] KEY name (cols) (errno 1061)
  m = s.match(/^ALTER\s+TABLE\s+`?(\w+)`?\s+ADD\s+(UNIQUE\s+)?(?:KEY|INDEX)\s+`?(\w+)`?\s*\(([^)]+)\)/i);
  if (m && errno === 1061) {
    await verifyKeyMatches(conn, m[1], Boolean(m[2]), m[3], m[4], context);
    return;
  }

  // CREATE [UNIQUE] INDEX name ON table (cols) (errno 1061) -- the other
  // real syntax this app's migrations use for a plain index (0001_init.sql
  // ends with several of these), distinct from ALTER TABLE ... ADD KEY.
  m = s.match(/^CREATE\s+(UNIQUE\s+)?INDEX\s+`?(\w+)`?\s+ON\s+`?(\w+)`?\s*\(([^)]+)\)/i);
  if (m && errno === 1061) {
    await verifyKeyMatches(conn, m[3], Boolean(m[1]), m[2], m[4], context);
    return;
  }

  // ADD CONSTRAINT name FOREIGN KEY (cols) REFERENCES table (cols) [ON DELETE x] (errno 1826)
  m = s.match(
    /^ALTER\s+TABLE\s+`?(\w+)`?\s+ADD\s+CONSTRAINT\s+`?(\w+)`?\s+FOREIGN\s+KEY\s*\(([^)]+)\)\s+REFERENCES\s+`?(\w+)`?\s*\(([^)]+)\)(?:\s+ON\s+DELETE\s+(CASCADE|SET\s+NULL|RESTRICT|NO\s+ACTION))?/i,
  );
  if (m && errno === 1826) {
    await verifyForeignKeyMatches(conn, m[1], m[2], m[3], m[4], m[5], m[6], context);
    return;
  }

  // DROP COLUMN / DROP KEY / DROP INDEX / DROP FOREIGN KEY (errno 1091)
  m = s.match(/^ALTER\s+TABLE\s+`?(\w+)`?\s+DROP\s+(COLUMN\s+|KEY\s+|INDEX\s+|FOREIGN\s+KEY\s+)?`?(\w+)`?/i);
  if (m && errno === 1091) {
    const kind = (m[2] ?? '').trim().toUpperCase();
    if (kind.startsWith('FOREIGN')) await verifyForeignKeyAbsent(conn, m[1], m[3], context);
    else if (kind.startsWith('KEY') || kind.startsWith('INDEX')) await verifyKeyAbsent(conn, m[1], m[3], context);
    else await verifyColumnAbsent(conn, m[1], m[3], context);
    return;
  }

  // CREATE TABLE IF NOT EXISTS name (...) (errno 1050)
  m = s.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?(\w+)`?/i);
  if (m && errno === 1050) {
    await verifyTableExists(conn, m[1], context);
    return;
  }

  throw new Error(
    `Cannot verify whether "${context}" was already safely applied: this statement's shape isn't one this migration runner knows how to check against the actual schema. Refusing to silently treat it as applied -- inspect the database by hand.`,
  );
}
