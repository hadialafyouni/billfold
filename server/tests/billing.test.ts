import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';
import { pool } from '../src/db/pool.js';
import { hashPassword } from '../src/utils/auth.js';

const app = createApp();

describe('billing access control', () => {
  let ownerToken: string;
  let memberToken: string;

  beforeAll(async () => {
    await resetDatabase();
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Billing Co', name: 'Owner', email: 'owner@billingco.test', password: 'password123',
    });
    ownerToken = signup.body.token;
    const tenantId = signup.body.tenant.id;

    const passwordHash = await hashPassword('password123');
    await pool.query('INSERT INTO users (tenant_id, email, password_hash, name, role) VALUES (?, ?, ?, ?, ?)', [
      tenantId, 'member@billingco.test', passwordHash, 'Team Member', 'member',
    ]);
    const login = await request(app).post('/api/auth/login').send({ email: 'member@billingco.test', password: 'password123' });
    memberToken = login.body.token;
  });

  it('a new tenant starts on the free plan', async () => {
    const res = await request(app).get('/api/billing/status').set('Authorization', `Bearer ${ownerToken}`);
    expect(res.status).toBe(200);
    expect(res.body.plan).toBe('free');
  });

  it('a member cannot start checkout', async () => {
    const res = await request(app).post('/api/billing/checkout').set('Authorization', `Bearer ${memberToken}`);
    expect(res.status).toBe(403);
  });

  it('an owner gets a 503 (not a crash) when Stripe is not configured', async () => {
    const res = await request(app).post('/api/billing/checkout').set('Authorization', `Bearer ${ownerToken}`);
    expect(res.status).toBe(503);
  });

  it('a member can still read tenant data', async () => {
    const res = await request(app).get('/api/clients').set('Authorization', `Bearer ${memberToken}`);
    expect(res.status).toBe(200);
  });
});
