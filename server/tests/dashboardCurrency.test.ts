import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';

const app = createApp();

/** Regression test for a real bug: the dashboard used to SUM(quantity *
 * unit_price) across ALL of a tenant's paid invoices regardless of
 * currency, so a tenant with one AED 1,000 invoice and one USD 1,000
 * invoice would see "2,000" with no unit -- silently wrong, not just
 * poorly labeled. */
describe('dashboard currency handling', () => {
  let token: string;

  beforeAll(async () => {
    await resetDatabase();
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Multi Currency Co', name: 'Owner', email: 'owner@multicurrency.test', password: 'password123',
    });
    token = signup.body.token;
  });

  async function payInvoice(clientName: string, currency: string, amount: number) {
    const client = await request(app).post('/api/clients').set('Authorization', `Bearer ${token}`).send({ name: clientName });
    const invoice = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId: client.body.id, issueDate: '2026-01-01', dueDate: '2026-02-01', currency,
      items: [{ description: 'Work', quantity: 1, unitPrice: amount }],
    });
    await request(app).patch(`/api/invoices/${invoice.body.id}/status`).set('Authorization', `Bearer ${token}`).send({ status: 'sent' });
    await request(app).patch(`/api/invoices/${invoice.body.id}/status`).set('Authorization', `Bearer ${token}`).send({ status: 'paid' });
  }

  it('reports revenue separately per currency instead of summing them together', async () => {
    await payInvoice('AED Client', 'AED', 1000);
    await payInvoice('USD Client', 'USD', 1000);

    const stats = await request(app).get('/api/dashboard/stats').set('Authorization', `Bearer ${token}`);
    expect(stats.status).toBe(200);

    const byCurrency: Record<string, string> = {};
    for (const row of stats.body.revenueByCurrency) byCurrency[row.currency] = row.revenue;

    expect(byCurrency.AED).toBe('1000.00');
    expect(byCurrency.USD).toBe('1000.00');
    // The old behavior would have produced a single combined figure of
    // 2000 with no currency breakdown at all -- assert that never happens.
    expect(stats.body.revenueByCurrency.length).toBe(2);
    expect(stats.body.revenue).toBeUndefined();
  });

  it('reports a single currency as a single row, not an unnecessary array of one with mixed-up totals', async () => {
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Single Currency Co', name: 'Owner', email: 'owner@singlecurrency.test', password: 'password123',
    });
    const soloToken = signup.body.token;
    const client = await request(app).post('/api/clients').set('Authorization', `Bearer ${soloToken}`).send({ name: 'Client' });
    const invoice = await request(app).post('/api/invoices').set('Authorization', `Bearer ${soloToken}`).send({
      clientId: client.body.id, issueDate: '2026-01-01', dueDate: '2026-02-01', currency: 'AED',
      items: [{ description: 'Work', quantity: 1, unitPrice: 500 }],
    });
    await request(app).patch(`/api/invoices/${invoice.body.id}/status`).set('Authorization', `Bearer ${soloToken}`).send({ status: 'sent' });
    await request(app).patch(`/api/invoices/${invoice.body.id}/status`).set('Authorization', `Bearer ${soloToken}`).send({ status: 'paid' });

    const stats = await request(app).get('/api/dashboard/stats').set('Authorization', `Bearer ${soloToken}`);
    expect(stats.body.revenueByCurrency).toEqual([{ currency: 'AED', revenue: '500.00' }]);
  });
});
