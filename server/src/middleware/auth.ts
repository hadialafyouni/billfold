import type { NextFunction, Request, Response } from 'express';
import { verifyToken, type TokenPayload } from '../utils/auth.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: TokenPayload;
    }
  }
}

/** Requires a valid bearer token. Everything downstream reads tenantId from
 * req.auth, never from a request param or body, so a client can't ask for
 * another tenant's data by passing a different id in the URL. */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  if (!token) return res.status(401).json({ error: 'Missing bearer token.' });
  try {
    req.auth = verifyToken(token);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }
}

/** Requires the authenticated user to hold one of the given roles. Must run after requireAuth. */
export function requireRole(...roles: Array<'owner' | 'admin' | 'member'>) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth) return res.status(401).json({ error: 'Not authenticated.' });
    if (!roles.includes(req.auth.role)) return res.status(403).json({ error: 'Not permitted for this role.' });
    next();
  };
}
