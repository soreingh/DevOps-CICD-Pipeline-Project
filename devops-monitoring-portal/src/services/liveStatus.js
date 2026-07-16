const http = require('node:http');

// Probe targets and timeout are env-configurable (12-factor): defaults match the
// in-cluster Kubernetes service DNS names; local/dev runs can point elsewhere.
// Plain HTTP is intentional here — pod-to-service traffic inside a local
// single-machine cluster, probing unauthenticated readiness endpoints that carry
// no sensitive data (see docs/SECURITY.md, "Security hotspot analysis").
const DEFAULT_PROMETHEUS_URL = 'http://prometheus-service:9091/-/ready';
const DEFAULT_GRAFANA_URL = 'http://grafana-service:3030/api/health';
const DEFAULT_TIMEOUT_MS = 2000;
const CACHE_TTL_MS = 30_000;

let cachedResult = null;
let cachedAt = 0;

function probeTimeoutMs() {
  const parsed = Number.parseInt(process.env.LIVE_STATUS_TIMEOUT_MS, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
}

function probe(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(probeTimeoutMs(), () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function fetchLiveObservabilityStatus() {
  const [prometheusOk, grafanaOk] = await Promise.all([
    probe(process.env.PROMETHEUS_URL || DEFAULT_PROMETHEUS_URL),
    probe(process.env.GRAFANA_URL || DEFAULT_GRAFANA_URL),
  ]);

  return {
    prometheusStatus: prometheusOk ? 'Scraping' : 'Unavailable',
    grafanaStatus: grafanaOk ? 'Available' : 'Unavailable',
  };
}

async function getLiveObservabilityStatus() {
  const now = Date.now();
  if (cachedResult && now - cachedAt < CACHE_TTL_MS) {
    return cachedResult;
  }

  cachedResult = await fetchLiveObservabilityStatus();
  cachedAt = now;
  return cachedResult;
}

/** Reset the probe cache — used by tests only. */
function resetCacheForTests() {
  cachedResult = null;
  cachedAt = 0;
}

module.exports = {
  getLiveObservabilityStatus,
  resetCacheForTests,
};
