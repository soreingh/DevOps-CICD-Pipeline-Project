# Project Report — DevOps CI/CD Pipeline Project

> Full technical discovery report, produced 2026-07-15 after a complete repository and environment audit. **Status addendum 2026-07-16 below.**
> Companion documents: [RECOVERY-CHECKLIST.md](RECOVERY-CHECKLIST.md) · [RUNBOOK.md](RUNBOOK.md) · [ROADMAP.md](ROADMAP.md) · [SECURITY.md](SECURITY.md) · [DECISIONS.md](DECISIONS.md)

## Status addendum (2026-07-16)

The environment issues below are **resolved**: Kubernetes runs (multi-node), SonarQube is UP, and Jenkins job `pipeline-for-devops-monitoring-tool` has completed end-to-end builds — the app at :30080 shows real data (build #42, 2/2 pods, scans surfaced). Two developments since the audit:

1. **Quality gate fails honestly (build UNSTABLE):** the default "Sonar way" gate flags `new_coverage` 57.4% (< 80 — driven by 40% branch coverage on the fallback paths) and `new_security_hotspots_reviewed` 0% (< 100). Remediation paths: review hotspots in the SonarQube UI (minutes), and/or add branch-coverage tests (ROADMAP 2.7). The pipeline correctly continues in demo mode.
2. **Gate-reporting bug found and fixed:** when the gate returned ERROR, the Jenkinsfile skipped reading `sonar-qg.env` (the read sat after the failing `sh` inside `catchError`), so the dashboard fell back to the *Analysis* stage result and displayed **"Passed" for a failed gate**. The read now happens outside `catchError`. Cleanups in the same pass: removed a leftover AI-debug logging block from `wait-sonar-quality-gate.sh`, the stray empty root `package-lock.json`, the empty `.cursor/` directory, and fixed the README license link.

---

## Headline finding: the project was never lost

The working tree had been sitting on the stale `test` branch (June 6 prototype: hardcoded mock data on every page, `node_modules` committed to git). All real work — mock removal, security hardening, the full multi-stage pipeline — was already merged to `main` (July 9). `test` contained **zero unique commits**, so recovery was a clean `git checkout main` with nothing to rewrite.

| Branch | Tip | State |
|--------|-----|-------|
| `main` | `10c5f60` (Jul 9) | ✅ Current, complete, hardened — **use this** |
| `dev` | `9eb49ab` (Jun 27) | main + 1 trivial Jenkinsfile echo-line fix |
| `test` | `345e44c` (Jun 6) | Stale mock prototype; 0 unique commits; safe to fast-forward |

---

## 1. Project purpose

A **local DevSecOps CI/CD lab** demonstrating end-to-end pipeline tooling — Jenkins, Trivy, SonarQube, Docker, Kubernetes, Prometheus, Grafana — on a single laptop. The Node.js "DevOps Monitoring Portal" app is a deliberately small deploy target whose dashboard **surfaces real pipeline output** (scan results, build history, pod counts). The pipeline is the product; the app is the demo vehicle.

## 2. Current architecture

```text
┌──────────────────────────── macOS laptop ────────────────────────────┐
│                                                                      │
│  Jenkins (brew, :8080) ──orchestrates──► Docker build/scan           │
│      │                                                               │
│      │ sonar-scanner                    SonarQube (Docker, :9000)    │
│      │ trivy fs / trivy image           Trivy CLI (brew)             │
│      ▼                                                               │
│  ┌────────────── Docker Desktop Kubernetes ──────────────┐           │
│  │  Deployment: devops-monitoring-portal (2 replicas)    │           │
│  │    • non-root, resource-limited, /health probes       │           │
│  │    • reads /data/pipeline-status.json (ConfigMap)     │◄── post   │
│  │  Service: LoadBalancer/NodePort → localhost:30080     │    always │
│  │                                                       │           │
│  │  Prometheus (:9091) ──scrapes──► app /metrics         │           │
│  │  Grafana (:3030) ──queries──► Prometheus              │           │
│  └───────────────────────────────────────────────────────┘           │
│                                                                      │
│  Browser: :30080 app · :9091 Prometheus · :3030 Grafana              │
│           :8080 Jenkins · :9000 SonarQube                            │
└──────────────────────────────────────────────────────────────────────┘
```

**Data flow after each build:** Jenkins `post always` collects stage results (wfapi), build history (Jenkins API), Trivy JSON summaries, and pod counts → generates `pipeline-status.json` → publishes it as the `pipeline-status` ConfigMap → restarts app pods → the dashboard shows the real last run. Prometheus/Grafana dashboard cards are probed live on page load (`src/services/liveStatus.js`, 2s timeout, 30s cache).

## 3. Technologies used

| Layer | Technology |
|-------|-----------|
| App | Node.js 20 (Alpine), Express 4, EJS, helmet |
| Tests | Jest + Supertest (53 tests across 5 suites, ~100% coverage → SonarQube) |
| CI/CD | Jenkins LTS (declarative pipeline, 17 stages + post) |
| Security | Trivy (FS + image), SonarQube community (+ quality-gate poll) |
| Containers | Docker Desktop, non-root image, `imagePullPolicy: Never` + `ctr` image import |
| Orchestration | Kubernetes (Docker Desktop), Deployments/Services/ConfigMaps |
| Observability | Prometheus v2.54.1 (in-cluster), Grafana 11.2.0 (provisioned dashboard + datasource) |

## 4. Application flow

- `GET /` — dashboard; merges ConfigMap snapshot (`pipelineStatus.getDashboardCards()`) with live Prometheus/Grafana probes.
- `GET /health` — JSON for K8s probes and smoke tests (HTML for browsers via content negotiation).
- `GET /metrics` — Prometheus exposition; real request counter (middleware), real pod/build counts from the snapshot.
- `GET /security` — Trivy FS/image + SonarQube gate results and vulnerability counts from the last build.
- `GET /deployments` — Jenkins build history from the last build.
- `GET /api/pipeline-status` — raw snapshot JSON (`dataAvailable: false` before the first pipeline run).

Graceful degradation everywhere: missing ConfigMap → "Unknown / No pipeline data yet" fallbacks; unreachable Prometheus/Grafana → "Unavailable". No fake data on `main`.

## 5. CI/CD pipeline flow

Clean Workspace → Checkout (shallow, retry 2) → **Preflight** (fail-fast tool/cluster checks) → **Gitleaks secret scan** (checkout + git history, report archived) → **Trivy FS scan** (before `npm ci`, so findings reflect source not node_modules) → `npm ci` → **Unit tests** → **SonarQube analysis** → **Quality gate poll** (ERROR ⇒ UNSTABLE, never aborts — demo mode) → **Docker build** (`:${BUILD_NUMBER}` + `:latest`) → **Trivy image scan** → **Load image into K8s node** (`docker save | ctr import`) → **Deploy** (apply + `kubectl set image` rolling update, app + monitoring) → **Verify Deployment** (pod counts → `k8s-pods.env`) → **Smoke test** (in-cluster `/health`) → **Verify Monitoring** (Prometheus query + Grafana health = build gates) → **Verify Local Access** (localhost LBs, warn-only for app) → **post always** (snapshot → ConfigMap → rollout restart; archive Trivy reports).

## 6. Infrastructure architecture

Everything local, IaC via Kubernetes YAML in `devops-monitoring-portal/kubernetes/`:
- App: Deployment (2 replicas, securityContext, resources, probes) + LoadBalancer service (30080).
- Monitoring: Prometheus (ConfigMap-driven scrape of the app every 15s, LB :9091) and Grafana (provisioned datasource + "DevOps Monitoring Portal" dashboard via ConfigMaps, LB :3030).
- `pipeline-status` ConfigMap: seed manifest in git; overwritten by Jenkins after every build; mounted read-only at `/data`, `optional: true`.
- Port design deliberately avoids the host: cluster Prometheus on 9091 (host brew Prometheus keeps 9090), cluster Grafana on 3030 (host brew Grafana keeps 3000).

No Terraform/Helm in use (a `terraform` CLI exists on the machine but nothing in-repo uses it).

## 7. Security architecture

**In place on `main`:**
- Non-root container (`USER app`), `NODE_ENV=production`, `npm ci --omit=dev`, explicit `COPY` of only `src/ views/ public/`.
- K8s `securityContext`: `runAsNonRoot: true`, uid/gid 1000, `fsGroup`.
- Resource requests/limits on the app; probe timeouts everywhere.
- helmet security headers in the Express app.
- Trivy FS + image scans each build; SonarQube static analysis + quality gate.
- SonarQube token held in Jenkins credentials (not in the repo); no hardcoded secrets found in tracked code.
- Gitleaks history scan (all 32 commits, v8.30.1): **no leaks** — one false positive (`${SONAR_AUTH_TOKEN}` shell-variable reference) allowlisted in `.gitleaks.toml`. A "Gitleaks Secret Scan" pipeline stage now runs every build.
- `.gitignore` covers env files, keys, scan reports, generated data.

**Gaps (see [ROADMAP.md](ROADMAP.md)):** Grafana `admin/admin` in the manifest; base images not digest-pinned; no `readOnlyRootFilesystem` / capability drop / seccompProfile; no NetworkPolicies; no resource limits on Prometheus/Grafana pods; Trivy and gitleaks non-gating (`--exit-code 0`, deliberate demo choice); no SBOM, image signing, or DAST.

## 8. Monitoring stack

- In-cluster Prometheus scrapes `app /metrics` every 15s (`app_uptime_seconds`, `app_requests_total`, `app_health_status`, `app_kubernetes_pods_ready`, …).
- Grafana auto-provisions the Prometheus datasource and the "DevOps Monitoring Portal" dashboard from ConfigMaps.
- The pipeline's **Verify Monitoring** stage *fails the build* if Prometheus can't return `app_uptime_seconds` or Grafana is unhealthy — observability is a gate, not an afterthought.
- Host-level brew Prometheus (9090) and Grafana (3000) also run on this laptop but are **not part of the project** (only scrape themselves). They can be stopped or ignored.

## 9. Current limitations

- Single-node, single-laptop scope by design; no registry (image import via `ctr`), no staged environments, no GitOps.
- `app_requests_total` is an in-memory, per-process counter — with 2 replicas, scrapes alternate between pods and the value resets on restart.
- `liveStatus.js` probe URLs are hardcoded K8s service DNS names — resolve only in-cluster (local runs correctly degrade to "Unavailable").
- Quality/security gates run in "report-only/UNSTABLE" demo mode.
- SonarQube must be started manually before a pipeline run.

## 10. Technical debt

- `test` and `dev` branches lag `main` (test by 30+ commits) — sync or delete them (ROADMAP 1.2).
- ~~Jest branch coverage 40%~~ — **fixed 2026-07-16**: 53 tests, 100% statements/lines, ~99% branches; probe URLs/timeout made env-configurable for testability (ROADMAP 1.4 + 2.7 done).
- SonarQube security hotspots unreviewed (0%) — a UI task, minutes of work; written analysis and justification in [SECURITY.md](SECURITY.md#security-hotspot-analysis).
- ~~Debug-logging block in `wait-sonar-quality-gate.sh`~~, ~~stray root `package-lock.json`~~, ~~README license link~~ — **fixed 2026-07-16**.

## 11. Mock implementations

**None on `main`.** All mock data lives only on the stale `test` branch (hardcoded dashboard cards, fake build history, fake scan results). On `main`, every page reads real pipeline output or degrades honestly ("Unknown", "No pipeline data yet", "Unavailable"). The only static values are the *seed* ConfigMap (all-zero/Unknown initial state, overwritten by the first build) and test fixtures — both legitimate.

## 12. Incomplete areas

- No `.env.example` (only two env vars exist: `PORT`, `PIPELINE_STATUS_PATH` — documented in the runbook).
- Ubuntu path in `steps.md` is described but less battle-tested than macOS.

## 13. Risks

| Risk | Impact | Mitigation |
|------|--------|-----------|
| Docker Desktop K8s disabled (current state: kubeconfig has no contexts) | Pipeline fails at Preflight | Recovery checklist step 1 |
| SonarQube container OOM-killed (exit 137, observed 3×) | Analysis stage fails | Raise Docker Desktop memory; restart container before demo |
| Jenkins job config drift (Script Path / branch / tool names) | Job fails before stage 1 | Verify job config (checklist step 4) |
| brew Grafana holds :3000 | Local `npm start` collides | Use `PORT=3100` locally |
| `latest` + `imagePullPolicy: Never` | Stale code if image-load skipped | Pipeline handles it; manual deploys must run `load-image-k8s.sh` |

## 14. Missing production features

Registry-backed image delivery, immutable digests, GitOps CD (Argo/Flux), staging environments, Alertmanager + alert rules, log aggregation, HPA, TLS/ingress, secret manager integration, SBOM + image signing (cosign), DAST, license compliance scanning. All intentional demo-scope exclusions — prioritized in [ROADMAP.md](ROADMAP.md).

---

## Production readiness assessment

**For its stated purpose — a local DevSecOps portfolio lab — the project is in excellent shape**: real data flow end to end, security-conscious defaults, fail-fast verification gates, and honest degradation. Verified 2026-07-16: `npm ci && npm test` → **53/53 passing** (100% statements/lines, ~99% branches), `npm audit --omit=dev` → **0 vulnerabilities**.

It is **not** a production system, and does not pretend to be: gates are report-only, there is no registry/GitOps/alerting, and one metric is per-process. The README's "Design choices (demo vs production)" table documents each gap deliberately — the right engineering posture for a lab.

**Grade: demo-ready once the environment is recovered** (Kubernetes re-enabled, SonarQube restarted — see [RECOVERY-CHECKLIST.md](RECOVERY-CHECKLIST.md)).
