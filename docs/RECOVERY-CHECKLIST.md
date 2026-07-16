# Recovery Checklist — get the demo running on this laptop

> Ordered checklist to restore the full pipeline before the presentation. Written against the actual state of this machine (audited 2026-07-15). Est. total time: **30–45 min** (most of it waiting for SonarQube and the first build).

## Current machine state (verified)

| Component | State | Action needed |
|-----------|-------|---------------|
| Repo | ✅ on `main` (real implementation), 14/14 tests pass | none |
| Jenkins LTS (brew service) | ✅ running at http://localhost:8080 | verify job config only |
| Docker 29.5.2 | ✅ daemon running | none |
| **Kubernetes** | ❌ **kubeconfig has no contexts — cluster disabled/reset** | **Step 1** |
| **SonarQube** | ❌ container `sonarqube` exited (137 = out-of-memory kill) | **Step 2–3** |
| Trivy 0.71.0 (brew) | ✅ installed | none |
| Node v24 (nvm) local / `node20` Jenkins tool | ✅ | verify tool exists in Jenkins |
| gitleaks 8.30.1 | ✅ installed (2026-07-15); history scan clean — 0 leaks | none |
| brew Prometheus (9090) / Grafana (3000) | running, unrelated to project | ignore (or `brew services stop grafana prometheus`) |

---

## Step 1 — Re-enable Kubernetes in Docker Desktop  ⏱ ~5 min

**Why:** the entire deploy half of the pipeline (image load → deploy → smoke → monitoring) needs a cluster. Right now `kubectl config get-contexts` returns nothing — the cluster was reset or disabled.

**How:** Docker Desktop → **Settings → Kubernetes → Enable Kubernetes** → Apply & Restart. Wait for the green "Kubernetes running" indicator.

**Verify:**
```bash
kubectl config current-context   # → docker-desktop
kubectl get nodes                # → 1 node, STATUS Ready
```

**If it hangs:** Quit and reopen Docker Desktop. If ports 30080/3030/9091 conflict on first deploy (stale bindings from the previous cluster were observed), a Docker Desktop restart clears them. Last resort: Settings → Kubernetes → Reset Kubernetes Cluster.

## Step 2 — Give Docker enough memory  ⏱ ~2 min

**Why:** all three SonarQube containers on this machine died with exit code 137 (OOM-killed). SonarQube alone wants 2–4 GB; the cluster + app + monitoring need headroom too.

**How:** Docker Desktop → **Settings → Resources** → Memory ≥ **6 GB** (8 GB if available) → Apply & Restart.

**Verify:** `docker info | grep "Total Memory"`

## Step 3 — Start SonarQube  ⏱ ~3 min (2 min boot time)

**Why:** the `SonarQube Analysis` and `Quality Gate` stages call http://localhost:9000; no server ⇒ failed stage.

**How (reuse the existing container):**
```bash
docker start sonarqube
```
(If it's gone: `docker run -d --name sonarqube -p 9000:9000 sonarqube:community`)

**Verify:**
```bash
curl -s http://localhost:9000/api/system/status   # → {"status":"UP",...} after ~1–2 min
```
Then log in at http://localhost:9000 and confirm your user still exists. If the container was recreated from scratch, generate a new token (**My Account → Security → Generate Tokens**) and update it in Jenkins (Step 4.3).

## Step 4 — Verify Jenkins configuration  ⏱ ~5 min

**Why:** the Jenkinsfile references exact names; a renamed tool or wrong Script Path fails the job before stage 1.

Open http://localhost:8080 and check:

1. **Plugins** (Manage Jenkins → Plugins): Pipeline, Git, NodeJS, SonarQube Scanner, Workspace Cleanup — all installed.
2. **Global tools** (Manage Jenkins → Tools): NodeJS named exactly **`node20`**; SonarScanner named exactly **`sonar-scanner`**.
3. **SonarQube server** (Manage Jenkins → System): name **`sonar-server`**, URL `http://localhost:9000`, token credential valid (re-paste if SonarQube was recreated in Step 3).
4. **Pipeline job**: Definition = Pipeline script from SCM · Branch = **`main`** · Script Path = **`devops-monitoring-portal/Jenkinsfile`**.

**Verify:** the job's last build history loads; config page saves without warnings.

## Step 5 — Install gitleaks  ⏱ ~1 min  ✅ already done on this laptop

**Why:** a secret-scanning stage was added to the pipeline (Preflight now checks for the binary; the stage fails fast without it). On a fresh machine:

```bash
brew install gitleaks
gitleaks version        # verify
```

Already verified here: `gitleaks detect --source .` scans all 32 commits → **no leaks found** (one false positive — a `${SONAR_AUTH_TOKEN}` shell-variable reference — is allowlisted in `.gitleaks.toml`).

## Step 6 — Local preflight (same checks as the pipeline)  ⏱ ~1 min

```bash
cd ~/Documents/DevOps-CICD-Pipeline-Project/devops-monitoring-portal
./scripts/preflight.sh
# → "Preflight OK: docker, kubectl, trivy, node available; Kubernetes node ... is Ready."
```

If this passes locally, the Jenkins Preflight stage will pass too.

## Step 7 — Trigger the pipeline  ⏱ ~5–10 min first run

Jenkins → job → **Build Now**. Watch the stage view; all 15 stages should go green (Quality Gate may show UNSTABLE if the Sonar gate errors — the build still completes by design).

**Verify after the run:**
```bash
curl -s http://localhost:30080/health                    # {"status":"healthy",...}
curl -s http://localhost:30080/api/pipeline-status | head -c 300   # real build data, "dataAvailable":true
curl -s "http://localhost:9091/api/v1/query?query=app_uptime_seconds" | head -c 200
curl -s http://localhost:3030/api/health                 # {"database":"ok",...}
```

Browse: app **http://localhost:30080** · Prometheus **:9091** · Grafana **:3030** (admin/admin) · SonarQube **:9000** · Jenkins **:8080**.

---

## Port map (this laptop)

| Port | Service | Owner |
|------|---------|-------|
| 30080 | App (K8s LoadBalancer) | project |
| 9091 | Prometheus (in-cluster) | project |
| 3030 | Grafana (in-cluster) | project |
| 8080 | Jenkins | brew service |
| 9000 | SonarQube | Docker container |
| 3000 | **brew Grafana (unrelated)** — ⚠ collides with local `npm start`; use `PORT=3100 npm start` | brew service |
| 9090 | brew Prometheus (unrelated) | brew service |

## If something still fails

| Symptom | Fix |
|---------|-----|
| Preflight: "kubectl cannot reach a cluster" | Step 1 not finished; wait for the green K8s indicator |
| `ErrImageNeverPull` pods | The Load Image stage was skipped — rerun the pipeline; manual deploys need `scripts/load-image-k8s.sh` |
| Sonar stage: connection refused | `docker start sonarqube`, wait for status UP |
| Sonar stage: 401 | Token invalid — regenerate in SonarQube, update the Jenkins credential |
| Build green but dashboard empty | ConfigMap publish happens in `post always` — check the tail of the console log; then hard-refresh :30080 |
| LoadBalancer URLs time out right after deploy | Wait ~30 s; in-cluster smoke tests already passed; rerun `scripts/verify-local-access.sh` |
