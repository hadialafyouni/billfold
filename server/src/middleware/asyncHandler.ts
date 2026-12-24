import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Express 4 (what this app runs on) does NOT forward a rejected promise
 * from an async route handler to the error-handling middleware the way
 * Express 5 does -- a thrown/rejected error inside `async (req, res) => {}`
 * just becomes an unhandled promise rejection. Confirmed empirically: a
 * single GET /api/invoices/<non-numeric-id> request (a malformed numeric
 * path param -- trivially reachable, by accident or on purpose, by any
 * authenticated user) threw a MySQL "Unknown column 'NaN' in WHERE" error
 * that was never caught anywhere, and with Node's default
 * --unhandled-rejections=throw, an unhandled rejection crashes the entire
 * process -- not just that one request, every tenant's connections with
 * it. Every async route handler must be wrapped so its rejection reaches
 * `next(err)`, where the existing global error handler in app.ts already
 * does the right thing: log server-side, return a generic 500, leak no
 * internals.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
