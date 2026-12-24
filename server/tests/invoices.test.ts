import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';

const app = createApp();

describe('invoices', () => {
  let token: string;
  let clientId: number;

  beforeAll(async () => {
    await resetDatabase();
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Invoice Co', name: 'Owner', email: 'owner@invoiceco.test', password: 'password123',
    });
    token = signup.body.token;
    const client = await request(app).post('/api/clients').set('Authorization', `Bearer ${token}`).send({ name: 'Nova Retail', email: 'ap@nova.test' });
    clientId = client.body.id;
  });

  it('rejects an invoice with no line items', async () => {
    const res = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate: '2026-01-01', dueDate: '2026-02-01', currency: 'USD', items: [],
    });
    expect(res.status).toBe(400);
  });

  it('rejects an invoice for a client id that does not exist', async () => {
    const res = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId: 999999, issueDate: '2026-01-01', dueDate: '2026-02-01', currency: 'USD',
      items: [{ description: 'Work', quantity: 1, unitPrice: 10 }],
    });
    expect(res.status).toBe(404);
  });

  it('creates an invoice and computes the correct total', async () => {
    const create = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate: '2026-01-01', dueDate: '2026-02-01', currency: 'USD',
      items: [{ description: 'Website', quantity: 1, unitPrice: 1500 }, { description: 'Hosting', quantity: 3, unitPrice: 20 }],
    });
    expect(create.status).toBe(201);
    expect(create.body.number).toBe('INV-0001');

    const list = await request(app).get('/api/invoices').set('Authorization', `Bearer ${token}`);
    const invoice = list.body.find((i: any) => i.id === create.body.id);
    expect(Number(invoice.total)).toBe(1560);
    expect(invoice.status).toBe('draft');
  });

  it('assigns sequential invoice numbers per tenant', async () => {
    const second = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate: '2026-01-01', dueDate: '2026-02-01', currency: 'USD',
      items: [{ description: 'Extra work', quantity: 1, unitPrice: 50 }],
    });
    expect(second.body.number).toBe('INV-0002');
  });

  it('only allows valid status transitions', async () => {
    const create = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate: '2026-01-01', dueDate: '2026-02-01', currency: 'USD',
      items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
    });
    const id = create.body.id;

    const skipToPaid = await request(app).patch(`/api/invoices/${id}/status`).set('Authorization', `Bearer ${token}`).send({ status: 'paid' });
    expect(skipToPaid.status).toBe(409);

    const toSent = await request(app).patch(`/api/invoices/${id}/status`).set('Authorization', `Bearer ${token}`).send({ status: 'sent' });
    expect(toSent.status).toBe(200);

    const toPaid = await request(app).patch(`/api/invoices/${id}/status`).set('Authorization', `Bearer ${token}`).send({ status: 'paid' });
    expect(toPaid.status).toBe(200);

    const backToSent = await request(app).patch(`/api/invoices/${id}/status`).set('Authorization', `Bearer ${token}`).send({ status: 'sent' });
    expect(backToSent.status).toBe(409);
  });

  it('rejects an invalid status value', async () => {
    const create = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate: '2026-01-01', dueDate: '2026-02-01', currency: 'USD',
      items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
    });
    const res = await request(app).patch(`/api/invoices/${create.body.id}/status`).set('Authorization', `Bearer ${token}`).send({ status: 'cancelled' });
    expect(res.status).toBe(400);
  });

  it('generates a downloadable PDF for an invoice', async () => {
    const create = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate: '2026-01-01', dueDate: '2026-02-01', currency: 'USD',
      items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
    });
    const res = await request(app).get(`/api/invoices/${create.body.id}/pdf`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.body.length).toBeGreaterThan(100);
  });
});
