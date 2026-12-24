import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';

// Every other test file relies on tests/env.setup.ts raising
// AUTH_RATE_LIMIT_MAX so the shared-process test suite doesn't trip over
// its own cumulative request count (see that file's comment). This file is
// the exception: it exists specifically to prove the limiter itself works,
// so it overrides the limit back down to something a single test can
// actually exceed, then imports the app via a dynamic import (NOT a static
// one) so this module's own env var assignment -- an ordinary statement --
// runs before src/app.js (and the rate limiter it constructs at module
// load) is evaluated. A static `import { createApp } from '../src/app.js'`
// at the top of this file would NOT work for that: static imports are
// evaluated before any of this file's own top-level statements, env var
// assignment included, so the limiter would already be built with
// whatever AUTH_RATE_LIMIT_MAX held at process start.
process.env.AUTH_RATE_LIMIT_MAX = '3';

describe('auth rate limiting', () => {
  let app: Awaited<ReturnType<typeof import('../src/app.js')>>['createApp'] extends (...a: any) => infer R ? R : never;

  beforeAll(async () => {
    const { createApp } = await import('../src/app.js');
    const { resetDatabase } = await import('./setup.js');
    await resetDatabase();
    app = createApp();
  });

  it('returns 429 once a single IP exceeds the configured login/signup attempt limit', async () => {
    for (let i = 0; i < 3; i++) {
      const res = await request(app).post('/api/auth/login').send({ email: 'nobody@ratelimit.test', password: 'x' });
      expect(res.status).toBe(401);
    }
    const res = await request(app).post('/api/auth/login').send({ email: 'nobody@ratelimit.test', password: 'x' });
    expect(res.status).toBe(429);
  });
});
