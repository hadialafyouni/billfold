import { describe, it, expect, vi, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';

/** Regression tests for the review finding: /health used to return
 * {ok:true} unconditionally, with no check of anything, so an orchestrator
 * could see "healthy" while the database was completely unreachable. */
const app = createApp();

describe('/health', () => {
  it('reports healthy (200) when the database is reachable', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, database: 'up' });
  });

  it('reports unhealthy (503) when the database is unreachable', async () => {
    // Simulate a real outage -- the pool itself throws, not a mock of the
    // route logic -- and confirm the route surfaces that honestly rather
    // than swallowing it.
    const spy = vi.spyOn(pool, 'query').mockRejectedValueOnce(new Error('simulated DB outage'));
    const res = await request(app).get('/health');
    spy.mockRestore();

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ ok: false, database: 'down' });
  });

  it('recovers to healthy immediately once the database is reachable again (no caching/sticky failure)', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

afterAll(async () => {
  await pool.end();
});
