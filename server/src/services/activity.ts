import type { Pool, PoolConnection } from 'mysql2/promise';
import { pool } from '../db/pool.js';

/** Logs an activity-feed row. Accepts an optional connection: a caller that
 * is already inside a transaction (holding a connection via
 * `pool.getConnection()`) MUST pass it here rather than let this fall back
 * to `pool`, or it ends up asking the same fixed-size pool for a second
 * connection while already holding one from it. Under enough concurrent
 * requests doing that at once, every pool connection ends up held-and-
 * waiting with none free to hand out -- a real deadlock reproduced while
 * testing invoice creation under concurrency (20 simultaneous requests hung
 * indefinitely with a pool size of 10, exactly the "N callers each want 2
 * connections from a pool of N" scenario). Using the transaction's own
 * connection also means the activity row commits or rolls back atomically
 * with the rest of that transaction, which is the more correct behavior
 * anyway. */
export async function logActivity(
  tenantId: number,
  userId: number | null,
  action: string,
  subjectType: string,
  subjectId: number | null,
  detail: string,
  connOrPool: Pool | PoolConnection = pool,
) {
  await connOrPool.query(
    'INSERT INTO activity_log (tenant_id, user_id, action, subject_type, subject_id, detail) VALUES (?, ?, ?, ?, ?, ?)',
    [tenantId, userId, action, subjectType, subjectId, detail],
  );
}
