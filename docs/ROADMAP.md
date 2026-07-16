# Improvement Roadmap

> Prioritized after the 2026-07-15 full audit ([PROJECT-REPORT.md](PROJECT-REPORT.md)). Effort: S < 1h · M = half-day · L = 1–2 days.

## P0 — Critical (blocks the demo)

These are environment recovery items, not code — tracked in [RECOVERY-CHECKLIST.md](RECOVERY-CHECKLIST.md):

| # | Item | Why | Effort |
|---|------|-----|--------|
| 0.1 | Re-enable Docker Desktop Kubernetes | kubeconfig currently has no contexts; every deploy/verify stage fails at Preflight without it | S |
| 0.2 | Restart SonarQube with ≥ 6 GB Docker memory | container OOM-killed 3× (exit 137); Sonar stages fail while it's down | S |
| 0.3 | One green pipeline run before presenting | populates the dashboard ConfigMap with today's real data | S |

## P1 — High priority

| # | Item | Why / Impact | Difficulty | Effort | Depends on |
|---|------|--------------|-----------|--------|-----------|
| 1.1 | ~~Gitleaks secret-scanning stage~~ ✅ done (this change) | completes the DevSecOps triad: SAST (Sonar) + SCA/container (Trivy) + secrets (gitleaks) | low | S | `brew install gitleaks` |
| 1.2 | Sync `dev` and `test` branches to `main` | prevents a repeat of the "lost work" incident — the stale `test` checkout was the entire outage | low | S | push access |
| 1.3 | Replace Grafana `admin/admin` env values with a K8s Secret | credentials in a tracked manifest; trivially fixed with `envFrom: secretRef` | low | S | — |
| 1.4 | Make `liveStatus.js` probe URLs env-configurable (`PROMETHEUS_URL`, `GRAFANA_URL`) | currently hardcoded cluster DNS; enables local/dev probing and follows 12-factor config | low | S | — |
| 1.5 | Pin base images by digest (`node:20-alpine@sha256:…`, Prometheus, Grafana) | supply-chain integrity + reproducible builds; Trivy results stop drifting under you | low | S | — |

## P2 — Medium priority

| # | Item | Why / Impact | Difficulty | Effort | Depends on |
|---|------|--------------|-----------|--------|-----------|
| 2.1 | Replace hand-rolled metrics with `prom-client` | `app_requests_total` is per-process/in-memory → wrong across 2 replicas, resets on restart; prom-client adds default Node metrics + proper registry | medium | M | — |
| 2.2 | Tighten container securityContext (`readOnlyRootFilesystem`, `capabilities: drop [ALL]`, `seccompProfile: RuntimeDefault`, `allowPrivilegeEscalation: false`) | CIS/K8s hardening baseline; app writes nothing to disk so it's low-risk | low | S | verify EJS/view caching writes nothing |
| 2.3 | Resource requests/limits for Prometheus + Grafana pods | currently unbounded; they can starve the app on a small cluster | low | S | — |
| 2.4 | NetworkPolicies (default-deny + explicit app↔Prometheus↔Grafana flows) | zero-trust posture inside the cluster | medium | M | — |
| 2.5 | SBOM generation (`trivy sbom` / CycloneDX) archived per build | supply-chain transparency; talking point for interviews | low | S | — |
| 2.6 | Remove leftover debug-log block in `scripts/wait-sonar-quality-gate.sh`; delete stray empty root `package-lock.json`; fix README license link | dead code / repo hygiene | low | S | — |
| 2.7 | Raise Jest branch coverage (currently ~40%) — fallback paths in `pipelineStatus.js`, probe failures in `liveStatus.js` | the graceful-degradation logic is the app's core value; it deserves tests | medium | M | — |

## P3 — Nice to have

| # | Item | Why / Impact | Difficulty | Effort | Depends on |
|---|------|--------------|-----------|--------|-----------|
| 3.1 | GitHub Actions mirror of the pipeline (lint/test/scan on PR) | CI feedback without the laptop; showcases a second CI system | medium | M | GitHub repo settings |
| 3.2 | Local registry (or GHCR) + immutable digest deploys, drop `imagePullPolicy: Never` | closer to production image delivery; removes the `ctr import` workaround | medium | M | registry choice |
| 3.3 | Alertmanager + basic alert rules (app down, scrape failing) | completes the observability story | medium | M | 2.3 |
| 3.4 | Image signing with cosign + verify step in deploy | supply-chain integrity end to end | medium | M | 3.2 |
| 3.5 | Gate promotion on quality/security (`--exit-code 1`, `abortPipeline`) behind a pipeline parameter | keeps demo mode as default but shows you know where the real gates go | low | S | — |
| 3.6 | DAST stage (OWASP ZAP baseline scan against :30080) | rounds out OWASP coverage beyond SAST/SCA | medium | M | — |

## Explicitly not planned

- Terraform/Helm conversion — YAML manifests are the right size for this lab; converting adds complexity without new learning value (KISS/YAGNI).
- Multi-node / cloud deployment — out of scope for a laptop portfolio project; the README's demo-vs-production table already tells that story.
