import type { PoolConnection } from 'mysql2/promise';
import { pool } from '../db/pool.js';

/** Generates the next invoice number for a tenant, e.g. INV-0007.
 *
 * This used to be `SELECT COUNT(*) FROM invoices WHERE tenant_id = ?`, which
 * races: two requests creating an invoice for the same tenant at the same
 * moment can both read the same count and both try to use the same number
 * — one insert succeeds, the other fails on the uniqueness constraint (or,
 * without one, both would have "succeeded" with a duplicate number).
 *
 * Instead this keeps one counter row per tenant and advances it with
 * `INSERT ... ON DUPLICATE KEY UPDATE ... = LAST_INSERT_ID(...)`. MySQL
 * takes a row lock for the duration of that single statement, so two
 * concurrent calls are serialized by the engine itself — the second one
 * physically waits for the first to finish before it can read/advance the
 * counter, instead of racing on a read-then-write done in application code.
 *
 * Must be called with the SAME connection (not a fresh pool.query) that the
 * caller's transaction is using, so the counter advance is part of that
 * transaction and rolls back together with the invoice insert if anything
 * later in the request fails. */
export async function nextInvoiceNumber(conn: PoolConnection, tenantId: number): Promise<string> {
  // LAST_INSERT_ID(1) as the literal value makes MySQL set the session's
  // LAST_INSERT_ID() on the first-ever call for a tenant too (the plain
  // INSERT branch, not just the ON DUPLICATE KEY UPDATE branch) -- verified
  // directly against this MariaDB instance before relying on it, since it's
  // an easy idiom to get subtly wrong. Without it, LAST_INSERT_ID() on a
  // first call would still hold whatever an unrelated earlier query on this
  // connection last set it to.
  await conn.query(
    `INSERT INTO invoice_counters (tenant_id, next_number) VALUES (?, LAST_INSERT_ID(1))
     ON DUPLICATE KEY UPDATE next_number = LAST_INSERT_ID(next_number + 1)`,
    [tenantId],
  );
  const [[row]] = await conn.query<any[]>('SELECT LAST_INSERT_ID() AS n');
  return `INV-${String(row.n).padStart(4, '0')}`;
}

/** Only for tests/tooling that want to know the current counter value
 * without advancing it. */
export async function peekInvoiceCounter(tenantId: number): Promise<number> {
  const [rows] = await pool.query<any[]>('SELECT next_number FROM invoice_counters WHERE tenant_id = ?', [tenantId]);
  return Array.isArray(rows) && rows.length > 0 ? rows[0].next_number - 1 : 0;
}
