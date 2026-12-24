import { Router } from 'express';
import type express from 'express';
import type Stripe from 'stripe';
import { pool } from '../db/pool.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { getStripe, stripeConfigured } from '../services/stripe.js';
import { logActivity } from '../services/activity.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

export const billingRouter = Router();

/** Stripe needs the raw, unparsed request body to verify the webhook
 * signature. This handler is mounted directly in app.ts, at its own path,
 * behind express.raw() and BEFORE the JSON body parser — it is not part of
 * billingRouter below, which runs after JSON parsing and behind requireAuth.
 * Wrapped in asyncHandler like every other handler in this app: without it,
 * a thrown error here (e.g. the `throw err` below, or any other failure
 * while applying a Stripe event) would be an unhandled promise rejection
 * that crashes the whole process under Express 4 -- see asyncHandler.ts. */
export const billingWebhookHandler = asyncHandler(async (req: express.Request, res: express.Response) => {
  if (!stripeConfigured()) return res.status(503).json({ error: 'Billing is not configured.' });
  const signature = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!signature || !webhookSecret) return res.status(400).json({ error: 'Missing signature.' });

  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (err: any) {
    return res.status(400).json({ error: `Webhook signature verification failed: ${err.message}` });
  }

  // Stripe retries a webhook delivery on timeout, a network blip, or any
  // non-2xx response from this endpoint -- the exact same event can arrive
  // more than once. Claim the event id with an INSERT, not a SELECT-then-act
  // check: a plain "SELECT ... WHERE event_id = ?" followed by an INSERT has
  // a race window where two near-simultaneous deliveries of the same event
  // both see "not processed yet" and both proceed. Relying on the UNIQUE
  // primary key on processed_stripe_events.event_id instead means only one
  // delivery can ever win the INSERT; the loser's duplicate-key error is the
  // signal to skip reprocessing, not an error to surface.
  //
  // Critically, the claim INSERT and the actual event processing (the
  // tenant UPDATE + activity log below) now run in ONE transaction. They
  // did not before: the claim was committed on its own first, and if the
  // tenant UPDATE then failed for any reason, Stripe would retry the event
  // and find it already "claimed" -- permanently skipping an event whose
  // effect never actually applied. Wrapping both in the same transaction
  // means a mid-processing failure rolls back the claim too, so Stripe's
  // retry sees an unclaimed event and genuinely reprocesses it.
  const eventTime = new Date(event.created * 1000);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    try {
      await conn.query('INSERT INTO processed_stripe_events (event_id) VALUES (?)', [event.id]);
    } catch (err: any) {
      if (err.code === 'ER_DUP_ENTRY') {
        await conn.rollback();
        return res.json({ received: true, duplicate: true });
      }
      throw err;
    }

    // Stripe does not guarantee webhook delivery order. Two different
    // events for the same subscription (e.g. an `updated` to active and a
    // later `deleted`) can arrive out of sequence -- a plain "last write
    // wins" UPDATE would then let a stale, late-arriving event silently
    // overwrite a more recent one (un-cancelling a subscription that was
    // genuinely cancelled after it). subscription_event_at (migration
    // 0003) records the Stripe event timestamp of whichever lifecycle
    // event was last actually applied, and every write here is
    // conditioned on the incoming event being at least as new, so an
    // out-of-order delivery is a no-op instead of a regression.
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        const tenantId = Number(session.client_reference_id);
        if (tenantId) {
          const [result] = await conn.query<any>(
            `UPDATE tenants SET plan = ?, stripe_customer_id = ?, stripe_subscription_id = ?, subscription_status = ?, subscription_event_at = ?
             WHERE id = ? AND (subscription_event_at IS NULL OR subscription_event_at <= ?)`,
            ['pro', session.customer as string, session.subscription as string, 'active', eventTime, tenantId, eventTime],
          );
          if (result.affectedRows > 0) {
            // Logged with `conn` (the transaction's own connection), not
            // the pool -- see the comment on logActivity for why using the
            // pool here is a real deadlock risk, not just a style choice.
            await logActivity(tenantId, null, 'billing.upgraded', 'tenant', tenantId, 'Checkout completed', conn);
          }
        }
        break;
      }
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const subscription = event.data.object as Stripe.Subscription;
        const isActive = subscription.status === 'active' || subscription.status === 'trialing';
        await conn.query(
          `UPDATE tenants SET plan = ?, subscription_status = ?, subscription_event_at = ?
           WHERE stripe_subscription_id = ? AND (subscription_event_at IS NULL OR subscription_event_at <= ?)`,
          [isActive ? 'pro' : 'free', subscription.status, eventTime, subscription.id, eventTime],
        );
        break;
      }
      default:
        break;
    }

    await conn.commit();
    res.json({ received: true });
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
});

billingRouter.use(requireAuth);

billingRouter.get('/status', asyncHandler(async (req, res) => {
  const { tenantId } = req.auth!;
  const [rows] = await pool.query<any[]>('SELECT plan, subscription_status FROM tenants WHERE id = ? LIMIT 1', [tenantId]);
  res.json(Array.isArray(rows) ? rows[0] : { plan: 'free', subscription_status: 'none' });
}));

/** Only an owner or admin can start a checkout, since it changes what the whole tenant pays. */
billingRouter.post('/checkout', requireRole('owner', 'admin'), asyncHandler(async (req, res) => {
  if (!stripeConfigured()) return res.status(503).json({ error: 'Billing is not configured on this server yet.' });
  const { tenantId } = req.auth!;
  const priceId = process.env.STRIPE_PRICE_PRO;
  if (!priceId) return res.status(503).json({ error: 'No Pro price configured.' });

  const session = await getStripe().checkout.sessions.create({
    mode: 'subscription',
    line_items: [{ price: priceId, quantity: 1 }],
    client_reference_id: String(tenantId),
    success_url: `${process.env.CLIENT_ORIGIN}/billing?upgraded=1`,
    cancel_url: `${process.env.CLIENT_ORIGIN}/billing?cancelled=1`,
  });
  res.json({ url: session.url });
}));
