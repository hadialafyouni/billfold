import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';

const app = createApp();

/** The whole product's safety rests on one guarantee: a user from one
 * tenant can never read, modify, or even learn of the existence of another
 * tenant's data. These tests exercise that directly, across every
 * tenant-owned resource, rather than trusting that each route "probably"
 * scoped its query correctly. */
describe('tenant isolation', () => {
  let tokenA: string;
  let tokenB: string;
  let clientIdA: number;
  let invoiceIdA: number;

  beforeAll(async () => {
    await resetDatabase();

    const signupA = await request(app).post('/api/auth/signup').send({
      businessName: 'Tenant A', name: 'Alice', email: 'alice@a.test', password: 'password123',
    });
    tokenA = signupA.body.token;

    const signupB = await request(app).post('/api/auth/signup').send({
      businessName: 'Tenant B', name: 'Bob', email: 'bob@b.test', password: 'password123',
    });
    tokenB = signupB.body.token;

    const client = await request(app).post('/api/clients').set('Authorization', `Bearer ${tokenA}`).send({ name: 'A-only client' });
    clientIdA = client.body.id;

    const invoice = await request(app).post('/api/invoices').set('Authorization', `Bearer ${tokenA}`).send({
      clientId: clientIdA,
      issueDate: '2026-01-01',
      dueDate: '2026-02-01',
      currency: 'USD',
      items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
    });
    invoiceIdA = invoice.body.id;
  });

  it("tenant B cannot read tenant A's client by id", async () => {
    const res = await request(app).get(`/api/clients/${clientIdA}`).set('Authorization', `Bearer ${tokenB}`);
    expect(res.status).toBe(404);
  });

  it("tenant B's client list does not include tenant A's client", async () => {
    const res = await request(app).get('/api/clients').set('Authorization', `Bearer ${tokenB}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it("tenant B cannot update tenant A's client", async () => {
    const res = await request(app).put(`/api/clients/${clientIdA}`).set('Authorization', `Bearer ${tokenB}`).send({ name: 'Hijacked' });
    expect(res.status).toBe(404);
  });

  it("tenant B cannot delete tenant A's client", async () => {
    const res = await request(app).delete(`/api/clients/${clientIdA}`).set('Authorization', `Bearer ${tokenB}`);
    expect(res.status).toBe(404);
  });

  it("tenant B cannot read tenant A's invoice", async () => {
    const res = await request(app).get(`/api/invoices/${invoiceIdA}`).set('Authorization', `Bearer ${tokenB}`);
    expect(res.status).toBe(404);
  });

  it("tenant B cannot download tenant A's invoice PDF", async () => {
    const res = await request(app).get(`/api/invoices/${invoiceIdA}/pdf`).set('Authorization', `Bearer ${tokenB}`);
    expect(res.status).toBe(404);
  });

  it("tenant B cannot change the status of tenant A's invoice", async () => {
    const res = await request(app).patch(`/api/invoices/${invoiceIdA}/status`).set('Authorization', `Bearer ${tokenB}`).send({ status: 'sent' });
    expect(res.status).toBe(404);
  });

  it("tenant B cannot create an invoice against tenant A's client", async () => {
    const res = await request(app).post('/api/invoices').set('Authorization', `Bearer ${tokenB}`).send({
      clientId: clientIdA,
      issueDate: '2026-01-01',
      dueDate: '2026-02-01',
      currency: 'USD',
      items: [{ description: 'Sneaky', quantity: 1, unitPrice: 1 }],
    });
    expect(res.status).toBe(404);
  });

  it("tenant A's own dashboard stats are unaffected by tenant B", async () => {
    const res = await request(app).get('/api/dashboard/stats').set('Authorization', `Bearer ${tokenA}`);
    expect(res.status).toBe(200);
    expect(res.body.clientCount).toBe(1);
  });
});
