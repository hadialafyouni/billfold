import type { NextFunction, Request, Response } from 'express';

/**
 * The app previously had no request/access logging at all -- the only
 * thing ever written to stdout/stderr was the global error handler's
 * console.error on an unhandled exception. That means there was no way to
 * answer "what did this deployment actually receive" after the fact: no
 * record of which routes are hit, how often, how slowly, or with what
 * status codes, for a normal successful request.
 *
 * One structured JSON line per request, to stdout, which is the right
 * target for a containerized deployment -- whatever log-aggregation setup
 * the host provides (Docker's own log driver, a platform's log capture,
 * etc.) already collects stdout without this app needing to know about or
 * depend on a specific logging backend. Kept deliberately dependency-free
 * (no morgan/pino) since this app has no other logging infrastructure to
 * integrate with yet; swapping this for a real structured logger later is
 * a drop-in replacement of this one file.
 *
 * tenantId/userId are read from req.auth at response-finish time, not
 * request-start time -- requireAuth (which sets req.auth) runs AFTER this
 * middleware in the stack (it's mounted per-router, this is mounted once
 * globally before any router), but by the time the response actually
 * finishes, req.auth has already been set for any request that made it
 * past auth. Logging whatever's available at finish time, rather than
 * nothing, means authenticated requests are still attributable to a
 * tenant without this middleware needing to run after auth.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
    const entry = {
      ts: new Date().toISOString(),
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
      tenantId: req.auth?.tenantId,
      userId: req.auth?.userId,
    };
    console.log(JSON.stringify(entry));
  });
  next();
}
