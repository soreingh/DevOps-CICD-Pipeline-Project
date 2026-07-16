# Security Model & Review

Single source of truth for the project's security posture: what's enforced today, what's deliberately relaxed, and what to improve next. Prioritized items link to [ROADMAP.md](ROADMAP.md); decision rationale lives in [DECISIONS.md](DECISIONS.md).

## Threat model (scoped to a local lab)

Assets: the laptop's Docker/K8s environment, the SonarQube token, the GitHub repo. Realistic threats: leaking a credential into git history, shipping a vulnerable dependency/base image, and misreporting scan results (a dashboard that says "Passed" when it didn't is a security bug here — the dashboard *is* the product). Out of scope by design: multi-tenant isolation, internet-facing exposure (everything binds localhost), DoS.

## Controls in effect

### Pipeline (DevSecOps loop, every build)

| Control | Implementation | Gate behavior |
|---------|----------------|---------------|
| Secret scanning | `Gitleaks Secret Scan` stage, repo root, full checkout; `.gitleaks.toml` extends defaults with one narrowly-scoped allowlist (ADR-6) | Report-only (`--exit-code 0`), JSON archived |
| Source SCA | `Trivy File System Scan` — runs **before** `npm ci`, so findings reflect committed source, not a fresh node_modules | Report-only, JSON + txt archived |
| SAST / quality | SonarQube analysis + quality-gate poll (`wait-sonar-quality-gate.sh`); result recorded via `sonar-qg.env` outside `catchError` so a failed gate is reported truthfully | Gate ERROR → build UNSTABLE, never silently green |
| Image scanning | `Trivy Image Scan` on the freshly built `:${BUILD_NUMBER}` image | Report-only, archived |
| Environment validation | `preflight.sh` fails fast if docker/kubectl/trivy/gitleaks/node are missing | Hard fail |

Report-only is deliberate demo-mode (ADR-4); ROADMAP 3.5 makes gating switchable.

### Secrets & credentials

- **SonarQube token**: Jenkins credential store only, injected via `withSonarQubeEnv` — never in the repo, never echoed (`--redact` on gitleaks, `curl -sf -u "${SONAR_AUTH_TOKEN}:"`).
- Full git history (all commits) scanned with gitleaks: **0 real leaks**.
- `.gitignore` blocks `.env*`, `*.pem`, `*.key`, scan reports, and generated snapshots.
- The app itself holds **zero credentials** — the ConfigMap-snapshot architecture (ADR-1) exists partly for this reason.
- ⚠️ Known exception: Grafana `admin/admin` as plaintext env in `grafana-deployment.yml` → ROADMAP 1.3 (move to a K8s Secret).

### Container & Kubernetes

- Image: `node:20-alpine`, `NODE_ENV=production`, `npm ci --omit=dev`, explicit COPY of `src/ views/ public/` only, **non-root `USER app`**.
- Pod: `runAsNonRoot: true` (uid/gid 1000), resource requests/limits, readiness+liveness probes with timeouts, ConfigMap mounted **read-only**.
- App: `helmet` security headers; no request body parsing (GET-only surface); content negotiation only reads the `Accept` header.
- ⚠️ Not yet: `readOnlyRootFilesystem`, `capabilities: drop [ALL]`, `seccompProfile` (ROADMAP 2.2); NetworkPolicies (2.4); resource limits on Prometheus/Grafana pods (2.3); base images pinned by digest (1.5).

### Supply chain

- `package-lock.json` committed; CI installs with `npm ci` (no floating resolution); prod dependency tree currently audits clean (`npm audit --omit=dev` → 0).
- ⚠️ Not yet: SBOM per build (2.5), image signing/cosign (3.4), digest pinning (1.5), automated dependency updates (Dependabot/Renovate — see recommendations).

## Security hotspot analysis

SonarQube hotspots are "human, please look at this" flags, not confirmed vulnerabilities. Each one below was investigated; use these verdicts as the justification text when marking them reviewed in the UI (project → Security Hotspots).

| Hotspot (rule) | Where | Verdict | Analysis |
|----------------|-------|---------|----------|
| Clear-text HTTP protocol (S5332) | `src/services/liveStatus.js` probe URLs | **Safe** | Pod-to-service traffic inside a local single-machine cluster, probing unauthenticated readiness endpoints (`/-/ready`, `/api/health`) that carry no credentials or user data. In-cluster TLS/mTLS is a production concern (service mesh), documented as a non-goal. Mitigation applied anyway: URLs are now env-configurable (`PROMETHEUS_URL`, `GRAFANA_URL`), so a TLS-fronted target needs a config change, not a code change. |
| Anything else SonarQube surfaces | — | investigate first | Follow the same pattern: determine safe / needs-mitigation / needs-redesign, mitigate in code where practical, and record the verdict here before marking it reviewed. **Never bulk-mark hotspots reviewed without analysis.** |

Related hardening that removes hotspot classes at the source: helmet with a restrictive CSP (only `style-src 'unsafe-inline'` granted, needed for EJS-rendered bar widths), no request body parsing, no child-process or dynamic-require usage in `src/`, and a last-resort error handler that never leaks stack traces or error details to clients (`src/middleware/errorHandler.js`, verified by tests).

## Prioritized recommendations

Ordered by risk-reduction per unit of effort; numbers reference [ROADMAP.md](ROADMAP.md).

1. **Review the open SonarQube security hotspots** (UI: project → Security Hotspots → mark Safe/Acknowledged). Currently 0% reviewed, which alone fails the quality gate. Cost: minutes — the investigation is already done; use the verdicts in "Security hotspot analysis" above as the justification text.
2. **Grafana credentials → K8s Secret** (1.3). The only plaintext credential in the repo.
3. **Digest-pin base images** (1.5). Cheap, closes the tag-mutation window for `node:20-alpine`, `prom/prometheus`, `grafana/grafana`.
4. **Pod hardening flags** (2.2) + **monitoring resource limits** (2.3). Low-risk YAML-only changes.
5. **Dependabot (or Renovate) on GitHub** — automated lockfile/base-image PRs; complements the scan-at-build-time posture with fix-at-source. Not previously on the roadmap; added as 2.8.
6. **NetworkPolicies** (2.4), **SBOM** (2.5), then the P3 supply-chain tier (signing 3.4, registry+digests 3.2, gate enforcement 3.5, DAST 3.6).

## Non-goals

TLS/ingress, authn/authz on the app, rate limiting, and audit logging are intentionally absent: the app is a localhost-only, read-only dashboard with no users, no state, and no sensitive data. Adding them here would be complexity theater; they belong in the production-alternative column of the README's design-choices table.
