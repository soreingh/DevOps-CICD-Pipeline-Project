# Runbook — DevOps CI/CD Pipeline Project

> Reproduce, operate, verify, and tear down the entire project from scratch. Written so another engineer can follow it cold.
> Deep-dive deployment detail lives in [`devops-monitoring-portal/steps.md`](../devops-monitoring-portal/steps.md); this runbook is the operational envelope around it.

## 1. Fresh clone

```bash
git clone <your-github-repo-url> DevOps-CICD-Pipeline-Project
cd DevOps-CICD-Pipeline-Project
git checkout main        # main is the source of truth; test/dev lag behind
```

## 2. Installation (host tooling)

macOS (Homebrew):

```bash
brew install node@20 kubectl trivy gitleaks
brew install jenkins-lts && brew services start jenkins-lts   # Jenkins at :8080
# Docker Desktop: install from docker.com, then Settings → Kubernetes → Enable
# Docker Desktop: Settings → Resources → Memory ≥ 6 GB (SonarQube is OOM-killed below ~4 GB)
```

| Tool | Why | Verify |
|------|-----|--------|
| Docker Desktop | builds/scans images, runs the K8s cluster and SonarQube | `docker info` |
| kubectl | deploy + verify stages | `kubectl get nodes` → Ready |
| Node 20 / Jenkins `node20` tool | tests, snapshot scripts (app targets `node:20-alpine`) | `node --version` |
| Trivy | FS + image vulnerability scans | `trivy --version` |
| gitleaks | secret scanning stage | `gitleaks version` |
| Jenkins LTS | pipeline orchestrator | http://localhost:8080 loads |

One-time Jenkins configuration (plugins, `node20` + `sonar-scanner` tools, `sonar-server` + token, job with Script Path `devops-monitoring-portal/Jenkinsfile`): follow [steps.md → Step 2](../devops-monitoring-portal/steps.md#step-2--configure-jenkins-one-time).

## 3. Dependency installation (app)

```bash
cd devops-monitoring-portal
npm ci            # reproducible install from package-lock.json
```

## 4. Environment configuration

No `.env` file is needed. The app has exactly two environment variables, both optional:

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `3000` | HTTP listen port (⚠ on this laptop brew Grafana owns 3000 — use `PORT=3100` locally) |
| `PIPELINE_STATUS_PATH` | `/data/pipeline-status.json` | Where the pipeline snapshot is read from (set by the K8s Deployment) |
| `PROMETHEUS_URL` | `http://prometheus-service:9091/-/ready` | Prometheus readiness probe target for the live dashboard card |
| `GRAFANA_URL` | `http://grafana-service:3030/api/health` | Grafana health probe target for the live dashboard card |
| `LIVE_STATUS_TIMEOUT_MS` | `2000` | Per-probe timeout for the two live status checks |

Secrets: only the SonarQube token, stored in Jenkins credentials (never in the repo). Grafana in-cluster login is `admin/admin` (demo default — see ROADMAP P1).

## 5. Build

```bash
docker build -t devops-monitoring-portal:latest .
```

Expected: image builds from `node:20-alpine`, installs prod deps only, runs as non-root user `app`.

## 6. Database initialization

**None — by design.** There is no database, Redis, or message broker. State comes from the `pipeline-status` ConfigMap (written by Jenkins) and in-memory counters.

## 7. Starting services

```bash
docker start sonarqube        # or: docker run -d --name sonarqube -p 9000:9000 sonarqube:community
brew services start jenkins-lts
# Docker Desktop running with Kubernetes enabled (green indicator)
```

Wait until `curl -s localhost:9000/api/system/status` returns `"UP"` before running the pipeline.

## 8. Running locally (no Kubernetes)

```bash
cd devops-monitoring-portal
PORT=3100 npm start           # http://localhost:3100
```

Without pipeline data the UI honestly shows "Unknown / No pipeline data yet" — this is correct behavior, not a bug. To preview with data:

```bash
PIPELINE_STATUS_PATH=$PWD/data/pipeline-status.example.json PORT=3100 npm start
```

## 9. Running tests

```bash
npm test          # 14 Jest+Supertest tests, coverage report for SonarQube
```

Expected: `Tests: 53 passed`, statements/lines coverage 100%, branches ≈ 99%.

## 10. Starting CI/CD

Jenkins → job **`pipeline-for-devops-monitoring-tool`** → **Build Now** (or push to `main` if SCM polling/webhook is configured).
Full stage-by-stage description: [steps.md → Step 4, Option A](../devops-monitoring-portal/steps.md#option-a--full-deployment-via-jenkins-recommended).

A **yellow (UNSTABLE)** build is a completed build: it means the SonarQube quality gate returned ERROR but the pipeline continued and deployed by design (see [DECISIONS.md ADR-4](DECISIONS.md)). Red means a stage actually failed.

First run takes ~5–10 min (image pulls); later runs are faster.

## 11. Starting monitoring

Nothing manual — the pipeline deploys Prometheus and Grafana into the cluster (`kubernetes/monitoring/`). After a green build:

- Prometheus http://localhost:9091 → Status → Targets → `devops-monitoring-portal` **UP**
- Grafana http://localhost:3030 (admin/admin) → Dashboards → **DevOps Monitoring Portal**

Manual (no Jenkins): `kubectl apply -f kubernetes/monitoring/` after deploying the app.

## 12. Running security scans manually

```bash
cd devops-monitoring-portal
trivy fs --severity HIGH,CRITICAL --skip-dirs node_modules,coverage,.git .   # source scan
trivy image --severity HIGH,CRITICAL devops-monitoring-portal:latest        # image scan
npm audit --omit=dev                                                        # dependency audit (0 vulns as of 2026-07-15)
cd .. && gitleaks detect --source . --exit-code 0                           # secret scan (repo root)
```

SonarQube: runs via the pipeline; results at http://localhost:9000 → project `devops-monitoring-portal`.

## 13. Common troubleshooting

| Symptom | Cause → Fix |
|---------|------------|
| Preflight fails: no cluster | Docker Desktop K8s disabled → enable, wait for Ready node |
| SonarQube container exits code 137 | OOM → Docker Desktop memory ≥ 6 GB, `docker start sonarqube` |
| Sonar stage 401 | stale token → regenerate in SonarQube, update Jenkins credential |
| Pods `ErrImageNeverPull` | image not imported into node → pipeline Load Image stage / `scripts/load-image-k8s.sh` |
| `EADDRINUSE :3000` locally | brew Grafana owns 3000 → `PORT=3100 npm start` |
| Dashboard shows "No pipeline data yet" | expected before first build → run the pipeline once |
| Build UNSTABLE: quality gate ERROR (`new_coverage < 80`, `hotspots reviewed < 100`) | expected with current coverage → review hotspots in SonarQube UI (minutes) and/or add branch tests (ROADMAP 2.7); or assign a relaxed gate copy to the project. Deploy still ran. |
| LB URLs slow right after deploy | Docker Desktop LB lag → wait ~30 s, rerun `scripts/verify-local-access.sh` |
| Job fails instantly, "Jenkinsfile not found" | Script Path must be `devops-monitoring-portal/Jenkinsfile` |

More: [steps.md → Troubleshooting](../devops-monitoring-portal/steps.md#troubleshooting).

## 14. How to stop everything

```bash
kubectl delete -f devops-monitoring-portal/kubernetes/monitoring/   # Grafana + Prometheus
kubectl delete -f devops-monitoring-portal/kubernetes/              # app + service + ConfigMap
docker stop sonarqube
brew services stop jenkins-lts        # optional
# Docker Desktop → Settings → Kubernetes → disable (optional)
```

## 15. How to clean the environment

```bash
docker image rm $(docker images 'devops-monitoring-portal' -q) 2>/dev/null  # project images
docker rm sonarqube                                # only if you want a fresh SonarQube (loses token/config!)
cd devops-monitoring-portal && rm -rf node_modules coverage trivy*.json trivy*.txt data/pipeline-status.json
```

Nuclear option: Docker Desktop → Settings → Kubernetes → **Reset Kubernetes Cluster** (wipes all cluster state).

## 16. Expected outputs

- `npm test` → `Tests: 53 passed, 53 total`
- `./scripts/preflight.sh` → `Preflight OK: docker, kubectl, trivy, gitleaks, node available; Kubernetes node ... is Ready.`
- Jenkins console (success) → `Local DevSecOps pipeline completed successfully.` + the three URLs
- `curl localhost:30080/health` → `{"status":"healthy","service":"devops-monitoring-portal",...}`
- `curl localhost:30080/api/pipeline-status` → real build JSON with `"dataAvailable":true`
- `curl localhost:30080/metrics` → Prometheus text incl. `app_uptime_seconds`
- Jenkins build Artifacts tab → `trivyfs.txt`, `trivyimage.txt`, JSON reports, `pipeline-status.json`

## 17. Verification steps (end-to-end)

```bash
kubectl get pods                 # 2/2 app pods + prometheus + grafana Running
./devops-monitoring-portal/scripts/smoke-k8s.sh          # in-cluster /health check
./devops-monitoring-portal/scripts/verify-local-access.sh # localhost URLs
curl -s "http://localhost:9091/api/v1/query?query=app_uptime_seconds" | grep success
curl -s http://localhost:3030/api/health | grep ok
```

Then browse http://localhost:30080 — dashboard cards must show the real build number, scan results, and live Prometheus/Grafana status.

## 18. Presentation checklist

**Night before:**
- [ ] Complete [RECOVERY-CHECKLIST.md](RECOVERY-CHECKLIST.md) end to end (K8s on, SonarQube up, green build)
- [ ] Keep Docker Desktop, Jenkins, and SonarQube running overnight

**30 min before:**
- [ ] `kubectl get pods` — all Running
- [ ] Run one fresh **Build Now** so the dashboard shows a build from today
- [ ] Open tabs in order: Jenkins stage view (:8080) → app (:30080) → Security page → Deployments page → Prometheus targets (:9091/targets) → Grafana dashboard (:3030) → SonarQube project (:9000)

**Demo narrative (10 min):**
1. Root README pipeline diagram — the story: *code → scan → test → build → deploy → observe*.
2. Jenkins stage view — point at Preflight (fail-fast), Trivy before `npm ci` (scan source, not node_modules), quality gate poll (UNSTABLE not abort — demo mode), image load (`imagePullPolicy: Never` + `ctr` import).
3. App dashboard — "everything on this page is real pipeline output, published by `post always` as a ConfigMap; before the first build it says so honestly."
4. Security + Deployments pages — Trivy counts, Sonar gate, build history from the actual run.
5. Prometheus target UP + Grafana dashboard — observability verified *by the pipeline itself* (Verify Monitoring is a build gate).
6. Close with the [ROADMAP](ROADMAP.md) — you know exactly what production would additionally need.

**Fallback if the cluster misbehaves live:** `PIPELINE_STATUS_PATH=$PWD/data/pipeline-status.example.json PORT=3100 npm start` — demo the app + walk the Jenkins console log of the last green build.
