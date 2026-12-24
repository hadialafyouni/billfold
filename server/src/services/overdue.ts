import type { Pool, PoolConnection } from 'mysql2/promise';
import { pool } from '../db/pool.js';

/**
 * The invoice status enum already has 'overdue', and the dashboard's
 * "outstanding" total already groups 'sent' and 'overdue' together, so
 * nothing about the aggregate numbers was ever wrong. What was actually
 * broken: nothing ever moved a 'sent' invoice to 'overdue' once its due
 * date passed. It would sit there reading "sent" forever, even a year
 * later, until someone manually clicked a status change -- the one thing
 * "automatically handle overdue invoices" is supposed to mean.
 *
 * This runs lazily and is scoped to one tenant: an indexed, narrow UPDATE
 * that only touches rows actually due to flip (status='sent' AND
 * due_date < today), called at the top of every invoice-list, invoice-
 * detail, and dashboard read for that tenant. After the first request that
 * runs following an invoice's due date, this is a no-op for that row --
 * it's cheap to call on every read, not a job that needs its own
 * scheduler. A production deployment could additionally run the
 * tenant-agnostic version below on a cron schedule, to flip invoices
 * nobody happens to look at, but the self-heal-on-read is what guarantees
 * the status is correct for every invoice a user actually sees, with no
 * dependency on a scheduler existing at all.
 */
export async function markOverdueForTenant(tenantId: number, connOrPool: Pool | PoolConnection = pool): Promise<void> {
  await connOrPool.query(
    "UPDATE invoices SET status = 'overdue' WHERE tenant_id = ? AND status = 'sent' AND due_date < CURDATE()",
    [tenantId],
  );
}

/** Tenant-agnostic version for a scheduled job across every tenant at once. */
export async function markAllOverdueInvoices(): Promise<number> {
  const [result] = await pool.query<any>(
    "UPDATE invoices SET status = 'overdue' WHERE status = 'sent' AND due_date < CURDATE()",
  );
  return result.affectedRows;
}
