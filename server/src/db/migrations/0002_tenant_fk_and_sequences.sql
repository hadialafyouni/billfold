-- Three independent fixes, bundled because they were all found in the same
-- review pass:
--
-- 1. The application already checks a client belongs to the caller's tenant
--    before attaching it to an invoice, but the database itself did not --
--    invoices.client_id only referenced clients(id), so a bug anywhere else
--    in the code (a forgotten check, a future endpoint) could silently
--    create an invoice for Business A pointing at a client belonging to
--    Business B. A composite foreign key makes the database refuse that,
--    independent of what the application code does.
--
-- 2. Invoice numbering was `SELECT COUNT(*) ... ; INSERT ...`, which race:
--    two requests can both read the same count and both try to insert the
--    same number. A dedicated per-tenant counter row, updated with
--    `INSERT ... ON DUPLICATE KEY UPDATE next_number = LAST_INSERT_ID(...)`,
--    is atomic under MySQL's row locking -- two concurrent requests are
--    serialized by the engine itself, not by application logic.
--
-- 3. Stripe can and does redeliver the same webhook event (its own retry
--    behavior on anything but a 2xx response, and it explicitly documents
--    that handlers must be idempotent). Tracking which event ids have
--    already been processed stops a redelivered event from double-applying
--    a plan change or double-logging activity.

ALTER TABLE clients ADD UNIQUE KEY uniq_client_tenant (id, tenant_id);

ALTER TABLE invoices DROP FOREIGN KEY fk_invoices_client;
ALTER TABLE invoices ADD CONSTRAINT fk_invoices_client_tenant
  FOREIGN KEY (client_id, tenant_id) REFERENCES clients(id, tenant_id) ON DELETE CASCADE;

CREATE TABLE IF NOT EXISTS invoice_counters (
  tenant_id     INT PRIMARY KEY,
  next_number   INT NOT NULL DEFAULT 1,
  CONSTRAINT fk_counters_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS processed_stripe_events (
  event_id      VARCHAR(255) PRIMARY KEY,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
