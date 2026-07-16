# Architecture Decision Records

Compact ADR log — one entry per structural decision, newest last. Format: Context → Decision → Consequences. Statuses: **Accepted** (in effect) or **Superseded**.

---

## ADR-1: Pipeline snapshot via ConfigMap, not live Jenkins/SonarQube APIs

**Status:** Accepted (June 2026)

**Context:** The dashboard must show real pipeline results (stages, scans, build history). Querying Jenkins/SonarQube REST APIs live from the app would need tokens in the app, pod-to-host networking, and would couple page loads to CI availability.

**Decision:** Jenkins `post always` generates `pipeline-status.json` (stage results via wfapi, build history, Trivy summaries, pod counts) and publishes it as the `pipeline-status` ConfigMap, mounted read-only at `/data`. The app reads the file per request (`src/services/pipelineStatus.js`) with a fallback snapshot when absent.

**Consequences:** ✅ No credentials in the app; works offline; survives Jenkins restarts; honest "No pipeline data yet" cold-start. ⚠️ Data is as fresh as the last build (a rollout restart follows each publish); snapshot schema is an implicit contract between `scripts/generate-pipeline-status.js` and the app's `FALLBACK` shape — change both together.

## ADR-2: `imagePullPolicy: Never` + `ctr` image import instead of a registry

**Status:** Accepted (June 2026)

**Context:** Local-only lab; running a registry adds a service to babysit. But Docker Desktop's K8s nodes use containerd — images built by host `docker build` are not automatically visible to the kubelet.

**Decision:** Pipeline stage runs `scripts/load-image-k8s.sh`: `docker save | docker exec <node> ctr -n k8s.io images import -` into **every** cluster node, then deploys with `imagePullPolicy: Never`.

**Consequences:** ✅ No registry infrastructure; per-build tags (`:${BUILD_NUMBER}`) still give traceability. ⚠️ Skipping the import causes `ErrImageNeverPull`; multi-node clusters multiply import time; production would use a registry + digests (ROADMAP 3.2).

## ADR-3: In-cluster Prometheus/Grafana on shifted ports (9091/3030)

**Status:** Accepted (June 2026)

**Context:** The lab machine already runs Homebrew Prometheus (:9090) and Grafana (:3000) unrelated to this project; colliding with them breaks both stacks.

**Decision:** Deploy the project's own Prometheus and Grafana **inside** the cluster, exposed via LoadBalancer on **9091** and **3030**. The app's live-status cards probe the in-cluster services (`prometheus-service:9091`, `grafana-service:3030`).

**Consequences:** ✅ Self-contained observability the pipeline can verify as a build gate; no host conflicts. ⚠️ Two Grafana/Prometheus instances exist on the machine (confusing at first glance — the brew ones are ignorable); probe URLs are cluster-DNS and only resolve in-cluster (env-configurable URLs are ROADMAP 1.4).

## ADR-4: Non-blocking security/quality gates ("demo mode")

**Status:** Accepted (June 2026)

**Context:** This is a portfolio lab: the goal is to *surface* scan and gate results end to end, not to block iteration on a laptop. A hard-failing gate would leave the cluster without a deploy to demonstrate.

**Decision:** Trivy and gitleaks run with `--exit-code 0` (report + archive artifacts). The SonarQube gate poll exits non-zero on ERROR but is wrapped in `catchError` → build goes **UNSTABLE**, deploy still runs. Results are published to the dashboard either way; the gate outcome is read from `sonar-qg.env` *outside* the `catchError` so a failed gate is reported truthfully.

**Consequences:** ✅ Every build produces a deployed, observable result plus honest scan reporting. ⚠️ Nothing is actually blocked — production would gate promotion (ROADMAP 3.5 keeps this switchable via a pipeline parameter).

## ADR-5: Plain Kubernetes YAML; no Helm/Terraform

**Status:** Accepted (June 2026)

**Context:** Four workloads, one environment, one machine. Helm templating or Terraform state would add indirection with zero variance to manage.

**Decision:** Version raw manifests under `kubernetes/`; `kubectl apply` is the deployment mechanism (KISS/YAGNI).

**Consequences:** ✅ Manifests are directly readable and diffable; the pipeline stays transparent. ⚠️ No environment parameterization — acceptable until a second environment exists, which is out of scope.

## ADR-6: Gitleaks with repo-local allowlist config

**Status:** Accepted (July 2026)

**Context:** Secret scanning was the missing DevSecOps leg (SAST=Sonar, SCA/container=Trivy). A full-history scan flagged one false positive: the literal string `${SONAR_AUTH_TOKEN}` (a shell variable reference in `wait-sonar-quality-gate.sh`), not a credential.

**Decision:** Add a non-blocking `Gitleaks Secret Scan` stage (repo root, report archived) and a root `.gitleaks.toml` extending default rules with a **regex-scoped** allowlist for that exact variable reference — not a path- or rule-wide exemption.

**Consequences:** ✅ Clean signal (0 findings = actually clean); the allowlist documents *why* the finding is safe. ⚠️ Any new allowlist entry must stay narrowly scoped; broad exemptions would hollow out the scan.
