import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

export interface TokenPayload {
  userId: number;
  tenantId: number;
  role: 'owner' | 'admin' | 'member';
}

// A missing JWT_SECRET falling back to a hardcoded value is fine for local
// dev, but if that ever happened in production it would mean every
// deployment of this app shares one well-known signing key, in a file
// that's public on GitHub -- anyone could forge a valid token for any
// tenant. Refuse to boot rather than silently run with it.
//
// That guard alone isn't enough: it only catches JWT_SECRET being totally
// unset. docker-compose.yml (tracked in git, public on the same repo) sets
// JWT_SECRET to the literal string "change-me-in-production" -- a value
// that IS set, so the guard above passes, while the secret is exactly as
// public and forgeable as having none at all. Any deployment that copies
// this placeholder verbatim (easy to do -- it reads like a real value)
// would boot "successfully" with a signing key anyone can read on GitHub.
// Explicitly reject every known placeholder value too, not just "empty".
const KNOWN_PLACEHOLDER_SECRETS = new Set(['dev-only-secret-change-me', 'change-me-in-production']);

if (process.env.NODE_ENV === 'production') {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET must be set in production. Refusing to start with the default dev secret.');
  }
  if (KNOWN_PLACEHOLDER_SECRETS.has(process.env.JWT_SECRET.trim())) {
    throw new Error(
      `JWT_SECRET is set to a known placeholder value ("${process.env.JWT_SECRET.trim()}") that is public in this app's own repository and docker-compose.yml. Refusing to start -- set a real, unique secret.`,
    );
  }
}
const SECRET = process.env.JWT_SECRET ?? 'dev-only-secret-change-me';

export const hashPassword = (plain: string) => bcrypt.hash(plain, 11);
export const verifyPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

export const signToken = (payload: TokenPayload) => jwt.sign(payload, SECRET, { expiresIn: '7d' });

export const verifyToken = (token: string): TokenPayload => jwt.verify(token, SECRET) as TokenPayload;
