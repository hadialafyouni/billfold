// Tiny standalone harness, run as its own child process (never imported
// directly by a test file), so each invocation gets a genuinely fresh
// module registry -- the production env-guards in pool.ts and auth.ts
// throw at module-top-level, which only happens once per process per
// module specifier, so testing several scenarios (throws vs. boots fine)
// needs a fresh process each time, not a fresh dynamic import in a shared
// vitest module registry.
const target = process.argv[2];
try {
  if (target === 'auth') {
    await import('../../src/utils/auth.js');
  } else if (target === 'pool') {
    await import('../../src/db/pool.js');
  } else {
    throw new Error(`Unknown probe target: ${target}`);
  }
  console.log('BOOTED_OK');
  process.exit(0);
} catch (err: any) {
  console.log('THREW: ' + err.message);
  process.exit(1);
}
