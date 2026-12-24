import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { logActivity } from '../services/activity.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

export const clientsRouter = Router();
clientsRouter.use(requireAuth);

const clientSchema = z.object({
  name: z.string().min(1, 'Name is required.').max(160),
  email: z.string().email('Enter a valid email address.').max(190).optional().or(z.literal('')),
  phone: z.string().max(40).optional().or(z.literal('')),
  company: z.string().max(160).optional().or(z.literal('')),
  notes: z.string().max(5000).optional().or(z.literal('')),
});

clientsRouter.get('/', asyncHandler(async (req, res) => {
  const { tenantId } = req.auth!;
  const [rows] = await pool.query(
    `SELECT c.*, COUNT(i.id) AS invoice_count
     FROM clients c LEFT JOIN invoices i ON i.client_id = c.id AND i.tenant_id = c.tenant_id
     WHERE c.tenant_id = ? GROUP BY c.id ORDER BY c.created_at DESC`,
    [tenantId],
  );
  res.json(rows);
}));

clientsRouter.get('/:id', asyncHandler(async (req, res) => {
  const { tenantId } = req.auth!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid client id.' });
  const [rows] = await pool.query<any[]>('SELECT * FROM clients WHERE id = ? AND tenant_id = ? LIMIT 1', [id, tenantId]);
  const client = Array.isArray(rows) ? rows[0] : undefined;
  if (!client) return res.status(404).json({ error: 'Client not found.' });
  res.json(client);
}));

clientsRouter.post('/', asyncHandler(async (req, res) => {
  const parsed = clientSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { tenantId, userId } = req.auth!;
  const { name, email, phone, company, notes } = parsed.data;
  const [result] = await pool.query<any>(
    'INSERT INTO clients (tenant_id, name, email, phone, company, notes) VALUES (?, ?, ?, ?, ?, ?)',
    [tenantId, name, email || null, phone || null, company || null, notes || null],
  );
  await logActivity(tenantId, userId, 'client.created', 'client', result.insertId, name);
  res.status(201).json({ id: result.insertId });
}));

clientsRouter.put('/:id', asyncHandler(async (req, res) => {
  const parsed = clientSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { tenantId, userId } = req.auth!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid client id.' });

  const fields = Object.entries(parsed.data).filter(([, v]) => v !== undefined);
  if (fields.length === 0) return res.status(400).json({ error: 'Nothing to update.' });

  const setClause = fields.map(([k]) => `${k} = ?`).join(', ');
  const values = fields.map(([, v]) => (v === '' ? null : v));
  const [result] = await pool.query<any>(`UPDATE clients SET ${setClause} WHERE id = ? AND tenant_id = ?`, [...values, id, tenantId]);
  if (result.affectedRows === 0) return res.status(404).json({ error: 'Client not found.' });
  await logActivity(tenantId, userId, 'client.updated', 'client', id, Object.keys(parsed.data).join(', '));
  res.json({ ok: true });
}));

clientsRouter.delete('/:id', asyncHandler(async (req, res) => {
  const { tenantId, userId } = req.auth!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid client id.' });
  const [result] = await pool.query<any>('DELETE FROM clients WHERE id = ? AND tenant_id = ?', [id, tenantId]);
  if (result.affectedRows === 0) return res.status(404).json({ error: 'Client not found.' });
  await logActivity(tenantId, userId, 'client.deleted', 'client', id, '');
  res.json({ ok: true });
}));
