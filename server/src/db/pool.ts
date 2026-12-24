import mysql from 'mysql2/promise';

// utils/auth.ts already refuses to boot in production with no JWT_SECRET
// set, rather than silently falling back to a hardcoded dev value -- but
// that same protection was never applied to the database password, which
// fell back to the exact same well-known string ('billfold', public in
// this file on GitHub) with no guard at all. A production deployment that
// forgot to set DB_PASSWORD wouldn't fail to start; it would silently
// connect using a password anyone can read in this repository. Refuse to
// boot instead.
if (!process.env.DB_PASSWORD && process.env.NODE_ENV === 'production') {
  throw new Error('DB_PASSWORD must be set in production. Refusing to start with the default dev password.');
}
const DB_PASSWORD = process.env.DB_PASSWORD ?? 'billfold';

export const pool = mysql.createPool({
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 3306),
  user: process.env.DB_USER ?? 'billfold',
  password: DB_PASSWORD,
  database: process.env.DB_NAME ?? 'billfold',
  waitForConnections: true,
  connectionLimit: 10,
  // Deliberately NOT decimalNumbers: true. That option converts DECIMAL
  // columns to JS floating-point numbers, which is wrong for money (e.g.
  // 0.1 + 0.2 !== 0.3 in IEEE 754 binary floats). DECIMAL columns come back
  // as exact strings instead; any arithmetic on them either happens in SQL
  // (MySQL's DECIMAL arithmetic is exact) or via services/money.ts's
  // fixed-point integer-minor-units helpers, never via naive parseFloat.
  // issue_date/due_date are DATE columns with no time component. Without
  // this, mysql2 hands back a JS Date built in the server process's local
  // timezone, and the instant it represents shifts by a day as soon as
  // anything formats it in a different timezone (UTC in a PDF, the
  // visitor's browser timezone on the frontend). Returning plain
  // 'YYYY-MM-DD' strings instead sidesteps timezone conversion entirely.
  dateStrings: true,
  // A stock mysql:8.0 image (as used by CI's throwaway, same-host service
  // container) defaults new users to caching_sha2_password, which refuses
  // to hand back its RSA public key over a non-TLS connection unless this
  // is set. The MITM risk that protects against is someone intercepting
  // the connection between this process and the database -- not a real
  // concern on CI's localhost loopback or Railway's private network.
  allowPublicKeyRetrieval: true,
});
