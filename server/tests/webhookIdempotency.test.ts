import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';

// The real billingWebhookHandler calls Stripe's own HMAC signature
// verification (webhooks.constructEvent), which needs a signature generated
// with the real STRIPE_WEBHOOK_SECRET. Rather than reimplementing Stripe's
// signing scheme just to exercise this app's own idempotency/ordering
// logic, replace constructEvent with one that just parses the JSON body --
// signature verification itself isn't what this test file is about, and is
// Stripe's library code, not this app's.
vi.mock('../src/services/stripe.js', () => ({
  stripeConfigured: () => true,
  getStripe: () => ({
    webhooks: {
      constructEvent: (body: Buffer) => JSON.parse(body.toString()),
    },
  }),
}));

process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_only';

const { createApp } = await import('../src/app.js');
const { resetDatabase } = await import('./setup.js');
const { pool } = await import('../src/db/pool.js');

const app = createApp();

function stripeEvent(id: string, type: string, object: Record<string, unknown>, created: number) {
  return { id, type, created, data: { object } };
}

const postWebhook = (event: unknown) =>
  request(app)
    .post('/api/billing/webhook')
    .set('stripe-signature', 't=1,v1=fake-signature-bypassed-by-mock')
    .set('Content-Type', 'application/json')
    // Passing a Buffer to supertest's .send() with a json content-type
    // makes superagent JSON.stringify the Buffer object itself (producing
    // '{"type":"Buffer","data":[...]}' instead of the payload), which is
    // silently wrong rather than an error -- it still parses as valid JSON,
    // just not the event. Sending the already-serialized string avoids that
    // re-encoding entirely.
    .send(JSON.stringify(event));

describe('stripe webhook idempotency and event ordering', () => {
  let tenantId: number;

  beforeAll(async () => {
    await resetDatabase();
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Webhook Co', name: 'Owner', email: 'owner@webhookco.test', password: 'password123',
    });
    tenantId = signup.body.tenant.id;
  });

  it('processes a checkout.session.completed event and upgrades the tenant to pro', async () => {
    const now = Math.floor(Date.now() / 1000);
    const event = stripeEvent('evt_checkout_1', 'checkout.session.completed', {
      client_reference_id: String(tenantId),
      customer: 'cus_test_1',
      subscription: 'sub_test_1',
    }, now);

    const res = await postWebhook(event);
    expect(res.status).toBe(200);

    const [[tenant]] = await pool.query<any[]>('SELECT plan, subscription_status FROM tenants WHERE id = ?', [tenantId]);
    expect(tenant.plan).toBe('pro');
    expect(tenant.subscription_status).toBe('active');
  });

  it('does not reprocess the exact same event id delivered twice (Stripe retry)', async () => {
    // Regression test for the core bug: without idempotency, redelivering
    // this same event twice would insert a second 'billing.upgraded'
    // activity-log row, or worse, double-apply any non-idempotent side
    // effect a future handler might add. Uses its own fresh tenant so the
    // activity-log count below can't be polluted by the previous test's
    // own (separate, legitimate) checkout event against the shared tenant.
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Duplicate Delivery Co', name: 'Owner', email: 'owner@duplicatedelivery.test', password: 'password123',
    });
    const dupTenantId = signup.body.tenant.id;

    const now = Math.floor(Date.now() / 1000);
    const event = stripeEvent('evt_duplicate_test', 'checkout.session.completed', {
      client_reference_id: String(dupTenantId),
      customer: 'cus_test_2',
      subscription: 'sub_test_2',
    }, now);

    const first = await postWebhook(event);
    const second = await postWebhook(event);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);

    const [rows] = await pool.query<any[]>(
      "SELECT COUNT(*) AS n FROM activity_log WHERE tenant_id = ? AND action = 'billing.upgraded' AND detail = 'Checkout completed'",
      [dupTenantId],
    );
    expect((rows as any)[0].n).toBe(1);
  });

  it('ignores a stale, out-of-order subscription event instead of letting it overwrite a newer one', async () => {
    // Build a fresh tenant/subscription pair for this scenario, isolated
    // from the earlier tests in this file.
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Ordering Co', name: 'Owner', email: 'owner@orderingco.test', password: 'password123',
    });
    const orderingTenantId = signup.body.tenant.id;
    await pool.query('UPDATE tenants SET stripe_subscription_id = ? WHERE id = ?', ['sub_ordering_1', orderingTenantId]);

    const now = Math.floor(Date.now() / 1000);

    // The subscription is cancelled (this is the MORE RECENT real-world
    // event)...
    const deleted = stripeEvent('evt_sub_deleted', 'customer.subscription.deleted', {
      id: 'sub_ordering_1', status: 'canceled',
    }, now);
    const deletedRes = await postWebhook(deleted);
    expect(deletedRes.status).toBe(200);

    let [[tenant]] = await pool.query<any[]>('SELECT plan, subscription_status FROM tenants WHERE id = ?', [orderingTenantId]);
    expect(tenant.plan).toBe('free');
    expect(tenant.subscription_status).toBe('canceled');

    // ...but an OLDER 'updated: active' event (from before the
    // cancellation) arrives late, after the cancellation already landed.
    // A naive handler would blindly overwrite plan back to 'pro' here.
    const staleUpdate = stripeEvent('evt_sub_updated_stale', 'customer.subscription.updated', {
      id: 'sub_ordering_1', status: 'active',
    }, now - 3600);
    const staleRes = await postWebhook(staleUpdate);
    expect(staleRes.status).toBe(200);

    [[tenant]] = await pool.query<any[]>('SELECT plan, subscription_status FROM tenants WHERE id = ?', [orderingTenantId]);
    // Must still be cancelled -- the stale event must not have won.
    expect(tenant.plan).toBe('free');
    expect(tenant.subscription_status).toBe('canceled');
  });

  it('rolls back the event claim if processing fails, so Stripe can retry the same event successfully', async () => {
    // Regression test for a real bug: the claim INSERT and the actual
    // tenant UPDATE used to be two separate, independently-committed
    // operations. If the claim succeeded but the UPDATE then failed for
    // any reason (a transient DB error, a dropped connection, a deadlock),
    // the event was permanently marked "processed" even though its effect
    // never applied -- Stripe's retry would see the existing claim and
    // skip it forever. They must now be one transaction: a failed UPDATE
    // rolls back its own claim too, so a retry of the exact same event
    // is treated as new and actually reprocesses.
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Atomic Co', name: 'Owner', email: 'owner@atomicco.test', password: 'password123',
    });
    const atomicTenantId = signup.body.tenant.id;
    await pool.query(
      'UPDATE tenants SET stripe_subscription_id = ?, plan = ?, subscription_status = ? WHERE id = ?',
      ['sub_atomic_1', 'free', 'none', atomicTenantId],
    );

    const now = Math.floor(Date.now() / 1000);
    const event = stripeEvent('evt_atomic_retry_test', 'customer.subscription.updated', {
      id: 'sub_atomic_1', status: 'active',
    }, now);

    // Simulate a transient failure that happens AFTER the event has
    // already been claimed inside the transaction: intercept the one real
    // connection this request acquires and make its next UPDATE throw,
    // exactly once, then behave normally for every call after.
    const realGetConnection = pool.getConnection.bind(pool);
    const spy = vi.spyOn(pool, 'getConnection').mockImplementationOnce(async () => {
      const conn = await realGetConnection();
      const realQuery = conn.query.bind(conn);
      let failedOnce = false;
      (conn as any).query = async (...args: any[]) => {
        if (!failedOnce && String(args[0]).includes('UPDATE tenants')) {
          failedOnce = true;
          throw new Error('Simulated transient DB failure');
        }
        return realQuery(...(args as [any, any?]));
      };
      return conn;
    });

    const first = await postWebhook(event);
    expect(first.status).toBe(500);
    spy.mockRestore();

    // The claim must NOT have survived the rollback -- if it had, the
    // retry below would be wrongly treated as a duplicate and silently
    // skipped, leaving the subscription update permanently lost.
    const [claimRows] = await pool.query<any[]>('SELECT 1 FROM processed_stripe_events WHERE event_id = ?', [event.id]);
    expect((claimRows as any[]).length).toBe(0);

    let [[tenant]] = await pool.query<any[]>('SELECT plan, subscription_status FROM tenants WHERE id = ?', [atomicTenantId]);
    expect(tenant.plan).toBe('free'); // unchanged by the failed attempt

    // Stripe retries with the exact same event id and payload. This time
    // nothing fails, and it must actually apply, not be skipped as a dup.
    const second = await postWebhook(event);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBeFalsy();

    [[tenant]] = await pool.query<any[]>('SELECT plan, subscription_status FROM tenants WHERE id = ?', [atomicTenantId]);
    expect(tenant.plan).toBe('pro');
    expect(tenant.subscription_status).toBe('active');
  });
});
