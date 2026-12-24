import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { authRouter } from './routes/auth.js';
import { clientsRouter } from './routes/clients.js';
import { invoicesRouter } from './routes/invoices.js';
import { billingRouter, billingWebhookHandler } from './routes/billing.js';
import { dashboardRouter } from './routes/dashboard.js';
import { pool } from './db/pool.js';
import { asyncHandler } from './middleware/asyncHandler.js';
import { requestLogger } from './middleware/requestLogger.js';

/** Builds the Express app without starting a listener, so tests can import
 * it and drive it with supertest instead of binding a real port. */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Security headers: HSTS, no-sniff, frame-ancestors none (no reason for
  // this API to ever be framed), a locked-down default CSP, etc. The app
  // never serves third-party HTML so the default policy needs no tuning.
  app.use(helmet());
  app.use(cors({ origin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173' }));
  app.use(requestLogger);

  // Stripe webhook needs the raw body for signature verification, so it's
  // wired before the JSON parser and reads req.body as a Buffer.
  app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), billingWebhookHandler);

  app.use(express.json());

  // Previously returned {ok:true} unconditionally with no check of
  // anything -- an orchestrator polling this for liveness/readiness would
  // see "healthy" even while the database was completely unreachable,
  // which is exactly the situation a health check exists to catch. A
  // request that can't reach the database can't do anything this app
  // actually does, so report that honestly with a non-2xx status rather
  // than always saying ok.
  app.get('/health', asyncHandler(async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true, database: 'up' });
    } catch (err) {
      console.error('Health check failed: database unreachable.', err);
      res.status(503).json({ ok: false, database: 'down' });
    }
  }));
  app.use('/api/auth', authRouter);
  app.use('/api/clients', clientsRouter);
  app.use('/api/invoices', invoicesRouter);
  app.use('/api/billing', billingRouter);
  app.use('/api/dashboard', dashboardRouter);

  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    // A request body too large for express.json()'s own limit throws here
    // as a body-parser error, before any route or Zod schema ever runs --
    // previously that fell through to the generic 500 below ("Something
    // went wrong"), which is both the wrong status (this is a client
    // mistake, not a server failure) and unhelpfully vague.
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return res.status(413).json({ error: 'Request body is too large.' });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong.' });
  });

  return app;
}
