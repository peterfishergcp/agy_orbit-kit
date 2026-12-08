# Tier B Agency Skill, Bulletin & Telemetry Hub

Optional Wave 3 agency-hosted service for Zone 2 Google Cloud environments (Cloud Run behind Identity-Aware Proxy). Zero third-party npm runtime dependencies on Node.js 24 LTS.

> **Disclaimer:** This is NOT an official Google product or officially supported Google software. This repository contains demo and reference code provided as-is, without warranty or support, and is not intended for production use. Review, test, and adapt it to your own security, compliance, and operational requirements before using any part of it. Provided under the Apache License 2.0.

**Creator & Maintainer:** Peter Fisher ([github.com/peterfishergcp](https://github.com/peterfishergcp)) · **Watermark:** `PF-ORBIT-KIT`

## Security Posture

- **Fail-closed IAP authentication (`src/auth.mjs`):** Verifies `X-Goog-IAP-JWT-Assertion` ES256 signatures against Google's JWK endpoint using `node:crypto`, checking `iss`, `aud`, `exp`, `iat`, `nbf`, `sub`, and `email`.
- **Loopback-only dev guard:** `LOCAL_DEV_AUTH=1` refuses to start if `K_SERVICE` is present or `BIND_HOST !== '127.0.0.1'`.
- **Default bind:** Listens on `127.0.0.1:8080` by default. Only `Dockerfile` sets `BIND_HOST=0.0.0.0` for Cloud Run container ingress.
- **Explicit static allowlist:** Serves only `/`, `/styles.css`, and `/app.js` with `default-src 'self'`, `script-src 'self'`, `style-src 'self'`, `X-Content-Type-Options: nosniff`, and `X-Frame-Options: DENY`.
- **Static security pre-screen (`src/scanner.mjs`):** Blocks private keys, API keys, GitHub tokens, pipe-to-shell commands, primitive IAM grants (`roles/owner`, `roles/editor`), unauthenticated Cloud Run flags, dynamic execution sinks, unsafe DOM sinks, internal links, and malformed frontmatter before a `SKILL.md` enters the approval queue.
- **Display-only M-W-F bulletins:** Rejects executable prompt properties (`actionPrompt`, `ctaPrompt`, `prompt`, `command`) and untrusted `docsUrl` hosts.
- **Read-only telemetry (`src/telemetry.mjs`):** Enforces GCP project ID syntax, optional `ALLOWED_PROJECTS`, `SELECT` / `WITH` only, named `@windowDays` parameter binding, and `maximumBytesBilled` (1 GB default).

## API Contract

| Method | Path | Access | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/healthz` | Public liveness | Service health probe |
| `GET` | `/api/me` | Authenticated | Active user email, role, and org display name |
| `GET` | `/api/catalog` | Authenticated | List approved agency skills (metadata + SHA-256) |
| `GET` | `/api/catalog/:slug` | Authenticated | Fetch latest approved `SKILL.md` bundle with SHA-256 |
| `GET` | `/api/bulletins` | Authenticated | Fetch active display-only M-W-F bulletin schedule |
| `GET` | `/api/skills/mine` | Authenticated | List submissions created by the caller |
| `POST` | `/api/skills/submit` | Authenticated | Run static pre-screen and submit `SKILL.md` |
| `GET` | `/api/admin/queue` | Admin (`ADMIN_EMAILS`) | Inspect pending and finalized submissions |
| `POST` | `/api/admin/skills/:id/approve` | Admin | Approve pending submission (optional GCS immutable archive) |
| `POST` | `/api/admin/skills/:id/reject` | Admin | Reject pending submission with audit note |
| `POST` | `/api/admin/bulletins` | Admin | Validate and publish display-only M-W-F JSON feed |
| `GET` | `/api/admin/telemetry` | Admin | Query read-only BigQuery views (`projectId`, `days`) |
| `GET` | `/api/admin/audit` | Admin | Read append-only governance audit log |

## Local Loopback Verification

```bash
LOCAL_DEV_AUTH=1 BIND_HOST=127.0.0.1 ADMIN_EMAILS=admin@agency.example.gov node src/server.mjs
```

Run the automated test suite (binds ephemerally to `127.0.0.1:0`):

```bash
node --test test/hub.test.mjs
```

## Zone 2 Cloud Run Deployment (Dry-Run First)

```bash
./deploy/deploy-cloudrun.sh \
  --project YOUR_PROJECT_ID \
  --region us-east4 \
  --runtime-sa orbitapp-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com \
  --iap-audience /projects/YOUR_PROJECT_NUMBER/global/backendServices/YOUR_BACKEND_SERVICE_ID \
  --admin-emails admin@agency.example.gov
```

Review the printed deployment and rollback commands, then append `--execute` when approved.
