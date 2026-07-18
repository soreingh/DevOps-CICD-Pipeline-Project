# CLAUDE.md — project context for AI agents and new engineers

## What this is

A **local DevSecOps CI/CD lab**: Jenkins builds, scans (Trivy, gitleaks, SonarQube), containerizes, and deploys a small Node.js app to Docker Desktop Kubernetes, with in-cluster Prometheus/Grafana observability. **The pipeline is the product; the app is a deliberately small deploy target** whose dashboard surfaces real pipeline output.

## Ground rules

- **`main` is the only source of truth.** `test` (mock-era prototype) and `dev` are stale historical branches. A past session got stranded on `test` and mistook a month of work as "lost." Verify `git branch --show-current` before concluding anything is missing.
- **No mock data.** Every UI value comes from the pipeline snapshot (ConfigMap), live probes, or degrades honestly ("Unknown", "No pipeline data yet"). Keep it that way.
- **Docs are code.** If you change pipeline behavior, update `README.md` (stage table), `devops-monitoring-portal/steps.md`, and the relevant `docs/*` file in the same change.
- **Demo mode is intentional.** Trivy/gitleaks use `--exit-code 0`; the Sonar quality gate marks builds UNSTABLE instead of aborting. Don't "fix" this into hard gates without being asked (see docs/DECISIONS.md ADR-4).

## Map

| Path | What it is |
|------|-----------|
| `devops-monitoring-portal/src/` | Express app: routes + `services/pipelineStatus.js` (ConfigMap snapshot reader) + `services/liveStatus.js` (Prometheus/Grafana probes) + `metrics/` (request counter) |
| `devops-monitoring-portal/Jenkinsfile` | The 17-stage declarative pipeline (Jenkins job `pipeline-for-devops-monitoring-tool`, Script Path must point here) |
| `devops-monitoring-portal/scripts/` | Pipeline helpers: preflight, image load (`ctr` import), smoke tests, Sonar gate poll, snapshot generator |
| `devops-monitoring-portal/kubernetes/` | App Deployment/Service + seed `pipeline-status` ConfigMap; `monitoring/` = Prometheus (:9091) + Grafana (:3030) |
| `devops-monitoring-portal/steps.md` | Hands-on deployment guide (Jenkins setup, manual deploy, verification) |
| `docs/` | PROJECT-REPORT (audit), RECOVERY-CHECKLIST, RUNBOOK, ROADMAP, SECURITY, DECISIONS (ADRs) |
| `.gitleaks.toml` | Extends default rules; allowlists the `${SONAR_AUTH_TOKEN}` shell-var false positive |

## Key data flow

Jenkins `post always` → `scripts/generate-pipeline-status.js` → `data/pipeline-status.json` → `kubectl create configmap pipeline-status` → mounted at `/data` in app pods → dashboard/security/deployments pages. `SONAR_QUALITY_GATE` reaches the generator via `sonar-qg.env`, read **outside** the stage's `catchError` (a failed gate must still be reported — do not move it back inside).

## Environment facts (this laptop, macOS)

- Jenkins = brew service :8080 · SonarQube = Docker container `sonarqube` :9000 (OOM-dies below ~6 GB Docker memory) · cluster = Docker Desktop K8s, node `desktop-control-plane` (+ workers).
- Project ports: app **:30080**, Prometheus **:9091**, Grafana **:3030**. Host brew Prometheus (:9090) and Grafana (:3000) are unrelated leftovers — **local `npm start` collides with :3000; use `PORT=3100`**.
- Jenkinsfile prepends `/opt/homebrew/bin` to PATH so brew tools resolve under the launchd Jenkins agent.

## Verify a change

```bash
cd devops-monitoring-portal && npm ci && npm test    # 53 tests must pass (~100% coverage)
./scripts/preflight.sh                               # env sanity (same as pipeline stage 3)
gitleaks detect --source .. --exit-code 0            # secret scan, should report 0
# Full loop: Jenkins → Build Now → app at :30080 shows the new build number
```
