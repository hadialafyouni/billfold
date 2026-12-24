import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Regression test for a real bug: migration 0002 created invoice_counters
 * EMPTY. A tenant that already had invoices (INV-0001, INV-0002, ...)
 * before that migration would get a counter starting fresh at 1 -- and the
 * very next invoice it tried to create would collide with its own
 * existing INV-0001. The uniq_tenant_number unique key correctly rejects
 * the duplicate, which in practice means every existing tenant's invoice
 * creation would start failing outright the moment this migrated. This is
 * the single most important thing to verify against a REAL pre-existing
 * populated database, not a fresh one -- a fresh install has no existing
 * invoices to collide with, so this bug is invisible there.
 *
 * This test builds a throwaway database, applies only the pre-audit
 * baseline schema (migration 0001) directly, seeds it with sample
 * tenant/user/client/invoice data exactly as a real business's database
 * would look the day before upgrading, then runs the real migrate.ts
 * against it and creates a new invoice through the actual API -- not a
 * hand-written SQL assertion -- to prove the fix end-to-end.
 */
const DB = 'billfold_backfill_test';
const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');

process.env.DB_NAME = DB;
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'backfill-test-secret';

const { createApp } = await import('../src/app.js');
const { signToken } = await import('../src/utils/auth.js');
const request = (await import('supertest')).default;

function runAsRoot(sql: string) {
  execFileSync('mysql', ['-u', 'root', '-e', sql], { stdio: 'pipe' });
}

function runAsAppUser(sql: string) {
  execFileSync('mysql', ['-u', 'billfold', '-pbillfold', '-h', 'localhost', DB], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] });
}

describe('invoice counter backfill against a pre-existing populated database', () => {
  const app = createApp();

  beforeAll(() => {
    runAsRoot(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}; GRANT ALL PRIVILEGES ON ${DB}.* TO 'billfold'@'localhost'; FLUSH PRIVILEGES;`);

    // Apply ONLY the original baseline schema directly -- not through
    // migrate.ts -- simulating a business that has been running on the
    // pre-audit version of this app, with no schema_migrations tracking
    // table and no knowledge of migrations 0002+ yet.
    const baseline = readFileSync(join(serverDir, 'src/db/migrations/0001_init.sql'), 'utf8');
    runAsAppUser(baseline);

    // A real business with three invoices already issued before the
    // upgrade -- this is the exact state that was broken.
    runAsAppUser(`
      INSERT INTO tenants (id, name, plan, subscription_status) VALUES (1, 'Established Co', 'free', 'none');
      INSERT INTO users (id, tenant_id, email, password_hash, name, role) VALUES (1, 1, 'owner@established.test', 'x', 'Owner', 'owner');
      INSERT INTO clients (id, tenant_id, name) VALUES (1, 1, 'Loyal Client');
      INSERT INTO invoices (id, tenant_id, client_id, number, status, issue_date, due_date, currency) VALUES
        (1, 1, 1, 'INV-0001', 'paid', '2025-01-01', '2025-01-15', 'AED'),
        (2, 1, 1, 'INV-0002', 'paid', '2025-02-01', '2025-02-15', 'AED'),
        (3, 1, 1, 'INV-0003', 'sent', '2025-03-01', '2025-03-15', 'AED');
      INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, sort_order) VALUES
        (1, 'Work 1', 1, 1000.00, 0), (2, 'Work 2', 1, 1000.00, 0), (3, 'Work 3', 1, 1000.00, 0);
    `);

    // Now actually upgrade it: run the real migration runner, the same
    // one that would run in production, against this exact database.
    execFileSync('npx', ['tsx', 'src/db/migrate.ts'], {
      cwd: serverDir,
      env: { ...process.env, DB_NAME: DB },
      stdio: 'pipe',
    });
  });

  afterAll(() => {
    runAsRoot(`DROP DATABASE IF EXISTS ${DB};`);
  });

  it('backfills the counter from existing invoice numbers, not from zero', () => {
    const out = execFileSync('mysql', ['-u', 'billfold', '-pbillfold', '-h', 'localhost', DB, '-N', '-e', 'SELECT next_number FROM invoice_counters WHERE tenant_id = 1'])
      .toString()
      .trim();
    expect(out).toBe('3');
  });

  it('issues the correct next invoice number through the real API, with no collision', async () => {
    const token = signToken({ userId: 1, tenantId: 1, role: 'owner' });
    const res = await request(app)
      .post('/api/invoices')
      .set('Authorization', `Bearer ${token}`)
      .send({
        clientId: 1, issueDate: '2026-12-23', dueDate: '2027-01-06', currency: 'AED',
        items: [{ description: 'New work after migration', quantity: 1, unitPrice: 2000 }],
      });

    expect(res.status).toBe(201);
    // Without the backfill, this would either be a duplicate-key 500
    // (the unique constraint doing its job) or, worse, 'INV-0001' again
    // if that constraint were ever weakened.
    expect(res.body.number).toBe('INV-0004');
  });

  it('left the pre-existing invoices and their data completely untouched', async () => {
    const out = execFileSync('mysql', ['-u', 'billfold', '-pbillfold', '-h', 'localhost', DB, '-N', '-e',
      "SELECT id, number, status FROM invoices WHERE id IN (1,2,3) ORDER BY id"])
      .toString()
      .trim()
      .split('\n');
    expect(out).toEqual(['1\tINV-0001\tpaid', '2\tINV-0002\tpaid', '3\tINV-0003\tsent']);
  });
});
