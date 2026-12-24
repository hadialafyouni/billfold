import 'dotenv/config';
import { createApp } from './app.js';
import { pool } from './db/pool.js';

const app = createApp();
const port = Number(process.env.PORT ?? 4000);

const server = app.listen(port, () => {
  console.log(`Billfold API listening on port ${port}`);
});

// Previously there was no shutdown handling at all: a SIGTERM (what every
// container orchestrator sends before killing a container -- a rolling
// deploy, a scale-down, a restart) would hit Node's default handling for
// an unhandled signal, which terminates the process immediately. Any
// request genuinely in flight at that instant -- mid-transaction, mid-PDF
// render -- is simply cut off, and the MySQL pool's sockets are torn down
// by the OS rather than closed by the driver.
//
// server.close() stops the HTTP server from accepting any NEW connections
// but lets requests already in flight finish normally; its callback fires
// once every connection has drained. Only then is pool.end() called --
// not before, since it both closes the pool's open connections AND would
// reject any in-flight query that's still using one. A hard timeout
// forces the process to exit anyway if a connection (e.g. a client that
// opened a keep-alive socket and is never sending another request) keeps
// the server from ever fully draining -- a shutdown that hangs forever is
// worse than one that's forced after a bounded wait.
let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) {
    // A second signal while already shutting down means "stop waiting,
    // exit now" -- not a reason to run the same drain logic twice.
    console.log(`Received ${signal} again during shutdown; forcing exit.`);
    process.exit(1);
  }
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down gracefully (no new requests accepted, in-flight requests allowed to finish)...`);

  const forceExitTimer = setTimeout(() => {
    console.error('Graceful shutdown timed out after 10s; forcing exit.');
    process.exit(1);
  }, 10_000);
  forceExitTimer.unref();

  server.close(async (err) => {
    if (err) console.error('Error while closing HTTP server:', err);
    try {
      await pool.end();
      console.log('Database pool closed cleanly. Exiting.');
      process.exit(err ? 1 : 0);
    } catch (poolErr) {
      console.error('Error while closing database pool:', poolErr);
      process.exit(1);
    }
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
