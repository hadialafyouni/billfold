-- Billfold schema. Every tenant-owned table carries tenant_id and is always
-- queried scoped to it (enforced per-query via req.auth.tenantId from the JWT -- see middleware/auth.ts -- not a separate middleware file) so one tenant can never see
-- another tenant's rows, even if an application bug forgets a WHERE clause
-- on a query the request layer didn't build.

CREATE TABLE IF NOT EXISTS tenants (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  name          VARCHAR(120) NOT NULL,
  plan          ENUM('free', 'pro') NOT NULL DEFAULT 'free',
  stripe_customer_id       VARCHAR(255),
  stripe_subscription_id   VARCHAR(255),
  subscription_status      VARCHAR(40) DEFAULT 'none',
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id       INT NOT NULL,
  email           VARCHAR(190) NOT NULL,
  password_hash   VARCHAR(255) NOT NULL,
  name            VARCHAR(120) NOT NULL,
  role            ENUM('owner', 'admin', 'member') NOT NULL DEFAULT 'member',
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until    DATETIME NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Globally unique, not per-tenant: login looks a user up by email alone
  -- (there's no "which business are you signing into" step), so two
  -- tenants sharing an email would make that lookup ambiguous. Signup
  -- already rejects a duplicate email before insert, and this constraint
  -- is the backstop against a race between two concurrent signups.
  UNIQUE KEY uniq_email (email),
  CONSTRAINT fk_users_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS clients (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id     INT NOT NULL,
  name          VARCHAR(160) NOT NULL,
  email         VARCHAR(190),
  phone         VARCHAR(40),
  company       VARCHAR(160),
  notes         TEXT,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_clients_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS invoices (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id     INT NOT NULL,
  client_id     INT NOT NULL,
  number        VARCHAR(40) NOT NULL,
  status        ENUM('draft', 'sent', 'paid', 'overdue', 'void') NOT NULL DEFAULT 'draft',
  issue_date    DATE NOT NULL,
  due_date      DATE NOT NULL,
  currency      VARCHAR(3) NOT NULL DEFAULT 'AED',
  notes         TEXT,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_tenant_number (tenant_id, number),
  CONSTRAINT fk_invoices_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_invoices_client FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS invoice_items (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id    INT NOT NULL,
  description   VARCHAR(255) NOT NULL,
  quantity      DECIMAL(10, 2) NOT NULL DEFAULT 1,
  unit_price    DECIMAL(12, 2) NOT NULL,
  sort_order    INT NOT NULL DEFAULT 0,
  CONSTRAINT fk_items_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS activity_log (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id     INT NOT NULL,
  user_id       INT,
  action        VARCHAR(80) NOT NULL,
  subject_type  VARCHAR(40) NOT NULL,
  subject_id    INT,
  detail        VARCHAR(255),
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_activity_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX idx_clients_tenant ON clients(tenant_id);
CREATE INDEX idx_invoices_tenant ON invoices(tenant_id);
CREATE INDEX idx_invoices_client ON invoices(client_id);
CREATE INDEX idx_activity_tenant ON activity_log(tenant_id, created_at);
