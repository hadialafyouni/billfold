// Runs before any test file's imports, so it can set env vars that modules
// read at load time (e.g. the rate limiter's configured max, constructed
// once at module scope in routes/auth.ts).
//
// The whole backend test suite runs in a single Node process (fileParallelism
// is off, see vitest.config.ts), so the in-memory rate limiter's state
// accumulates across every test file, not just the one currently running —
// by the time account-lockout or concurrency tests fire their own batch of
// login attempts, earlier test files have already spent part of the same
// 20-requests-per-15-minutes budget a single real client would get. That's
// not a bug in the limiter (a real client genuinely only gets 20), it's an
// artifact of tests sharing one process; raise the ceiling for NODE_ENV=test
// specifically so test files don't fight each other over it, while
// production keeps the real limit.
process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX ?? '100000';
