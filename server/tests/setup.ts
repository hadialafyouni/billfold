import 'dotenv/config';
import { beforeAll, afterAll } from 'vitest';
import { pool } from '../src/db/pool.js';

const TABLES = [
  'invoice_items', 'invoices', 'invoice_counters', 'clients', 'activity_log',
  'processed_stripe_events', 'users', 'tenants',
];

export async function resetDatabase() {
  const conn = await pool.getConnection();
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const table of TABLES) {
      await conn.query(`TRUNCATE TABLE ${table}`);
    }
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  } finally {
    conn.release();
  }
}

beforeAll(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await pool.end();
});
