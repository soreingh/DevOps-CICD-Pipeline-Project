/**
 * Tests for the live Prometheus/Grafana probe service, using real local HTTP
 * servers on ephemeral ports (no mocking of the network stack).
 */
const http = require('node:http');

const {
  getLiveObservabilityStatus,
  resetCacheForTests,
} = require('../src/services/liveStatus');

/** Start a local HTTP server and resolve with { server, url }. */
function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

const originalEnv = { ...process.env };

afterEach(() => {
  process.env.PROMETHEUS_URL = originalEnv.PROMETHEUS_URL;
  process.env.GRAFANA_URL = originalEnv.GRAFANA_URL;
  process.env.LIVE_STATUS_TIMEOUT_MS = originalEnv.LIVE_STATUS_TIMEOUT_MS;
  delete process.env.PROMETHEUS_URL;
  delete process.env.GRAFANA_URL;
  delete process.env.LIVE_STATUS_TIMEOUT_MS;
  resetCacheForTests();
});

describe('getLiveObservabilityStatus', () => {
  test('healthy endpoints report Scraping / Available', async () => {
    const ok = await startServer((req, res) => {
      res.writeHead(200);
      res.end('ready');
    });

    process.env.PROMETHEUS_URL = ok.url;
    process.env.GRAFANA_URL = ok.url;

    const status = await getLiveObservabilityStatus();
    expect(status).toEqual({
      prometheusStatus: 'Scraping',
      grafanaStatus: 'Available',
    });

    await closeServer(ok.server);
  });

  test('non-2xx responses report Unavailable', async () => {
    const failing = await startServer((req, res) => {
      res.writeHead(500);
      res.end('boom');
    });

    process.env.PROMETHEUS_URL = failing.url;
    process.env.GRAFANA_URL = failing.url;

    const status = await getLiveObservabilityStatus();
    expect(status).toEqual({
      prometheusStatus: 'Unavailable',
      grafanaStatus: 'Unavailable',
    });

    await closeServer(failing.server);
  });

  test('unreachable endpoints report Unavailable', async () => {
    // Grab an ephemeral port, then close it so nothing is listening.
    const gone = await startServer(() => {});
    await closeServer(gone.server);

    process.env.PROMETHEUS_URL = gone.url;
    process.env.GRAFANA_URL = gone.url;

    const status = await getLiveObservabilityStatus();
    expect(status).toEqual({
      prometheusStatus: 'Unavailable',
      grafanaStatus: 'Unavailable',
    });
  });

  test('endpoints slower than the probe timeout report Unavailable', async () => {
    // Server accepts the connection but never responds; probe must time out.
    const silent = await startServer(() => {
      /* never write a response */
    });

    process.env.PROMETHEUS_URL = silent.url;
    process.env.GRAFANA_URL = silent.url;
    process.env.LIVE_STATUS_TIMEOUT_MS = '100';

    const status = await getLiveObservabilityStatus();
    expect(status).toEqual({
      prometheusStatus: 'Unavailable',
      grafanaStatus: 'Unavailable',
    });

    await closeServer(silent.server);
  });

  test('results are cached: a second call within the TTL skips new probes', async () => {
    let hits = 0;
    const counting = await startServer((req, res) => {
      hits += 1;
      res.writeHead(200);
      res.end('ok');
    });

    process.env.PROMETHEUS_URL = counting.url;
    process.env.GRAFANA_URL = counting.url;

    await getLiveObservabilityStatus();
    const hitsAfterFirst = hits;
    const second = await getLiveObservabilityStatus();

    expect(hitsAfterFirst).toBe(2); // one probe per service
    expect(hits).toBe(hitsAfterFirst); // cache served the second call
    expect(second.prometheusStatus).toBe('Scraping');

    await closeServer(counting.server);
  });
});
