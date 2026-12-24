import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';

/**
 * Regression test for the most severe bug found in this audit: Express 4
 * does not forward a rejected promise from an `async (req, res) => {}`
 * route handler to the error-handling middleware. Before asyncHandler was
 * introduced, a single malformed request (e.g. a non-numeric id in a path
 * param -- trivially reachable, with no special privilege, by any
 * authenticated client) threw a MySQL driver error that became an
 * unhandled promise rejection and crashed the ENTIRE Node process under
 * Node's default --unhandled-rejections=throw -- not just failing that one
 * request, but taking down every tenant's connections with it.
 *
 * If that regression reappears, this test doesn't just fail an assertion:
 * the unhandled rejection crashes this very test worker process, which
 * vitest reports as a hard failure of the run, not a soft assertion
 * mismatch -- which is the right level of alarm for this class of bug.
 */
const app = createApp();

describe('async route errors do not crash the process', () => {
  let token: string;

  beforeAll(async () => {
    await resetDatabase();
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Resilience Co', name: 'Owner', email: 'owner@resilience.test', password: 'password123',
    });
    token = signup.body.token;
  });

  it('returns a clean 400 for a malformed invoice id instead of crashing', async () => {
    const res = await request(app).get('/api/invoices/not-a-number').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });

  it('returns a clean 400 for a malformed client id instead of crashing', async () => {
    const res = await request(app).get('/api/clients/not-a-number').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });

  it('the server is still alive and able to serve an unrelated request afterward', async () => {
    // Fire several malformed requests in a row first -- if any one of them
    // had crashed the process, there would be nothing left to answer this.
    await request(app).get('/api/invoices/not-a-number').set('Authorization', `Bearer ${token}`);
    await request(app).get('/api/invoices/also-not-a-number').set('Authorization', `Bearer ${token}`);
    await request(app).patch('/api/invoices/nope/status').set('Authorization', `Bearer ${token}`).send({ status: 'paid' });

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    const list = await request(app).get('/api/invoices').set('Authorization', `Bearer ${token}`);
    expect(list.status).toBe(200);
  });
});
