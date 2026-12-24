import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';

const app = createApp();

/** Regression test for a real race condition: invoice numbering used to be
 * `SELECT COUNT(*) FROM invoices WHERE tenant_id = ?` followed by an
 * INSERT — two requests racing could both read the same count and both try
 * to use the same number. This fires many invoice-creation requests at the
 * same tenant concurrently and checks that every single one succeeds (no
 * dropped/failed requests from a uniqueness collision) with strictly
 * sequential, non-duplicate numbers. */
describe('invoice numbering under concurrency', () => {
  let token: string;
  let clientId: number;

  beforeAll(async () => {
    await resetDatabase();
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Concurrency Co', name: 'Owner', email: 'owner@concurrency.test', password: 'password123',
    });
    token = signup.body.token;
    const client = await request(app).post('/api/clients').set('Authorization', `Bearer ${token}`).send({ name: 'Client' });
    clientId = client.body.id;
  });

  it('issues a unique, sequential number to every one of 20 simultaneous invoice creations', async () => {
    const CONCURRENCY = 20;
    const makeInvoice = () =>
      request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
        clientId,
        issueDate: '2026-01-01',
        dueDate: '2026-02-01',
        currency: 'AED',
        items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
      });

    const results = await Promise.all(Array.from({ length: CONCURRENCY }, makeInvoice));

    // Every single request must have succeeded -- none should have failed
    // with a 500 from a uniqueness-constraint collision.
    for (const res of results) {
      expect(res.status).toBe(201);
    }

    const numbers = results.map((r) => r.body.number);
    const uniqueNumbers = new Set(numbers);
    expect(uniqueNumbers.size).toBe(CONCURRENCY);

    const sorted = [...numbers].sort();
    const expected = Array.from({ length: CONCURRENCY }, (_, i) => `INV-${String(i + 1).padStart(4, '0')}`).sort();
    expect(sorted).toEqual(expected);
  });
});
