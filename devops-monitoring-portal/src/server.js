/**
 * Production entry point — binds the app to a network port and handles
 * graceful shutdown (SIGTERM from Kubernetes rolling updates, SIGINT locally).
 * Tests import startServer with injected dependencies; `npm start` runs this
 * file directly, which boots the real app at the bottom.
 */
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

function startServer({
  app,
  port,
  exit = process.exit,
  shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
}) {
  const server = app.listen(port, () => {
    console.log(`DevOps Monitoring Portal running at http://localhost:${server.address().port}`);
  });

  function shutdown(signal) {
    console.log(`Received ${signal}, shutting down gracefully...`);

    const forceExitTimer = setTimeout(() => {
      console.error('Shutdown timeout reached, forcing exit');
      exit(1);
    }, shutdownTimeoutMs);
    forceExitTimer.unref();

    server.close((err) => {
      clearTimeout(forceExitTimer);
      if (err) {
        console.error('Error during shutdown:', err);
        return exit(1);
      }
      console.log('HTTP server closed');
      exit(0);
    });
  }

  return { server, shutdown };
}

module.exports = { startServer };

/* istanbul ignore next -- process bootstrap: exercised by running the app, not by unit tests */
if (require.main === module) {
  const app = require('./app');
  const { shutdown } = startServer({ app, port: process.env.PORT || 3000 });

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
