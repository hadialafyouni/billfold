import { pool } from '../db/pool.js';
import { markAllOverdueInvoices } from '../services/overdue.js';

/**
 * Standalone entry point for a true background job, independent of any
 * user activity -- unlike markOverdueForTenant (called lazily on every
 * invoice/dashboard read for the tenant whose data is being viewed), this
 * sweeps every tenant at once and is meant to be invoked by an external
 * scheduler (cron, a platform's scheduled-job feature, a GitHub Actions
 * scheduled workflow, etc.), not by a request handler.
 *
 * The lazy, per-read self-heal is what guarantees an invoice's status is
 * correct the moment anyone actually looks at it, with no dependency on a
 * scheduler existing at all -- that remains true and is not replaced by
 * this. This script exists for the invoices nobody happens to look at: a
 * tenant that doesn't open Billfold for a week would otherwise have their
 * invoices sit as 'sent' past due until their next visit. Run on a
 * schedule (e.g. daily via cron: `0 1 * * * cd /path/to/server && npm run
 * overdue:check >> /var/log/billfold-overdue.log 2>&1`), this keeps that
 * true independent of anyone looking.
 */
async function main() {
  const count = await markAllOverdueInvoices();
  console.log(count === 0 ? 'No invoices to mark overdue.' : `Marked ${count} invoice(s) as overdue.`);
}

main()
  .catch((err) => {
    console.error('Overdue check failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
