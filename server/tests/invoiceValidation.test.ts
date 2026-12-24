import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';

const app = createApp();

describe('invoice input validation', () => {
  let token: string;
  let clientId: number;

  beforeAll(async () => {
    await resetDatabase();
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Validation Co', name: 'Owner', email: 'owner@validation.test', password: 'password123',
    });
    token = signup.body.token;
    const client = await request(app).post('/api/clients').set('Authorization', `Bearer ${token}`).send({ name: 'Client' });
    clientId = client.body.id;
  });

  const base = { clientId: 0, items: [{ description: 'Work', quantity: 1, unitPrice: 100 }] };
  const create = (overrides: Record<string, unknown>) =>
    request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({ ...base, clientId, ...overrides });

  it('rejects a calendar date that does not exist (Feb 30th)', async () => {
    // Prior to the fix, z.string() accepted this and it reached SQL as-is.
    const res = await create({ issueDate: '2026-02-30', dueDate: '2026-03-01', currency: 'USD' });
    expect(res.status).toBe(400);
  });

  it('rejects an out-of-range month', async () => {
    const res = await create({ issueDate: '2026-13-01', dueDate: '2026-13-05', currency: 'USD' });
    expect(res.status).toBe(400);
  });

  it('rejects a non-date string', async () => {
    const res = await create({ issueDate: 'not-a-date', dueDate: '2026-03-01', currency: 'USD' });
    expect(res.status).toBe(400);
  });

  it('rejects a due date before the issue date', async () => {
    const res = await create({ issueDate: '2026-06-15', dueDate: '2026-06-01', currency: 'USD' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/dueDate/i);
  });

  it('accepts a due date equal to the issue date', async () => {
    const res = await create({ issueDate: '2026-06-15', dueDate: '2026-06-15', currency: 'USD' });
    expect(res.status).toBe(201);
  });

  it('rejects a currency code that is not a real, supported currency', async () => {
    // Prior to the fix, z.string().length(3) accepted any 3 characters.
    const res = await create({ issueDate: '2026-06-15', dueDate: '2026-06-20', currency: 'XXX' });
    expect(res.status).toBe(400);
  });

  it('accepts a supported currency code', async () => {
    const res = await create({ issueDate: '2026-06-15', dueDate: '2026-06-20', currency: 'SAR' });
    expect(res.status).toBe(201);
    const detail = await request(app).get(`/api/invoices/${res.body.id}`).set('Authorization', `Bearer ${token}`);
    expect(detail.body.currency).toBe('SAR');
  });

  // Regression tests for the review finding: items had no upper bound at
  // all, so a single request could ask for an arbitrary number of
  // invoice_items rows inserted one at a time inside a held transaction.
  function itemsOfLength(n: number) {
    return Array.from({ length: n }, (_, i) => ({ description: `Item ${i}`, quantity: 1, unitPrice: 1 }));
  }

  it('accepts exactly the maximum number of line items (200)', async () => {
    const res = await create({ issueDate: '2026-06-15', dueDate: '2026-06-20', currency: 'USD', items: itemsOfLength(200) });
    expect(res.status).toBe(201);
    const detail = await request(app).get(`/api/invoices/${res.body.id}`).set('Authorization', `Bearer ${token}`);
    expect(detail.body.items.length).toBe(200);
  });

  it('rejects one more than the maximum number of line items (201) with a clean 400, not a DB error', async () => {
    const res = await create({ issueDate: '2026-06-15', dueDate: '2026-06-20', currency: 'USD', items: itemsOfLength(201) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at most 200 line items/i);
  });

  it('rejects a wildly oversized items array the same way, not with a timeout or crash', async () => {
    // 1000 items (comfortably under Express's own request-body size limit,
    // so this exercises the Zod .max() check itself, not body-parser's
    // separate size cutoff -- see the body-too-large test below for that).
    const res = await create({ issueDate: '2026-06-15', dueDate: '2026-06-20', currency: 'USD', items: itemsOfLength(1000) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at most 200 line items/i);
  });

  it('rejects a request body too large to parse with a clean 413, not a generic 500', async () => {
    // A large enough items array hits Express's own body-size limit before
    // Zod ever runs. That's a different layer (body-parser, not this
    // schema), but it should still fail cleanly rather than falling
    // through to the generic "Something went wrong" 500.
    const res = await create({
      issueDate: '2026-06-15', dueDate: '2026-06-20', currency: 'USD',
      items: Array.from({ length: 5000 }, (_, i) => ({ description: `Item number ${i} with some extra padding text`, quantity: 1, unitPrice: 1 })),
    });
    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/too large/i);
  });

  it('still rejects zero line items (pre-existing minimum, unaffected by the new maximum)', async () => {
    const res = await create({ issueDate: '2026-06-15', dueDate: '2026-06-20', currency: 'USD', items: [] });
    expect(res.status).toBe(400);
  });
});
