import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Regression test for the review finding: there was no SIGTERM/SIGINT
 * handling at all -- a container orchestrator stopping/restarting this
 * app would cut off any in-flight request immediately, and the MySQL
 * pool's connections would be torn down by the OS rather than closed by
 * the driver.
 *
 * This spawns the REAL server entry point (src/index.ts) as its own
 * process, listening on a real port, and sends it a real SIGTERM -- not a
 * unit test of a shutdown function in isolation. It verifies what's
 * reliably testable without an artificial slow-request hook (which would
 * be a feature addition outside this task's scope): that the server
 * stops accepting brand-new connections the moment shutdown begins, that
 * it actually closes the database pool rather than relying on the OS to
 * tear down sockets, and that it exits cleanly. It does not attempt to
 * race a request against the exact shutdown instant to prove a genuinely
 * in-flight request survives -- /health resolves in low single-digit
 * milliseconds, too fast to reliably land a request inside that window
 * without adding a deliberate delay hook to the app just for this test.
 */
const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');
// Spawning the tsx BINARY directly (not `npx tsx ...`) matters: npx itself
// becomes the immediate child process and spawns tsx as a further
// grandchild, so a SIGTERM sent to the npx process doesn't reliably reach
// the actual Node process running index.ts underneath it.
const TSX_BIN = join(serverDir, 'node_modules', '.bin', 'tsx');

function spawnServer(port: number) {
  const child = spawn(TSX_BIN, ['src/index.ts'], {
    cwd: serverDir,
    env: { ...process.env, PORT: String(port), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Buffer ALL output from the moment the process is spawned, not just
  // while a particular waitForLog() call happens to have a listener
  // attached -- otherwise a line logged between two waitForLog() calls is
  // silently lost and the next wait times out even though the real
  // process already did the right thing.
  let buf = '';
  child.stdout.on('data', (c) => (buf += c.toString()));
  child.stderr.on('data', (c) => (buf += c.toString()));
  return {
    child,
    waitForLog(pattern: RegExp, timeoutMs = 8000): Promise<string> {
      if (pattern.test(buf)) return Promise.resolve(buf);
      return new Promise((resolve, reject) => {
        const interval = setInterval(() => {
          if (pattern.test(buf)) {
            clearInterval(interval);
            clearTimeout(timer);
            resolve(buf);
          }
        }, 20);
        const timer = setTimeout(() => {
          clearInterval(interval);
          reject(new Error(`Timed out waiting for ${pattern} in output:\n${buf}`));
        }, timeoutMs);
      });
    },
  };
}

describe('graceful shutdown (real process, real SIGTERM)', () => {
  it('serves requests normally, then on SIGTERM stops accepting new connections, closes the DB pool, and exits cleanly', async () => {
    const PORT = 4571;
    const { child, waitForLog } = spawnServer(PORT);

    try {
      await waitForLog(/listening on port/i);

      // Confirm it's genuinely serving requests before shutdown.
      const before = await fetch(`http://localhost:${PORT}/health`);
      expect(before.status).toBe(200);

      child.kill('SIGTERM');
      await waitForLog(/shutting down gracefully/i);

      // A NEW connection attempt after the signal must be refused --
      // server.close() stops accepting new connections immediately, it
      // doesn't wait for the drain to finish first.
      await expect(fetch(`http://localhost:${PORT}/health`, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();

      const exitLog = await waitForLog(/Database pool closed cleanly\. Exiting\./i);
      expect(exitLog).toContain('Database pool closed cleanly');

      const exitCode = await new Promise<number | null>((resolve) => child.on('exit', resolve));
      expect(exitCode).toBe(0);
    } finally {
      if (!child.killed) child.kill('SIGKILL');
    }
  }, 15000);

  // NOTE on a known test-coverage limitation: index.ts also has a "second
  // signal during shutdown forces an immediate exit" path and a 10s
  // force-exit timeout, both meant as a safety net for a shutdown that
  // doesn't drain promptly. A keep-alive connection that's opened and then
  // never closed by the client was tried here as a way to reproduce a
  // genuinely slow drain (it's exactly what Node's server.close() is
  // documented to wait on) -- but measured directly against this app, an
  // idle keep-alive socket does NOT keep server.close() from completing;
  // the process exits cleanly regardless. Reproducing a drain slow enough
  // to exercise the force-exit path would need an artificial delay hook
  // added to the app purely for this test, which is out of scope here.
  // The force-exit code itself remains in index.ts as a defensive measure
  // reviewed by hand, just not covered by an automated reproduction.
});
