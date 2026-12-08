---
name: ob-admin-deploy-skill-hub
description: Dry-run-first IT Admin playbook for deploying the optional Wave 3 Tier B Agency Skill, Bulletin & Telemetry Hub (tier-b-agency-hub/) to a Zone 2 Google Cloud project on Cloud Run behind Identity-Aware Proxy (IAP), with a dedicated least-privilege runtime service account, optional GCS immutable archival, optional read-only BigQuery telemetry views, Layer 3 agency-config.json wiring, and explicit rollback commands. Trigger on /ob-admin-deploy-skill-hub, "deploy tier b skill hub", "deploy agency skill hub", or "set up cloud run iap skill registry". Don't use for deploying public unauthenticated Cloud Run services or granting roles/owner or roles/editor.
---

# Deploy Tier B Agency Skill Hub (`/ob-admin-deploy-skill-hub`)

Follow the mandatory 4-step safe execution protocol (**Read-Only Discovery -> Parameter Verification -> Dry-Run & Rollback Plan -> Explicit Stop-and-Confirm**).

## Step 1 - Confirm Required Parameters (Never Guess)
Collect and validate every parameter before printing commands:
- `PROJECT_ID` (matches `^[a-z][a-z0-9-]{4,28}[a-z0-9]$`)
- `REGION` (for example `us-east4`)
- `SERVICE_NAME` (default `orbit-agency-hub`)
- `RUNTIME_SA` (pre-provisioned dedicated SA such as `orbitapp-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com`; **refuse** `*-compute@developer.gserviceaccount.com`)
- `IAP_EXPECTED_AUDIENCE` (`/projects/<PROJECT_NUMBER>/global/backendServices/<BACKEND_SERVICE_ID>`)
- `ADMIN_EMAILS` (comma-separated IT Admin emails authorized for `/api/admin/*`)
- `ALLOWED_PROJECTS` (comma-separated project IDs permitted for read-only telemetry queries)
- Optional `GCS_SKILL_BUCKET` (versioned bucket with uniform bucket-level access for immutable approved `SKILL.md` archives)

## Step 2 - Read-Only Pre-Flight Checks
Validate installed `gcloud` leaf syntax via `gcloud help run deploy` and verify existing project services read-only (`run.googleapis.com`, `cloudbuild.googleapis.com`, `artifactregistry.googleapis.com`, `iap.googleapis.com`), confirming the runtime SA exists and holds **zero** primitive roles (`roles/owner`, `roles/editor`).

## Step 3 - Dry-Run Deployment & Rollback Plan
1. Run the repository's local security unit tests first:
   ```bash
   node --test tier-b-agency-hub/test/hub.test.mjs
   ```
2. Invoke `tier-b-agency-hub/deploy/deploy-cloudrun.sh` **without** `--execute` (dry-run default) to print the exact sanitized `gcloud run deploy` invocation enforcing:
   - `--service-account <RUNTIME_SA>`
   - `--no-allow-unauthenticated`
   - `--ingress internal-and-cloud-load-balancing`
   - `LOCAL_DEV_AUTH=0`
3. Present exact rollback commands (`gcloud run revisions list`, `gcloud run services update-traffic ... --to-revisions <PREV>=100`, or `gcloud run services delete`).
4. Optional telemetry: review `tier-b-agency-hub/deploy/bigquery-views.sql`, grant the runtime SA only `roles/bigquery.dataViewer` on the `antigravity_telemetry` dataset and `roles/bigquery.jobUser` on the project, and enable `TELEMETRY_MODE=bigquery` only after views exist.

## Step 4 - Stop, Confirm & Update Layer 3 Config
1. **Pause for explicit IT Admin approval** before running `deploy-cloudrun.sh --execute`.
2. After deployment succeeds and `GET /healthz` + fail-closed `GET /api/me` (HTTP `401` without IAP header) pass, update `enterpriseHub.enabled: true` and `enterpriseHub.hubBaseUrl` in the agency's Layer 3 `agency-config.json` and distribute via Intune, GPO, or Jamf.
3. Append a concise change-control entry to `~/.gemini/antigravity/plugin_data/orbit-kit/admin/admin_audit_log.md`.
