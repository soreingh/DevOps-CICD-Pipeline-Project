/**
 * Route-level behavior not covered by the happy-path suite in app.test.js:
 * content negotiation, uptime formatting, badge classes, metric fallbacks,
 * and the last-resort error handler.
 */
const path = require('node:path');

process.env.PIPELINE_STATUS_PATH = path.join(
  __dirname,
  'fixtures/pipeline-status.json',
);

const request = require('supertest');

describe('health page content negotiation', () => {
  const app = require('../src/app');

  test('GET /health with Accept text/html renders the HTML page', async () => {
    const response = await request(app).get('/health').set('Accept', 'text/html');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.text).toContain('healthy');
  });
});

describe('uptime formatting on the metrics page', () => {
  const { getMetricsSnapshot } = require('../src/routes/metrics');

  afterEach(() => jest.restoreAllMocks());

  function snapshotAtUptime(seconds) {
    jest.spyOn(process, 'uptime').mockReturnValue(seconds);
    return getMetricsSnapshot();
  }

  test.each([
    [42, '42s'],
    [120, '2m'],
    [125, '2m 5s'],
    [7200, '2h'],
    [7500, '2h 5m'],
  ])('%d seconds formats as "%s"', (seconds, expected) => {
    expect(snapshotAtUptime(seconds).uptimeFormatted).toBe(expected);
  });
});

describe('health payload environment label', () => {
  const app = require('../src/app');

  test('reports "development" when NODE_ENV is unset', async () => {
    const previous = process.env.NODE_ENV;
    delete process.env.NODE_ENV;

    const response = await request(app).get('/health');
    process.env.NODE_ENV = previous;

    expect(response.body.environment).toBe('development');
  });
});

describe('Prometheus exposition text', () => {
  const { buildMetricsText } = require('../src/routes/metrics');

  test('builds from a fresh snapshot when called without arguments', () => {
    const text = buildMetricsText();

    expect(text).toContain('app_info{service="devops-monitoring-portal"');
    expect(text).toMatch(/app_uptime_seconds \d+/);
  });
});

describe('security page badge classes', () => {
  test('failed and unknown scans render failed/warning badges', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'badge-test-'));
    const snapshotFile = path.join(tmp, 'snapshot.json');
    fs.writeFileSync(
      snapshotFile,
      JSON.stringify({
        buildNumber: 50,
        timestamp: '2026-07-16T10:00:00.000Z',
        stages: [],
        security: {
          trivyFilesystem: 'Passed',
          trivyImage: 'Failed',
          sonarQube: 'Unknown',
          vulnerabilities: { critical: 0, high: 0, medium: 0 },
        },
        kubernetes: { podsReady: 2, podsTotal: 2, status: 'Healthy' },
      }),
    );

    const previous = process.env.PIPELINE_STATUS_PATH;
    process.env.PIPELINE_STATUS_PATH = snapshotFile;
    let isolatedApp;
    jest.isolateModules(() => {
      isolatedApp = require('../src/app');
    });
    process.env.PIPELINE_STATUS_PATH = previous;

    const response = await request(isolatedApp).get('/security');
    expect(response.status).toBe(200);
    expect(response.text).toContain('badge-success');
    expect(response.text).toContain('badge-failed');
    expect(response.text).toContain('badge-warning');

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('metrics store fallbacks without pipeline data', () => {
  test('deploymentsTotal defaults to 1 when no build has run', () => {
    const previous = process.env.PIPELINE_STATUS_PATH;
    process.env.PIPELINE_STATUS_PATH = path.join(
      __dirname,
      'fixtures/does-not-exist.json',
    );
    let store;
    jest.isolateModules(() => {
      store = require('../src/metrics/store');
    });
    process.env.PIPELINE_STATUS_PATH = previous;

    const snapshot = store.getSnapshot();
    expect(snapshot.deploymentsTotal).toBe(1);
    expect(snapshot.podsReady).toBe(0);
    expect(snapshot.securityScan.label).toBe('Unknown');
  });
});

describe('last-resort error handler', () => {
  const errorHandler = require('../src/middleware/errorHandler');

  function fakeResponse() {
    return {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
      send(payload) {
        this.body = payload;
        return this;
      },
    };
  }

  afterEach(() => jest.restoreAllMocks());

  test('API requests receive a JSON 500 without error details', () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = fakeResponse();

    errorHandler(new Error('secret internals'), { path: '/api/pipeline-status' }, res, () => {});

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
  });

  test('page requests receive a plain-text 500 without error details', () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = fakeResponse();

    errorHandler(new Error('secret internals'), { path: '/' }, res, () => {});

    expect(res.statusCode).toBe(500);
    expect(res.body).toBe('Internal Server Error');
    expect(String(res.body)).not.toContain('secret internals');
  });

  test('a route failure flows through the app to a 500 page response', async () => {
    jest.resetModules();
    jest.doMock('../src/services/liveStatus', () => ({
      getLiveObservabilityStatus: jest.fn().mockRejectedValue(new Error('probe exploded')),
    }));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const appWithFailingProbe = require('../src/app');
    const response = await request(appWithFailingProbe).get('/');

    expect(response.status).toBe(500);
    expect(response.text).toBe('Internal Server Error');
    expect(response.text).not.toContain('probe exploded');

    jest.dontMock('../src/services/liveStatus');
    jest.resetModules();
  });
});
