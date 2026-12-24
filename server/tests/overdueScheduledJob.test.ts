import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';
import { pool } from '../src/db/pool.js';

const app = createApp();
const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * markOverdueForTenant (tested in overdueInvoices.test.ts) only runs
 * lazily, scoped to whichever tenant happens to make a request. A tenant
 * that never opens Billfold again would never get that self-heal. This
 * tests the OTHER half of "automatically handle overdue invoices": a true
 * background job, runnable by an external scheduler, that sweeps every
 * tenant at once with no HTTP request involved at all -- invoked here
 * exactly as cron would invoke it, as a real child process running the
 * actual npm script, not by calling the service function directly in
 * process.
 */
describe('scheduled overdue-invoice job (npm run overdue:check)', () => {
  let tokenA: string;
  let clientAId: number;
  let tokenB: string;
  let clientBId: number;

  beforeAll(async () => {
    await resetDatabase();
    const signupA = await request(app).post('/api/auth/signup').send({
      businessName: 'Sweep Co A', name: 'Owner', email: 'owner@sweepa.test', password: 'password123',
    });
    tokenA = signupA.body.token;
    const clientA = await request(app).post('/api/clients').set('Authorization', `Bearer ${tokenA}`).send({ name: 'Client A' });
    clientAId = clientA.body.id;

    const signupB = await request(app).post('/api/auth/signup').send({
      businessName: 'Sweep Co B', name: 'Owner', email: 'owner@sweepb.test', password: 'password123',
    });
    tokenB = signupB.body.token;
    const clientB = await request(app).post('/api/clients').set('Authorization', `Bearer ${tokenB}`).send({ name: 'Client B' });
    clientBId = clientB.body.id;
  });

  async function createSentInvoiceDueOn(token: string, clientId: number, issueDate: string, dueDate: string) {
    const create = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate, dueDate, currency: 'AED',
      items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
    });
    await request(app).patch(`/api/invoices/${create.body.id}/status`).set('Authorization', `Bearer ${token}`).send({ status: 'sent' });
    return create.body.id as number;
  }

  it('flips overdue invoices across multiple tenants at once, with no request from either tenant', async () => {
    const idA = await createSentInvoiceDueOn(tokenA, clientAId, '2020-01-01', '2020-01-15');
    const idB = await createSentInvoiceDueOn(tokenB, clientBId, '2020-02-01', '2020-02-15');

    // Confirm both are still 'sent' in the database -- nothing has read
    // them through the API since creation, so the lazy per-read self-heal
    // has had no chance to run at all.
    const [[beforeA]] = await pool.query<any[]>('SELECT status FROM invoices WHERE id = ?', [idA]);
    const [[beforeB]] = await pool.query<any[]>('SELECT status FROM invoices WHERE id = ?', [idB]);
    expect(beforeA.status).toBe('sent');
    expect(beforeB.status).toBe('sent');

    // The actual scheduled job, run exactly as cron would run it: a real
    // child process, the real npm script, no shortcuts.
    const output = execFileSync('npm', ['run', '--silent', 'overdue:check'], { cwd: serverDir }).toString();
    expect(output).toContain('Marked 2 invoice(s) as overdue.');

    const [[afterA]] = await pool.query<any[]>('SELECT status FROM invoices WHERE id = ?', [idA]);
    const [[afterB]] = await pool.query<any[]>('SELECT status FROM invoices WHERE id = ?', [idB]);
    expect(afterA.status).toBe('overdue');
    expect(afterB.status).toBe('overdue');
  });

  it('reports nothing to do on a clean run', () => {
    const output = execFileSync('npm', ['run', '--silent', 'overdue:check'], { cwd: serverDir }).toString();
    expect(output).toContain('No invoices to mark overdue.');
  });
});
