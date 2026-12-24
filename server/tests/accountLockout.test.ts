import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';

const app = createApp();

describe('account lockout', () => {
  beforeAll(async () => {
    await resetDatabase();
    await request(app).post('/api/auth/signup').send({
      businessName: 'Lockout Co', name: 'Owner', email: 'owner@lockout.test', password: 'password123',
    });
  });

  it('locks the account after 5 wrong passwords and rejects the correct one while locked, with no distinguishable response', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await request(app).post('/api/auth/login').send({ email: 'owner@lockout.test', password: 'wrong' });
      expect(res.status).toBe(401);
    }

    // 6th attempt, even with the RIGHT password, is now locked out -- and
    // the response must be byte-for-byte identical to an ordinary wrong
    // password (same status, same body), not a distinct 423. A different
    // response here would tell an attacker "this account exists and is
    // currently locked", which is exactly the enumeration this guards
    // against, just moved from the login endpoint's happy path to its
    // lockout path instead of being removed.
    const locked = await request(app).post('/api/auth/login').send({ email: 'owner@lockout.test', password: 'password123' });
    const wrongPassword = await request(app).post('/api/auth/login').send({ email: 'owner@lockout.test', password: 'password123' });
    expect(locked.status).toBe(401);
    expect(locked.body).toEqual({ error: 'Incorrect email or password.' });
    expect(locked.body).toEqual(wrongPassword.body);
  });

  it('does not lock an account that has not hit the threshold, and a correct login resets the counter', async () => {
    await request(app).post('/api/auth/signup').send({
      businessName: 'Lockout Co 2', name: 'Owner', email: 'owner2@lockout.test', password: 'password123',
    });

    for (let i = 0; i < 3; i++) {
      await request(app).post('/api/auth/login').send({ email: 'owner2@lockout.test', password: 'wrong' });
    }

    const success = await request(app).post('/api/auth/login').send({ email: 'owner2@lockout.test', password: 'password123' });
    expect(success.status).toBe(200);
    expect(success.body.token).toBeTruthy();
  });

  it('gives the exact same error for a wrong password and a nonexistent email', async () => {
    const wrongPassword = await request(app).post('/api/auth/login').send({ email: 'owner2@lockout.test', password: 'nope' });
    const noSuchUser = await request(app).post('/api/auth/login').send({ email: 'nobody@lockout.test', password: 'nope' });
    expect(wrongPassword.status).toBe(401);
    expect(noSuchUser.status).toBe(401);
    expect(wrongPassword.body.error).toBe(noSuchUser.body.error);
  });

  it('counts every failed attempt under concurrency, with no lost updates', async () => {
    // Regression test for a real race: a read-then-write increment
    // (`failed_attempts + 1` computed in JS from a row read earlier) loses
    // counts when guesses arrive concurrently -- two requests can both read
    // failed_attempts=2 and both write back 3, so only one of two actual
    // wrong guesses gets counted. Firing 4 wrong guesses at once and then
    // one more sequentially should still reach the 5-guess lockout
    // threshold, which only holds if the SQL increment is atomic.
    await request(app).post('/api/auth/signup').send({
      businessName: 'Concurrent Lockout Co', name: 'Owner', email: 'owner3@lockout.test', password: 'password123',
    });

    const wrongGuess = () => request(app).post('/api/auth/login').send({ email: 'owner3@lockout.test', password: 'wrong' });
    await Promise.all([wrongGuess(), wrongGuess(), wrongGuess(), wrongGuess()]);
    await wrongGuess();

    const attempt = await request(app).post('/api/auth/login').send({ email: 'owner3@lockout.test', password: 'password123' });
    // If any of the 5 wrong guesses above was lost to the race, the account
    // would not be locked yet and this would incorrectly succeed (200).
    expect(attempt.status).toBe(401);
  });
});
