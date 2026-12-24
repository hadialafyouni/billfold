import { Router } from 'express';
import { pool } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { markOverdueForTenant } from '../services/overdue.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

export const dashboardRouter = Router();
dashboardRouter.use(requireAuth);

dashboardRouter.get('/stats', asyncHandler(async (req, res) => {
  const { tenantId } = req.auth!;
  await markOverdueForTenant(tenantId);

  // Grouped by currency, not summed across them: an invoice paid in AED and
  // one paid in USD are not the same unit, so adding their amounts together
  // into one number (what this used to do) produced a figure that was
  // simply wrong whenever a tenant billed in more than one currency -- e.g.
  // AED 1,000 + USD 1,000 reported as "2,000" with no currency at all.
  const [paidTotals] = await pool.query<any[]>(
    `SELECT i.currency, ROUND(COALESCE(SUM(ii.quantity * ii.unit_price), 0), 2) AS revenue
     FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
     WHERE i.tenant_id = ? AND i.status = 'paid'
     GROUP BY i.currency`,
    [tenantId],
  );
  const [outstanding] = await pool.query<any[]>(
    `SELECT i.currency, ROUND(COALESCE(SUM(ii.quantity * ii.unit_price), 0), 2) AS amount, COUNT(DISTINCT i.id) AS count
     FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
     WHERE i.tenant_id = ? AND i.status IN ('sent', 'overdue')
     GROUP BY i.currency`,
    [tenantId],
  );
  const [[clientCount]] = await pool.query<any[]>('SELECT COUNT(*) AS count FROM clients WHERE tenant_id = ?', [tenantId]);
  const [recent] = await pool.query(
    'SELECT action, subject_type, detail, created_at FROM activity_log WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 10',
    [tenantId],
  );

  res.json({
    // Arrays of { currency, revenue|amount, count? }, one entry per
    // currency actually in use (usually just one, but never silently
    // combined into a wrong single number when there's more than one).
    revenueByCurrency: paidTotals,
    outstandingByCurrency: outstanding,
    outstandingCount: outstanding.reduce((sum: number, row: any) => sum + Number(row.count), 0),
    clientCount: clientCount.count,
    recentActivity: recent,
  });
}));
