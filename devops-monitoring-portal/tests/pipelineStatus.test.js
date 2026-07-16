/**
 * Unit tests for the pipeline snapshot service — the graceful-degradation core.
 * Each scenario loads the module fresh against a purpose-built snapshot file so
 * the module-level STATUS_PATH constant picks up the right fixture.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let tmpDir;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-status-test-'));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** Load a fresh copy of the service reading the given snapshot object. */
function serviceWithSnapshot(snapshot, { raw = false } = {}) {
  const file = path.join(
    tmpDir,
    `snapshot-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
  );
  fs.writeFileSync(file, raw ? snapshot : JSON.stringify(snapshot));
  return serviceWithStatusPath(file);
}

/** Load a fresh copy of the service pointed at an arbitrary path. */
function serviceWithStatusPath(statusPath) {
  const previous = process.env.PIPELINE_STATUS_PATH;
  process.env.PIPELINE_STATUS_PATH = statusPath;
  let service;
  jest.isolateModules(() => {
    service = require('../src/services/pipelineStatus');
  });
  process.env.PIPELINE_STATUS_PATH = previous;
  return service;
}

describe('loadPipelineStatus fallbacks', () => {
  test('missing snapshot file yields fallback marked _missing', () => {
    const service = serviceWithStatusPath(path.join(tmpDir, 'does-not-exist.json'));
    const data = service.loadPipelineStatus();

    expect(data._missing).toBe(true);
    expect(data.buildNumber).toBe(0);
    expect(data.security.trivyFilesystem).toBe('Unknown');
    expect(data.kubernetes.podsReady).toBe(0);
  });

  test('corrupt snapshot JSON yields fallback marked _missing', () => {
    const service = serviceWithSnapshot('{ this is not JSON', { raw: true });
    const data = service.loadPipelineStatus();

    expect(data._missing).toBe(true);
    expect(data.result).toBe('UNKNOWN');
  });
});

describe('getDashboardCards', () => {
  test('no pipeline data yet: honest Unknown states, version without build suffix', () => {
    const service = serviceWithStatusPath(path.join(tmpDir, 'absent.json'));
    const cards = service.getDashboardCards();

    expect(cards.applicationStatus).toBe('Unknown');
    expect(cards.lastDeployment).toBe('No pipeline data yet');
    expect(cards.jenkinsStatus).toBe('Unknown');
    expect(cards.dockerStatus).toBe('Unknown');
    expect(cards.currentVersion).toBe('v1.0.0');
    expect(cards.lastPipelineAt).toBe('Never');
  });

  test('unhealthy pods with data present: Degraded application status', () => {
    const service = serviceWithSnapshot({
      buildNumber: 7,
      version: '1.0.0',
      timestamp: '2026-07-16T10:00:00.000Z',
      stages: [{ name: 'Docker Build', status: 'SUCCESS' }],
      kubernetes: { podsReady: 0, podsTotal: 2, status: 'Degraded' },
    });
    const cards = service.getDashboardCards();

    expect(cards.applicationStatus).toBe('Degraded');
    expect(cards.dockerStatus).toBe('Running');
    expect(cards.jenkinsStatus).toBe('Online');
    expect(cards.currentVersion).toBe('v1.0.0 (build #7)');
  });

  test('failed deploy stage maps to Failed; failed Docker Build maps to Stopped', () => {
    const service = serviceWithSnapshot({
      buildNumber: 8,
      stages: [
        { name: 'Docker Build', status: 'FAILURE' },
        { name: 'Deploy to Local Kubernetes', status: 'FAILURE' },
      ],
      kubernetes: { podsReady: 0, podsTotal: 0, status: 'Unknown' },
    });
    const cards = service.getDashboardCards();

    expect(cards.lastDeployment).toBe('Failed');
    expect(cards.dockerStatus).toBe('Stopped');
  });

  test('data present but Docker Build stage absent maps to Not run', () => {
    const service = serviceWithSnapshot({
      buildNumber: 9,
      stages: [{ name: 'Unit Test', status: 'SUCCESS' }],
      kubernetes: { podsReady: 0, podsTotal: 0, status: 'Unknown' },
    });

    expect(service.getDashboardCards().dockerStatus).toBe('Not run');
  });

  test('deploy stage statuses map to human labels (UNSTABLE, ABORTED, unknown)', () => {
    const statuses = [
      ['UNSTABLE', 'Unstable'],
      ['ABORTED', 'Aborted'],
      ['SOMETHING_ELSE', 'SOMETHING_ELSE'],
      [null, 'Unknown'],
    ];

    for (const [raw, label] of statuses) {
      const service = serviceWithSnapshot({
        buildNumber: 10,
        stages: [{ name: 'Deploy to Local Kubernetes', status: raw }],
        kubernetes: { podsReady: 0, podsTotal: 0, status: 'Unknown' },
      });
      expect(service.getDashboardCards().lastDeployment).toBe(label);
    }
  });
});

describe('security aggregation', () => {
  const base = {
    buildNumber: 11,
    timestamp: '2026-07-16T10:00:00.000Z',
    stages: [],
    kubernetes: { podsReady: 2, podsTotal: 2, status: 'Healthy' },
  };

  test('any Failed scan dominates the aggregate', () => {
    const service = serviceWithSnapshot({
      ...base,
      security: {
        trivyFilesystem: 'Passed',
        trivyImage: 'Failed',
        sonarQube: 'Passed',
        vulnerabilities: { critical: 1, high: 0, medium: 0 },
      },
    });

    expect(service.getDashboardCards().securityScanStatus).toBe('Failed');
    expect(service.getSecurityScanMetric().value).toBe(0);
  });

  test('Skipped without failures reports Skipped', () => {
    const service = serviceWithSnapshot({
      ...base,
      security: {
        trivyFilesystem: 'Passed',
        trivyImage: 'Skipped',
        sonarQube: 'Passed',
        vulnerabilities: { critical: 0, high: 0, medium: 0 },
      },
    });

    expect(service.getDashboardCards().securityScanStatus).toBe('Skipped');
  });

  test('mixed non-terminal states report Unknown', () => {
    const service = serviceWithSnapshot({
      ...base,
      security: {
        trivyFilesystem: 'Passed',
        trivyImage: 'Unknown',
        sonarQube: 'Passed',
        vulnerabilities: { critical: 0, high: 0, medium: 0 },
      },
    });

    expect(service.getDashboardCards().securityScanStatus).toBe('Unknown');
  });
});

describe('getSecuritySummary', () => {
  test('formats the last scan time from the snapshot timestamp', () => {
    const service = serviceWithSnapshot({
      buildNumber: 12,
      timestamp: '2026-07-16T10:00:00.000Z',
      stages: [],
      security: {
        trivyFilesystem: 'Passed',
        trivyImage: 'Passed',
        sonarQube: 'Failed',
        vulnerabilities: { critical: 0, high: 3, medium: 1 },
      },
      kubernetes: { podsReady: 2, podsTotal: 2, status: 'Healthy' },
    });
    const summary = service.getSecuritySummary();

    expect(summary.scans.sonarQubeQualityGate).toBe('Failed');
    expect(summary.vulnerabilities.high).toBe(3);
    expect(summary.lastScan).not.toBe('No scan data yet');
  });

  test('reports "No scan data yet" when no timestamp exists', () => {
    const service = serviceWithStatusPath(path.join(tmpDir, 'nope.json'));

    expect(service.getSecuritySummary().lastScan).toBe('No scan data yet');
  });
});

describe('getBuildHistory', () => {
  test('empty when no pipeline has ever run', () => {
    const service = serviceWithStatusPath(path.join(tmpDir, 'never-ran.json'));

    expect(service.getBuildHistory()).toEqual([]);
  });

  test('synthesizes a single entry from the current build when history is empty', () => {
    const service = serviceWithSnapshot({
      buildNumber: 13,
      jobName: 'pipeline-for-devops-monitoring-tool',
      result: 'SUCCESS',
      timestamp: '2026-07-16T10:00:00.000Z',
      stages: [],
      kubernetes: { podsReady: 2, podsTotal: 2, status: 'Healthy' },
      buildHistory: [],
    });
    const history = service.getBuildHistory();

    expect(history).toHaveLength(1);
    expect(history[0].number).toBe(13);
    expect(history[0].status).toBe('Successful');
    expect(history[0].description).toBe('pipeline-for-devops-monitoring-tool');
  });

  test('synthesized entry falls back to a generic description without a job name', () => {
    const service = serviceWithSnapshot({
      buildNumber: 16,
      result: 'SUCCESS',
      stages: [],
      kubernetes: { podsReady: 2, podsTotal: 2, status: 'Healthy' },
      buildHistory: [],
    });

    expect(service.getBuildHistory()[0].description).toBe('Latest pipeline run');
  });

  test('prefers the explicit history list when present', () => {
    const service = serviceWithSnapshot({
      buildNumber: 14,
      stages: [],
      kubernetes: { podsReady: 2, podsTotal: 2, status: 'Healthy' },
      buildHistory: [{ number: 14, status: 'Successful', description: 'x' }],
    });

    expect(service.getBuildHistory()).toHaveLength(1);
    expect(service.getBuildHistory()[0].description).toBe('x');
  });
});

describe('configuration defaults', () => {
  test('snapshot path defaults to /data/pipeline-status.json when env is unset', () => {
    const previous = process.env.PIPELINE_STATUS_PATH;
    delete process.env.PIPELINE_STATUS_PATH;
    let service;
    jest.isolateModules(() => {
      service = require('../src/services/pipelineStatus');
    });
    process.env.PIPELINE_STATUS_PATH = previous;

    expect(service.STATUS_PATH).toBe(path.join('/data', 'pipeline-status.json'));
  });
});

describe('getKubernetesSnapshot', () => {
  test('exposes the kubernetes section of the snapshot', () => {
    const service = serviceWithSnapshot({
      buildNumber: 15,
      stages: [],
      kubernetes: { podsReady: 1, podsTotal: 2, status: 'Degraded' },
    });

    expect(service.getKubernetesSnapshot()).toEqual({
      podsReady: 1,
      podsTotal: 2,
      status: 'Degraded',
    });
  });
});
