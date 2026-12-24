import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Regression tests for two review findings:
 *
 * 1. DB_PASSWORD had no production guard at all (unlike JWT_SECRET) --
 *    unset in production, it silently fell back to the well-known default
 *    'billfold', the exact same string that's public in this file on
 *    GitHub.
 * 2. The existing JWT_SECRET guard only checked "is it set", not "is it a
 *    known placeholder" -- docker-compose.yml set it to the literal string
 *    "change-me-in-production", which passed the old guard while being
 *    exactly as public and forgeable as having no secret at all.
 *
 * Each scenario below is run in its OWN child process (not a dynamic
 * import inside this file), because both guards throw at module-top-level
 * evaluation time -- only the first import of a given module per process
 * actually runs that code, so exercising several outcomes (throws vs.
 * boots fine) needs a fresh process each time, not a fresh dynamic import
 * sharing this test file's module registry.
 */
const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const probe = join(serverDir, 'tests', 'fixtures', 'guardProbe.ts');

function run(target: 'auth' | 'pool', env: Record<string, string | undefined>) {
  try {
    const stdout = execFileSync('npx', ['tsx', probe, target], {
      cwd: serverDir,
      env: { ...process.env, ...env },
    }).toString();
    return { ok: true, output: stdout };
  } catch (e: any) {
    return { ok: false, output: (e.stdout?.toString() ?? '') + (e.stderr?.toString() ?? '') };
  }
}

describe('production secret guards', () => {
  describe('DB_PASSWORD (pool.ts)', () => {
    it('refuses to boot in production with DB_PASSWORD unset', () => {
      const result = run('pool', { NODE_ENV: 'production', DB_PASSWORD: '' });
      expect(result.ok).toBe(false);
      expect(result.output).toContain('DB_PASSWORD must be set in production');
    });

    it('boots fine in production when DB_PASSWORD is set to a real value', () => {
      const result = run('pool', { NODE_ENV: 'production', DB_PASSWORD: 'a-real-production-password' });
      expect(result.ok).toBe(true);
      expect(result.output).toContain('BOOTED_OK');
    });

    it('still boots fine outside production with DB_PASSWORD unset (local dev convenience preserved)', () => {
      const result = run('pool', { NODE_ENV: 'development', DB_PASSWORD: '' });
      expect(result.ok).toBe(true);
      expect(result.output).toContain('BOOTED_OK');
    });
  });

  describe('JWT_SECRET (auth.ts)', () => {
    it('refuses to boot in production with JWT_SECRET unset', () => {
      const result = run('auth', { NODE_ENV: 'production', JWT_SECRET: '' });
      expect(result.ok).toBe(false);
      expect(result.output).toContain('JWT_SECRET must be set in production');
    });

    it('refuses to boot in production with JWT_SECRET set to the docker-compose.yml placeholder', () => {
      const result = run('auth', { NODE_ENV: 'production', JWT_SECRET: 'change-me-in-production' });
      expect(result.ok).toBe(false);
      expect(result.output).toContain('known placeholder value');
    });

    it('refuses to boot in production with JWT_SECRET set to the hardcoded dev fallback value', () => {
      const result = run('auth', { NODE_ENV: 'production', JWT_SECRET: 'dev-only-secret-change-me' });
      expect(result.ok).toBe(false);
      expect(result.output).toContain('known placeholder value');
    });

    it('boots fine in production with a real, unique JWT_SECRET', () => {
      const result = run('auth', { NODE_ENV: 'production', JWT_SECRET: 'a-genuinely-random-64-char-secret-nobody-else-has-1234567890' });
      expect(result.ok).toBe(true);
      expect(result.output).toContain('BOOTED_OK');
    });

    it('still boots fine outside production with no JWT_SECRET (local dev convenience preserved)', () => {
      const result = run('auth', { NODE_ENV: 'development', JWT_SECRET: '' });
      expect(result.ok).toBe(true);
      expect(result.output).toContain('BOOTED_OK');
    });
  });
});
