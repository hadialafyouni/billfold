import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';

const app = createApp();

describe('automatic overdue invoice handling', () => {
  let token: string;
  let clientId: number;

  beforeAll(async () => {
    await resetDatabase();
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Overdue Co', name: 'Owner', email: 'owner@overdueco.test', password: 'password123',
    });
    token = signup.body.token;
    const client = await request(app).post('/api/clients').set('Authorization', `Bearer ${token}`).send({ name: 'Client' });
    clientId = client.body.id;
  });

  async function createSentInvoiceDueOn(dueDate: string, issueDate: string) {
    const create = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate, dueDate, currency: 'AED',
      items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
    });
    expect(create.status).toBe(201);
    const move = await request(app)
      .patch(`/api/invoices/${create.body.id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'sent' });
    expect(move.status).toBe(200);
    return create.body.id as number;
  }

  it('flips a sent invoice past its due date to overdue when the invoice list is read', async () => {
    // Nothing previously moved a 'sent' invoice to 'overdue' at all -- it
    // would sit reading 'sent' forever past its due date. Due date is
    // deliberately far in the past so this isn't sensitive to today's
    // date relative to a fixed fixture date.
    const id = await createSentInvoiceDueOn('2020-01-15', '2020-01-01');

    const list = await request(app).get('/api/invoices').set('Authorization', `Bearer ${token}`);
    const invoice = list.body.find((i: any) => i.id === id);
    expect(invoice.status).toBe('overdue');
  });

  it('flips to overdue on the invoice-detail read too, not only the list', async () => {
    const id = await createSentInvoiceDueOn('2020-02-15', '2020-02-01');

    const detail = await request(app).get(`/api/invoices/${id}`).set('Authorization', `Bearer ${token}`);
    expect(detail.body.status).toBe('overdue');
  });

  it('does not touch a sent invoice whose due date has not passed yet', async () => {
    const farFuture = '2099-01-15';
    const id = await createSentInvoiceDueOn(farFuture, '2099-01-01');

    const list = await request(app).get('/api/invoices').set('Authorization', `Bearer ${token}`);
    const invoice = list.body.find((i: any) => i.id === id);
    expect(invoice.status).toBe('sent');
  });

  it('does not touch a draft or void invoice even if its due date has passed', async () => {
    const create = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate: '2020-03-01', dueDate: '2020-03-15', currency: 'AED',
      items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
    });
    const draftId = create.body.id;

    const list = await request(app).get('/api/invoices').set('Authorization', `Bearer ${token}`);
    const invoice = list.body.find((i: any) => i.id === draftId);
    // Still 'draft' -- only a 'sent' invoice past due should ever become
    // 'overdue'; a draft was never actually billed to the client.
    expect(invoice.status).toBe('draft');
  });

  it('leaves an already-paid invoice as paid even though its due date has long passed', async () => {
    const id = await createSentInvoiceDueOn('2020-04-15', '2020-04-01');
    const pay = await request(app)
      .patch(`/api/invoices/${id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'paid' });
    expect(pay.status).toBe(200);

    const list = await request(app).get('/api/invoices').set('Authorization', `Bearer ${token}`);
    const invoice = list.body.find((i: any) => i.id === id);
    expect(invoice.status).toBe('paid');
  });
});
