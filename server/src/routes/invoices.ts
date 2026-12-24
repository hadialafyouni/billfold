import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { logActivity } from '../services/activity.js';
import { nextInvoiceNumber } from '../services/invoiceNumber.js';
import { renderInvoicePdf } from '../services/pdf.js';
import { markOverdueForTenant } from '../services/overdue.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

export const invoicesRouter = Router();
invoicesRouter.use(requireAuth);

const itemSchema = z.object({
  description: z.string().min(1, 'Each line item needs a description.').max(255),
  quantity: z.number().positive('Quantity must be greater than zero.'),
  unitPrice: z.number().nonnegative('Unit price cannot be negative.'),
});

// No upper bound on the number of line items meant a single request could
// ask this handler to insert an arbitrary number of invoice_items rows,
// one at a time, inside a transaction that's holding a connection checked
// out of a 10-connection pool (see invoicesRouter.post('/') below) for the
// entire loop -- tying up that connection for as long as it takes, and
// producing an arbitrarily large PDF on every later render of the same
// invoice. 200 is comfortably above any real invoice (the UI doesn't
// support entering anywhere near that many line items either) while
// keeping both the transaction and the rendered PDF bounded.
const MAX_INVOICE_ITEMS = 200;

// Real ISO 4217 codes this app actually supports billing in, not just "any
// 3 letters" (the previous `z.string().length(3)` happily accepted 'XXX',
// 'ZZZ', or a typo like 'AER'). mysql2's column is just CHAR(3), so nothing
// in the database itself would have caught that -- a bad code would have
// sat in invoices and silently broken the per-currency dashboard grouping
// and any future FX reporting.
const CURRENCY_CODES = ['AED', 'USD', 'EUR', 'GBP', 'SAR', 'QAR', 'KWD', 'BHD', 'OMR', 'EGP'] as const;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// z.string() alone accepts any string at all -- 'not-a-date', '2026-13-45',
// or '2026-02-30' (Feb 30th doesn't exist) all passed straight through to
// a MySQL DATE column. Depending on the connection's sql_mode that either
// throws a raw driver error back to the client (leaking internals) or gets
// silently coerced to '0000-00-00', which is worse: a request that looked
// like it succeeded with a nonsense date baked into a legal/financial
// document. Validate the string is well-formed AND a real calendar date
// (not just "numbers in the right shape") before it ever reaches SQL.
function isRealCalendarDate(s: string): boolean {
  if (!ISO_DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  // Date normalizes out-of-range components (e.g. month 13 rolls into the
  // next year, day 30 of a 28-day February rolls into March) instead of
  // rejecting them -- comparing the parts back out is what catches that.
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const dateSchema = z.string().refine(isRealCalendarDate, { message: 'Must be a real calendar date in YYYY-MM-DD format' });

const createSchema = z
  .object({
    clientId: z.number().int().positive(),
    issueDate: dateSchema,
    dueDate: dateSchema,
    currency: z.enum(CURRENCY_CODES).default('AED'),
    notes: z.string().max(5000).optional().or(z.literal('')),
    items: z
      .array(itemSchema)
      .min(1, 'An invoice needs at least one line item.')
      .max(MAX_INVOICE_ITEMS, `An invoice can have at most ${MAX_INVOICE_ITEMS} line items.`),
  })
  // ISO YYYY-MM-DD strings compare correctly as plain strings, so this
  // doesn't need to parse them into Dates. Previously nothing enforced
  // this at all -- an invoice due before it was issued would be created
  // without complaint, then rendered into a PDF that way.
  .refine((data) => data.dueDate >= data.issueDate, {
    message: 'dueDate must be on or after issueDate',
    path: ['dueDate'],
  });

async function assertClientBelongsToTenant(tenantId: number, clientId: number) {
  const [rows] = await pool.query<any[]>('SELECT id FROM clients WHERE id = ? AND tenant_id = ? LIMIT 1', [clientId, tenantId]);
  return Array.isArray(rows) && rows.length > 0;
}

invoicesRouter.get('/', asyncHandler(async (req, res) => {
  const { tenantId } = req.auth!;
  await markOverdueForTenant(tenantId);
  const [rows] = await pool.query(
    `SELECT i.*, c.name AS client_name,
       ROUND(COALESCE((SELECT SUM(quantity * unit_price) FROM invoice_items WHERE invoice_id = i.id), 0), 2) AS total
     FROM invoices i JOIN clients c ON c.id = i.client_id
     WHERE i.tenant_id = ? ORDER BY i.created_at DESC`,
    [tenantId],
  );
  res.json(rows);
}));

invoicesRouter.get('/:id', asyncHandler(async (req, res) => {
  const { tenantId } = req.auth!;
  const id = Number(req.params.id);
  // A non-numeric id (e.g. a typo'd path, or a client bug) previously
  // reached a raw SQL query as NaN, producing a MySQL "Unknown column
  // 'NaN' in WHERE" driver error instead of a normal 404/400. With no
  // async-error wrapper that was actually an unhandled promise rejection
  // that crashed the whole process (see asyncHandler.ts) -- now it's at
  // least caught, but it should never have reached SQL as a type error in
  // the first place, so reject it with a proper 400 up front.
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid invoice id.' });
  await markOverdueForTenant(tenantId);
  const [invoiceRows] = await pool.query<any[]>(
    `SELECT i.*, c.name AS client_name, c.email AS client_email
     FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = ? AND i.tenant_id = ? LIMIT 1`,
    [id, tenantId],
  );
  const invoice = Array.isArray(invoiceRows) ? invoiceRows[0] : undefined;
  if (!invoice) return res.status(404).json({ error: 'Invoice not found.' });

  const [items] = await pool.query('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order', [id]);
  res.json({ ...invoice, items });
}));

invoicesRouter.post('/', asyncHandler(async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { tenantId, userId } = req.auth!;
  const { clientId, issueDate, dueDate, currency, notes, items } = parsed.data;

  if (!(await assertClientBelongsToTenant(tenantId, clientId))) {
    return res.status(404).json({ error: 'Client not found.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const number = await nextInvoiceNumber(conn, tenantId);
    const [invoiceResult] = await conn.query<any>(
      'INSERT INTO invoices (tenant_id, client_id, number, status, issue_date, due_date, currency, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [tenantId, clientId, number, 'draft', issueDate, dueDate, currency, notes || null],
    );
    const invoiceId = invoiceResult.insertId;
    for (const [index, item] of items.entries()) {
      await conn.query(
        'INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, sort_order) VALUES (?, ?, ?, ?, ?)',
        [invoiceId, item.description, item.quantity, item.unitPrice, index],
      );
    }
    // Logged with `conn` (the transaction's own connection), not the pool:
    // see the comment on logActivity for why using the pool here is a real
    // deadlock risk, not just a style preference.
    await logActivity(tenantId, userId, 'invoice.created', 'invoice', invoiceId, number, conn);
    await conn.commit();
    res.status(201).json({ id: invoiceId, number });
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}));

const statusSchema = z.object({ status: z.enum(['draft', 'sent', 'paid', 'overdue', 'void']) });

const VALID_TRANSITIONS: Record<string, string[]> = {
  draft: ['sent', 'void'],
  sent: ['paid', 'overdue', 'void'],
  overdue: ['paid', 'void'],
  paid: [],
  void: [],
};

invoicesRouter.patch('/:id/status', asyncHandler(async (req, res) => {
  const parsed = statusSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid status.' });
  const { tenantId, userId } = req.auth!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid invoice id.' });

  await markOverdueForTenant(tenantId);
  const [rows] = await pool.query<any[]>('SELECT status FROM invoices WHERE id = ? AND tenant_id = ? LIMIT 1', [id, tenantId]);
  const invoice = Array.isArray(rows) ? rows[0] : undefined;
  if (!invoice) return res.status(404).json({ error: 'Invoice not found.' });

  const allowed = VALID_TRANSITIONS[invoice.status] ?? [];
  if (!allowed.includes(parsed.data.status)) {
    return res.status(409).json({ error: `Cannot move an invoice from ${invoice.status} to ${parsed.data.status}.` });
  }

  await pool.query('UPDATE invoices SET status = ? WHERE id = ? AND tenant_id = ?', [parsed.data.status, id, tenantId]);
  await logActivity(tenantId, userId, 'invoice.status_changed', 'invoice', id, `${invoice.status} -> ${parsed.data.status}`);
  res.json({ ok: true });
}));

invoicesRouter.get('/:id/pdf', asyncHandler(async (req, res) => {
  const { tenantId } = req.auth!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid invoice id.' });
  const [invoiceRows] = await pool.query<any[]>(
    `SELECT i.*, c.name AS client_name, c.email AS client_email, t.name AS tenant_name
     FROM invoices i JOIN clients c ON c.id = i.client_id JOIN tenants t ON t.id = i.tenant_id
     WHERE i.id = ? AND i.tenant_id = ? LIMIT 1`,
    [id, tenantId],
  );
  const invoice = Array.isArray(invoiceRows) ? invoiceRows[0] : undefined;
  if (!invoice) return res.status(404).json({ error: 'Invoice not found.' });
  const [items] = await pool.query<any[]>('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order', [id]);

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${invoice.number}.pdf"`);
  renderInvoicePdf(invoice, items as any[]).pipe(res);
}));
