import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';

const app = createApp();

describe('auth', () => {
  beforeAll(async () => {
    await resetDatabase();
  });

  it('signs up a new tenant and owner', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      businessName: 'Acme Studio',
      name: 'Hadi',
      email: 'hadi@acme.test',
      password: 'password123',
    });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.role).toBe('owner');
    expect(res.body.tenant.plan).toBe('free');
  });

  it('rejects a second signup with the same email', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      businessName: 'Acme Studio',
      name: 'Hadi',
      email: 'hadi@acme.test',
      password: 'password123',
    });
    expect(res.status).toBe(409);
  });

  it('rejects a weak password at signup', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      businessName: 'Weak Co',
      name: 'Someone',
      email: 'weak@example.test',
      password: 'short',
    });
    expect(res.status).toBe(400);
  });

  it('logs in with correct credentials', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'hadi@acme.test', password: 'password123' });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
  });

  it('rejects an incorrect password', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'hadi@acme.test', password: 'wrong-password' });
    expect(res.status).toBe(401);
  });

  it('rejects a login for an email that does not exist', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'nobody@example.test', password: 'password123' });
    expect(res.status).toBe(401);
  });

  it('rejects requests to protected routes with no token', async () => {
    const res = await request(app).get('/api/clients');
    expect(res.status).toBe(401);
  });

  it('rejects requests to protected routes with a garbage token', async () => {
    const res = await request(app).get('/api/clients').set('Authorization', 'Bearer not-a-real-token');
    expect(res.status).toBe(401);
  });
});
