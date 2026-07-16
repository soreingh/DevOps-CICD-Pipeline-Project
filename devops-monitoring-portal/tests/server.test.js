/**
 * Graceful-shutdown behavior of the HTTP entry point — the contract Kubernetes
 * relies on during rolling updates (SIGTERM → drain → exit 0; hang → forced exit 1).
 */
const net = require('node:net');

const { startServer } = require('../src/server');
const app = require('../src/app');

/** Wait until the server is accepting connections. */
function whenListening(server) {
  return new Promise((resolve) => server.on('listening', resolve));
}

/** Collect exit codes instead of terminating the test process. */
function fakeExit() {
  const calls = [];
  const exit = (code) => calls.push(code);
  exit.calls = calls;
  return exit;
}

describe('startServer graceful shutdown', () => {
  afterEach(() => jest.restoreAllMocks());

  test('clean shutdown closes the server and exits 0', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const exit = fakeExit();
    const { server, shutdown } = startServer({ app, port: 0, exit });
    await whenListening(server);

    shutdown('SIGTERM');
    await new Promise((resolve) => server.on('close', resolve));

    expect(exit.calls).toEqual([0]);
  });

  test('shutdown of an already-closed server exits 1', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const exit = fakeExit();
    const { server, shutdown } = startServer({ app, port: 0, exit });
    await whenListening(server);
    await new Promise((resolve) => server.close(resolve));

    shutdown('SIGTERM');
    await new Promise((resolve) => setImmediate(resolve));

    expect(exit.calls).toEqual([1]);
  });

  test('a hanging connection triggers the forced-exit timeout with code 1', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const exit = fakeExit();
    const { server, shutdown } = startServer({
      app,
      port: 0,
      exit,
      shutdownTimeoutMs: 50,
    });
    await whenListening(server);

    // Hold an ACTIVE connection open: an incomplete HTTP request keeps the
    // socket busy, so server.close() cannot finish. (Idle sockets don't work —
    // Node ≥19 destroys them automatically during close().) Wait until the
    // server has actually received the partial request before shutting down.
    const receivedPartialRequest = new Promise((resolve) => {
      server.on('connection', (serverSocket) => serverSocket.once('data', resolve));
    });
    const { port } = server.address();
    const socket = net.connect(port, '127.0.0.1');
    socket.on('error', () => {}); // expected reset when the server force-exits
    await new Promise((resolve) => socket.on('connect', resolve));
    socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n'); // headers never finished
    await receivedPartialRequest;

    shutdown('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(exit.calls).toContain(1);

    socket.destroy();
    await new Promise((resolve) => server.close(() => resolve()));
  });
});
