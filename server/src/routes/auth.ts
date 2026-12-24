import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { hashPassword, signToken, verifyPassword } from '../utils/auth.js';
import { logActivity } from '../services/activity.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

export const authRouter = Router();

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

// Caps brute-force attempts by IP, on top of (and independent from) the
// per-account lockout below: this limits how fast an attacker can hammer
// *any* account from one address, the lockout limits how many guesses one
// *account* tolerates regardless of how many IPs they come from.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.AUTH_RATE_LIMIT_MAX ?? 20),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Try again later.' },
});

// Explicit messages here, rather than zod's defaults, because zod 4 changed
// its built-in wording to something more suited to a schema debugger than a
// signup form ("Too small: expected string to have >=8 characters") -- this
// is what a real user sees in the error banner, so it needs to read like one.
const signupSchema = z.object({
  businessName: z.string().min(1, 'Business name is required.').max(120),
  name: z.string().min(1, 'Name is required.').max(120),
  email: z.string().email('Enter a valid email address.').max(190),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
});

/** Creates a brand-new tenant plus its first user, who becomes the owner.
 * This is the only way a tenant is created — there is no "join an existing
 * tenant by guessing its id" path. */
authRouter.post('/signup', authLimiter, asyncHandler(async (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { businessName, name, email, password } = parsed.data;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [existing] = await conn.query<any[]>('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
    if (Array.isArray(existing) && existing.length > 0) {
      await conn.rollback();
      return res.status(409).json({ error: 'That email is already in use.' });
    }

    const [tenantResult] = await conn.query<any>('INSERT INTO tenants (name, plan) VALUES (?, ?)', [businessName, 'free']);
    const tenantId = tenantResult.insertId;

    const passwordHash = await hashPassword(password);
    const [userResult] = await conn.query<any>(
      'INSERT INTO users (tenant_id, email, password_hash, name, role) VALUES (?, ?, ?, ?, ?)',
      [tenantId, email, passwordHash, name, 'owner'],
    );
    const userId = userResult.insertId;

    // Logged with `conn` (the transaction's own connection), not the pool:
    // see the comment on logActivity for why using the pool here is a real
    // deadlock risk, not just a style preference.
    await logActivity(tenantId, userId, 'signup', 'tenant', tenantId, `${name} created ${businessName}`, conn);
    await conn.commit();

    const token = signToken({ userId, tenantId, role: 'owner' });
    res.status(201).json({ token, user: { id: userId, name, email, role: 'owner' }, tenant: { id: tenantId, name: businessName, plan: 'free' } });
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}));

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address.'),
  password: z.string().min(1, 'Password is required.'),
});

authRouter.post('/login', authLimiter, asyncHandler(async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Email and password are required.' });
  const { email, password } = parsed.data;

  const [rows] = await pool.query<any[]>(
    // is_locked is computed by MySQL itself (locked_until > NOW()), not in
    // JS -- see the comment on isLocked below for why that matters.
    `SELECT u.id, u.tenant_id, u.email, u.password_hash, u.name, u.role, u.failed_attempts, u.locked_until,
            (u.locked_until IS NOT NULL AND u.locked_until > NOW()) AS is_locked,
            t.name AS tenant_name, t.plan
     FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.email = ? LIMIT 1`,
    [email],
  );
  const user = Array.isArray(rows) ? rows[0] : undefined;

  // Deliberately identical response (status, message, and roughly the same
  // work done) whether the email doesn't exist or the password is wrong —
  // telling them apart lets an attacker enumerate which emails have
  // accounts here at all.
  // Identical response (status 401, same message, same bcrypt work done)
  // for: no such email, wrong password, AND a locked account. An earlier
  // version of this returned 423 for "locked", which told an attacker
  // "this email exists and has 5+ failed attempts on it right now" —
  // exactly the enumeration this is supposed to prevent, just moved to a
  // different signal (status code instead of response body). The tradeoff
  // is that a legitimate user who gets locked out sees the same generic
  // message as a plain wrong password, with no indication they're locked;
  // that's deliberate, not an oversight.
  const genericError = () => res.status(401).json({ error: 'Incorrect email or password.' });
  if (!user) {
    await verifyPassword(password, '$2a$11$invalidinvalidinvalidinvalidinvalidinvalidinvalidinval');
    return genericError();
  }

  // Computed in SQL (see the query above), not by parsing locked_until in
  // JS and comparing it to Date.now(). mysql2 is configured with
  // dateStrings: true (see pool.ts), so locked_until arrives here as a
  // plain "YYYY-MM-DD HH:MM:SS" string with no timezone marker -- and
  // `new Date()` parses a string in that shape as LOCAL time, not UTC.
  // The value itself is UTC (this app's DB session runs UTC, same as the
  // DATE-only bug fixed in services/pdf.ts / lib/date.ts), so on any host
  // whose process timezone isn't also UTC, that round trip silently
  // shifts the lock boundary by the host's UTC offset -- enough, in the
  // wrong direction, to make an active lock look already expired and let
  // a locked-out account log in anyway. Asking MySQL for the comparison
  // directly sidesteps the round trip entirely, the same way the overdue-
  // invoice check compares against CURDATE() in SQL rather than in JS.
  const isLocked = Boolean(user.is_locked);
  if (isLocked) {
    await verifyPassword(password, user.password_hash);
    return genericError();
  }

  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    // Atomic increment in SQL, not "read failed_attempts, add 1 in JS,
    // write it back" — the latter loses increments under concurrent wrong
    // guesses (two requests both reading attempts=2 and both writing 3
    // means only one guess got counted). This still has a narrow window
    // where two concurrent requests can both observe the post-increment
    // count and both issue the lock update, but that's harmless (the
    // second UPDATE just re-sets the same lock) — the thing that must
    // never happen is losing a count, and this can't.
    await pool.query('UPDATE users SET failed_attempts = failed_attempts + 1 WHERE id = ?', [user.id]);
    const [[fresh]] = await pool.query<any[]>('SELECT failed_attempts FROM users WHERE id = ?', [user.id]);
    if (fresh.failed_attempts >= MAX_FAILED_ATTEMPTS) {
      await pool.query(
        'UPDATE users SET locked_until = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE id = ?',
        [LOCKOUT_MINUTES, user.id],
      );
    }
    return genericError();
  }

  if (user.failed_attempts > 0 || user.locked_until) {
    await pool.query('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [user.id]);
  }

  const token = signToken({ userId: user.id, tenantId: user.tenant_id, role: user.role });
  res.json({
    token,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
    tenant: { id: user.tenant_id, name: user.tenant_name, plan: user.plan },
  });
}));
