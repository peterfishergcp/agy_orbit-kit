# Orbit Admin Center (`orbit-admin`)

Privileged Layer 2 IT Admin plugin and sidecar: project switcher, 12 dry-run-first playbooks (including Browser-Only Cloud Run + IAP Dashboards, Antigravity GA MDM admin_settings.json policy builder, and server-side per-user spend caps), 5 live telemetry dashboards, Wave 4 Sandbox Fleet visibility & gated Wake/Park controls, 6-control security drift matrix, floor-first tokenomics estimator & Firestore User Caps telemetry, Tier B Hub control plane, and Layer 3 agency-config.json editor.

- **Orbit Kit Tier:** Layer 2 IT Admin Bundle (Privileged — Install on IT Admin Workstations Only)
- **Bundled Skills:** 12
- **License:** Apache-2.0 *(Not an officially supported Google product.)*

## What's Included

| Slash Command | Summary |
| :--- | :--- |
| `/ob-admin-adoption-dashboard` | Collects read-only project metrics (Provisioned -> Active -> MAU activation funnel, Developer Tools metrics HAU/DAU/WAU/MAU + token cache hit rate + tool calls, Usage & Spend pooled quotas... |
| `/ob-admin-configure-agency` | Interactive step-by-step IT Admin interview wizard that walks through every Layer 3 agency-config.json field one plain-English question at a time (organization identity, brand hex colors... |
| `/ob-admin-deploy-dashboards` | Deploys the bundled zero-dependency browser-only Admin Dashboards web app (assets/admin-dashboards/) to Google Cloud Run behind Identity-Aware Proxy (IAP) using a dedicated strictly... |
| `/ob-admin-deploy-skill-hub` | Dry-run-first IT Admin playbook for deploying the optional Wave 3 Tier B Agency Skill, Bulletin & Telemetry Hub (tier-b-agency-hub/) to a Zone 2 Google Cloud project on Cloud Run behind... |
| `/ob-admin-iam-drift-audit` | Runs a read-only IAM, Service Account, Secret Manager, and Cloud Run security posture audit across a GCP project - flagging primitive roles (roles/owner, roles/editor), default compute... |
| `/ob-admin-mdm-policy` | Guides IT Admins and evaluators through designing, validating, piloting, and rolling out Antigravity Desktop GA MDM Pre-Login & Central Configuration (admin_settings.json) across macOS... |
| `/ob-admin-model-lifecycle` | Guides Gemini Enterprise admins through safe model deprecation and Feature Management model-disable workflows - running read-only Cloud Trace Log Analytics (_AllSpans) SQL to identify... |
| `/ob-admin-project-bootstrap` | Provisions a billing-linked GCP project for multi-user Cloud Run + Identity-Aware Proxy (IAP) and Data Platform self-service using a Strict Least-Privilege Default (resource-scoped... |
| `/ob-admin-sharepoint-preflight` | Executes a Day-0 Microsoft SharePoint Online Data Ingestion connector pre-flight for IT Admins - generating a 100% read-only Windows PowerShell diagnostic script (_api/web nested SPWeb... |
| `/ob-admin-update` | Incrementally checks and updates installed Orbit Kit for Antigravity Admin Pack (Orbit Admin) skills and sidecar UI in under 1 second from pinned release tag orbit-v1.6.3 via path-confined... |
| `/ob-admin-user-spend-caps` | Deploys or audits a server-side per-user Antigravity spend cap (Cloud Logging sink -> Pub/Sub -> Cloud Run -> Firestore -> Cloud Identity security group -> IAM deny policy) for... |
| `/ob-admin-wif-entra-setup` | Guides IT Admins and GCP Org Admins through configuring a dedicated 1-provider Microsoft Entra ID Workforce Identity Federation (WIF) pool for Identity-Aware Proxy (IAP) or Gemini... |

### UI & Standing Rules
- **UI Panel:** Includes the **Orbit Admin** sidecar UI panel (Aux Pane & Sidebar) for keyless GCP REST dashboards, Wave 4 Sandbox Fleet visibility, Antigravity MDM policy generation, and Layer 3 `agency-config.json` configuration.
- **Standing Rules:** Includes `rules/AGENTS.md` enforcing a mandatory 4-step safe execution protocol (read-only discovery, explicit parameter verification, dry-run + rollback preview, human confirmation), strict least privilege, zero raw secrets in flags/chat, and a local change-control audit log.

## Quick Start Prompts

- `/ob-admin-deploy-dashboards Prepare a dry-run Cloud Run + IAP deployment of the bundled browser-only Admin Dashboards app`
- `/ob-admin-mdm-policy Check for any OS admin_settings.json and build a validated Antigravity GA MDM policy with rollback`
- `/ob-admin-iam-drift-audit Run a read-only IAM and Cloud Run drift audit`

## Cross-Platform & Prerequisites

Intended strictly for IT Administrators and GCP project owners on macOS, Windows, or Linux. Live GCP dashboards and dry-run plans use `gcloud` CLI or keyless Cloud Run + IAP deployment (`/ob-admin-deploy-dashboards`).

## Attribution & Source

- **Repository:** `peterfishergcp/agy_orbit-kit` (Orbit Kit for Antigravity)
- **Maintainer / Origin:** Peter Fisher (`PF-ORBIT-KIT`)
- **Security Posture:** Zero external npm runtime dependencies, zero compiled binaries, pure safe DOM UI construction, and fail-closed SHA-256 verification.
