---
name: ob-admin-user-spend-caps
description: Deploys or audits a server-side per-user Antigravity spend cap (Cloud Logging sink -> Pub/Sub -> Cloud Run -> Firestore -> Cloud Identity security group -> IAM deny policy) for reseller-billed or channel-billed projects where Cloud Billing per-user spend caps are unavailable. Trigger on /ob-admin-user-spend-caps, "set up per-user spend caps", "reseller billing user caps", or "cap Antigravity spend per user". Don't use for Cloud Billing project-level monthly spend limits on direct billing accounts (use /ob-admin-adoption-dashboard).
---

# Admin Per-User Spend Caps (Server-Side, Reseller Billing Option)

**Category:** Tokenomics & Billing Guardrails | **Risk Level:** Read-Only Discovery / Deployment Requires Explicit Confirmation | **Origin:** `PF-ORBIT-ADMIN`

Use this playbook when a project is billed through a reseller or channel partner and Cloud Billing per-user spend caps are unavailable. It provides a **server-side cap, applied within minutes**, without installing anything on end-user laptops. It **stores the user's email or WIF subject identifier and usage totals; never prompts, code or responses**.

## Architecture & Operational Notes
- **Pipeline:** Gemini Enterprise `businessaicode.googleapis.com/inference_response` usage log entries -> Cloud Logging sink -> Pub/Sub push subscription -> private `--no-allow-unauthenticated --ingress=internal` Cloud Run service (`agy-spend-cap`) -> Firestore database (`agy-spend-caps`: `usage`, `overrides`, and `status/service`) -> enforcement backend (`ENFORCEMENT_BACKEND`):
  - `cloud_identity_group` *(default)*: one Cloud Identity security group (`YOUR_CAP_GROUP_EMAIL`) referenced by one project IAM deny policy on `businessaicode.googleapis.com/locations.generateContent`.
  - `iam_deny_policy` *(Workforce Identity Federation / WIF-native)*: directly updates project IAM v2 deny policy `DENY_POLICY_ID` (default `agy-spend-cap-deny`) using optimistic-concurrency `etag` to add/remove canonical `principal://iam.googleapis.com/locations/global/workforcePools/<pool>/subject/<subject>` entries while preserving a non-matching sentinel principal (`__agy-spend-cap-sentinel__`) so `deniedPrincipals` is never empty. No Cloud Identity group is required.
  - `auto` *(mixed fleet)*: uses the Cloud Identity security group for Google/Cloud Identity users and the IAM v2 deny policy directly for WIF principals.
  - Gemini Enterprise web chat uses a different permission and keeps working in all modes.
- **Dashboard visibility (`Orbit Admin -> Tokenomics`):** The service writes `status/service` (`mode`: `monitor` or `enforce`, `enforcementBackend`, `monthlyCapUsd` default cap, `velocityCapUsd`, `costBasis`, and `updatedAt` refreshed every 5 minutes) and monthly per-user docs `usage/YYYY-MM_<email>` (or `usage/YYYY-MM_wif_<pool>_<subject>` for WIF). `Orbit Admin -> Tokenomics` reads both read-only and filters rows and totals strictly to the current UTC month (`YYYY-MM`).
- **Operational caveats:**
  - The block lands after usage logs are emitted, so brief overshoot is possible while group membership or IAM deny policy updates propagate. In testing the block reached Antigravity in under a minute and access returned in a little over a minute after release (flickering briefly on the way), and Google documents it can take longer. Usage logs are written on a best-effort basis and cover Antigravity model calls routed through Gemini Enterprise (not direct Vertex AI access, custom gateways, or personal Google Accounts).
  - Always **start in `ENFORCEMENT_MODE=monitor`** (metering only; nobody is blocked) to validate per-user totals before switching to `enforce`.
  - Keep **Prompt and response logging** off unless formally approved; if on, full log entries traverse Pub/Sub (max 10-minute unprocessed retention) before the service ignores response bodies and stores only the user's email or WIF subject identifier and usage totals.
  - **WIF large-cohort scaling note:** IAM v2 deny policies have per-policy principal limits (the service logs a warning at 400 entries). For very large capped cohorts, route `ALERT_WEBHOOK_URL` to an Entra ID / Okta automation that places capped users into an IdP group and deny that group via `principalSet://iam.googleapis.com/locations/global/workforcePools/<YOUR_WIF_POOL_ID>/group/<YOUR_IDP_GROUP_ID>`.

## Step 1: Read-Only Discovery & Leaf Syntax Validation
Run strictly read-only checks before proposing mutations (never print secrets or prompt/response bodies):
1. **Check whether `inference_response` usage entries exist:**
   ```bash
   gcloud logging read 'logName="projects/<YOUR_PROJECT_ID>/logs/businessaicode.googleapis.com%2Finference_response"' --limit=5 --project="<YOUR_PROJECT_ID>" --format="json(timestamp,labels,jsonPayload.metadata)"
   ```
   If no entries exist yet, instruct the admin to enable **Metadata logging** under **Gemini Enterprise -> Settings -> AI developer tools**.
2. **Check whether "Prompt and response logging" is ON (`jsonPayload.output`):**
   ```bash
   gcloud logging read 'logName="projects/<YOUR_PROJECT_ID>/logs/businessaicode.googleapis.com%2Finference_response" AND jsonPayload.output:*' --limit=1 --project="<YOUR_PROJECT_ID>" --format="value(timestamp)"
   ```
   If any timestamp returns, **warn the admin** that "Prompt and response logging" is currently ON so full content traverses Pub/Sub before being ignored by the service, and recommend turning it OFF unless formally approved.
3. **Check existing IAM deny policies on the project:**
   ```bash
   gcloud iam policies list --attachment-point=cloudresourcemanager.googleapis.com/projects/<YOUR_PROJECT_ID> --kind=denypolicies
   ```
4. **Verify `roles/iam.denyAdmin` at the ORGANIZATION level and Cloud Identity group-creation rights:** `roles/iam.denyAdmin` **cannot be granted on a project** (a project-level grant is rejected), and **Project Owner does not include it**. Inspect organization-level bindings read-only:
   ```bash
   gcloud organizations get-iam-policy "<YOUR_ORG_ID>" --flatten="bindings[].members" --filter="bindings.role:roles/iam.denyAdmin" --format="table(bindings.role,bindings.members)"
   ```
   Also confirm the operator holds Project Owner (or matching service admin roles) on `<YOUR_PROJECT_ID>` and permission to create security groups in Cloud Identity. If `roles/iam.denyAdmin` is missing, an organization admin must grant it at organization scope (`gcloud organizations add-iam-policy-binding "<YOUR_ORG_ID>" --member="user:<ADMIN_EMAIL>" --role=roles/iam.denyAdmin --condition=None --quiet`).
5. **Validate leaf `gcloud` flags** (`gcloud help firestore databases create`, `gcloud help iam policies create`, `gcloud help identity groups create`) if CLI output differs from the bundled guide.

## Step 2: Parameter Verification
Confirm these parameters explicitly with the admin before printing any dry-run commands:
- `<YOUR_PROJECT_ID>`: project holding the Gemini Enterprise licenses
- `<YOUR_REGION>`: Cloud Run, Firestore, and Cloud Scheduler region (for example `us-central1` or `us-east4`)
- `<YOUR_ORG_ID>`: numeric Google Cloud organization ID
- `<ENFORCEMENT_BACKEND>`: `cloud_identity_group` *(default — Cloud Identity security group)*, `iam_deny_policy` *(Workforce Identity Federation / WIF-native — no Cloud Identity group required)*, or `auto` *(mixed Cloud Identity + WIF fleet)*
- `<YOUR_CAP_GROUP_EMAIL>`: dedicated Cloud Identity security group email (for example `agy-spend-capped@<YOUR_DOMAIN>`) — required for `cloud_identity_group` and `auto`; optional for `iam_deny_policy`
- `<YOUR_WIF_POOL_ID>` & `<DENY_POLICY_ID>`: Workforce Identity Pool ID (optional; recommended for `iam_deny_policy` / `auto`) and project IAM v2 deny policy ID (default `agy-spend-cap-deny`)
- `<MONTHLY_CAP_USD>`: default monthly USD cap per user (always start with `ENFORCEMENT_MODE=monitor`)

## Step 3: Dry-Run Plan, Bundled Guide Gotchas & Stop-and-Confirm
Use the bundled canonical deployment guide [`assets/spend-cap/README.md`](assets/spend-cap/README.md), zero-dependency Cloud Run service [`assets/spend-cap/service/`](assets/spend-cap/service/), and deny policy templates ([`assets/spend-cap/deploy/deny-policy.json`](assets/spend-cap/deploy/deny-policy.json) for Cloud Identity / `auto`, or [`assets/spend-cap/deploy/deny-policy-wif.json`](assets/spend-cap/deploy/deny-policy-wif.json) for WIF `iam_deny_policy`) for the exact step-by-step deploy commands, Cloud Run settings (`ENFORCEMENT_BACKEND`, `DENY_POLICY_ID`, `WIF_POOL_ID`, `COST_BASIS`, `VELOCITY_CAP_USD`, `VELOCITY_WINDOW_MIN`, `COOLDOWN_MIN`, `FALLBACK_USD_PER_MILLION_WTU`, `EXEMPT_USERS`, Firestore `overrides`), optional `_Default` zero-retention log exclusion, and full reverse-order rollback commands.

Key deployment gotchas from [`assets/spend-cap/README.md`](assets/spend-cap/README.md):
- **Copy `gcloudignore.txt` into place before deploying:** The Cloud Run upload exclusion list ships as `assets/spend-cap/service/gcloudignore.txt` — run `cp ./service/gcloudignore.txt ./service/.gcloudignore` before `gcloud run deploy`.
- **WIF least-privilege Cloud Run SA role (`iam_deny_policy` / `auto`):** When the Cloud Run service (`agy-spend-cap@<YOUR_PROJECT_ID>.iam.gserviceaccount.com`) updates the IAM v2 deny policy directly, grant it an org-level custom role containing only `iam.denypolicies.get,iam.denypolicies.update` (recommended least privilege) or org-level `roles/iam.denyAdmin`. Keep the non-matching `__agy-spend-cap-sentinel__` principal in `deploy/deny-policy-wif.json` so `deniedPrincipals` is never empty.
- **Optional outbound alert webhook (`ALERT_WEBHOOK_URL` + `IT_CONTACT_EMAIL`) & read-only `GET /me`:** Set `ALERT_WEBHOOK_URL` (strictly `https://`, public endpoint only) to send fail-open metadata-only JSON alerts on `50%`, `80%`, `user_capped`, and `user_cooldown` events. If fronted by IAP, `GET /me` reads `x-goog-authenticated-user-email` (supporting both standard Google IAP and WIF IAP headers; fail-closed `401`) and returns only that user's current UTC month totals for Orbit Hub's optional `guardrails.spendCapStatusUrl` banner.
- **Create the group with `--with-initial-owner=empty` (`cloud_identity_group` / `auto`):** By default the admin who creates the group becomes a member and would be blocked the moment the deny policy exists.
- **Two commands for the `MANAGER` role (`cloud_identity_group` / `auto`):** Adding the `agy-spend-cap` service account as `MEMBER` and `MANAGER` in a single command is rejected; add it as `MEMBER` first, then run `modify-membership-roles --add-roles=MANAGER`.
- **Transient HTTP `403`s (~1 minute) on Pub/Sub push delivery:** Push deliveries fail with `403` briefly after the `roles/run.invoker` binding is created; Pub/Sub retries and nothing is lost.
- **`--condition=None` on the project `roles/datastore.user` binding:** Keeps later scripted `add-iam-policy-binding` commands working across the project.
- **Replace placeholders inside `deploy/deny-policy.json` or `deploy/deny-policy-wif.json`** (`YOUR_CAP_GROUP_EMAIL` or `YOUR_WIF_POOL_ID`) before running `gcloud iam policies create agy-spend-cap-deny`.
- **Start in `ENFORCEMENT_MODE=monitor`:** Metering only (nobody is blocked). Verify per-user totals in `Orbit Admin -> Tokenomics` before switching to `ENFORCEMENT_MODE=enforce`.
- **Optional zero-retention exclusion on `_Default`:** If applied, Cloud Logging dashboards stop showing log-based per-user rows, while `Orbit Admin -> Tokenomics` automatically displays per-user totals from the Firestore `usage` source.

**STOP and wait for explicit human confirmation** after printing the parameterized dry-run deployment plan and rollback commands. Never run mutating commands without approval.

## Step 4: Local Change-Control Ledger
After any approved mutating step completes, append a timestamped entry (UTC timestamp, active `gcloud` account, `<YOUR_PROJECT_ID>`, `/ob-admin-user-spend-caps`, mode `monitor` or `enforce`, backend, summary of changes, and rollback reference) to `~/.gemini/antigravity/plugin_data/orbit-kit/admin/admin_audit_log.md`.

## Troubleshooting & Blocked User Experience
- **What a blocked user sees in Antigravity:** Antigravity shows only a generic `"Agent execution terminated due to error"`. The underlying reason - HTTP `403`, permission `businessaicode.locations.generateContent` denied due to an IAM deny policy - appears only under **Copy debug info**. Notify users ahead of time that a monthly cap is in place and who to contact, because the client does not explain the block. Gemini Enterprise web chat uses a different permission and is not blocked by this policy.
- **Timing after cap or release:** In testing the block reached Antigravity in under a minute and access returned in a little over a minute after release (flickering briefly on the way), and Google documents it can take longer.

## Rollback Procedure
- **Release one Cloud Identity user immediately (`cloud_identity_group` / `auto`):** Run `gcloud identity groups memberships delete --group-email="<YOUR_CAP_GROUP_EMAIL>" --member-email="<USER_EMAIL>" --billing-project="<YOUR_PROJECT_ID>" --quiet` and update that user's Firestore `overrides` document (`monthlyCapUsd` or `exempt: true`) so the stored record matches.
- **Release one WIF user immediately (`iam_deny_policy` / `auto`):** Export the current deny policy (`gcloud iam policies get agy-spend-cap-deny --attachment-point=cloudresourcemanager.googleapis.com/projects/<YOUR_PROJECT_ID> --kind=denypolicies --format=json > deny-policy-current.json`), remove the user's `principal://iam.googleapis.com/locations/global/workforcePools/<YOUR_WIF_POOL_ID>/subject/<SUBJECT>` entry while keeping `__agy-spend-cap-sentinel__` (so `deniedPrincipals` is never empty), apply with `gcloud iam policies update agy-spend-cap-deny --attachment-point=cloudresourcemanager.googleapis.com/projects/<YOUR_PROJECT_ID> --kind=denypolicies --policy-file=deny-policy-current.json --quiet`, and update Firestore `overrides` (`monthlyCapUsd` or `exempt: true`).
- **Full teardown (reverse order):** Follow `Remove everything (reverse order)` in [`assets/spend-cap/README.md`](assets/spend-cap/README.md) to delete the Cloud Scheduler jobs (`agy-spend-cap-reset`, `agy-spend-cap-sweep`), IAM deny policy (`agy-spend-cap-deny`), Cloud Identity group (if used), Cloud Logging sink, Pub/Sub subscription and topic, Cloud Run service (`agy-spend-cap`), Firestore database (`agy-spend-caps`), org-level WIF deny-updater binding (if used), project `roles/datastore.user` binding, and both service accounts.
