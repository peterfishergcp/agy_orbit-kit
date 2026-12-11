---
name: ob-admin-adoption-dashboard
description: Collects read-only project metrics (Provisioned -> Active -> MAU activation funnel, Developer Tools metrics HAU/DAU/WAU/MAU + token cache hit rate + tool calls, Usage & Spend pooled quotas, Managed Users, Data Stores, IAM hygiene, and _AllSpans model usage) for direct import into Orbit Admin Dashboards or standalone zero-clipping HTML export via render_adoption_dashboard.mjs. Trigger on /ob-admin-adoption-dashboard, "build project adoption dashboard", "show admin health dashboard", "track seat activation funnel", or "generate executive IT admin dashboard". Don't use for modifying GCP resources or running write SQL queries.
---

# Admin Project-Wide Adoption & Operations Dashboard

**Category:** Project-Wide Analytics & Dashboards | **Risk Level:** Read-Only | **Origin:** `PF-ORBIT-ADMIN`

## Step 1: Collect Metrics (1-Click Keyless GCP REST, Guided Setup, or Standalone HTML)
1. **1-Click Keyless Live GCP REST (`Orbit Admin -> Dashboards / Tokenomics -> Refresh Live`):** Reads live Discovery Engine (`userLicenses`, `licenseConfigs` paid vs. `freeTrial`, `engines`, `dataStores`), Cloud Run + IAP, `cloudresourcemanager` IAM policy, auto-discovered Cloud Trace `_AllSpans` BigQuery datasets (per-model `gen_ai.usage.{input,output}_tokens`), auto-discovered per-user Antigravity `businessaicode.googleapis.com/inference_response` logs (BigQuery sink, `_Default` Log Analytics `_AllLogs`, or Cloud Logging sample), Cloud Billing, and live `billingbudgets.googleapis.com` Project Monthly Spend Caps (`aiplatform.googleapis.com` & `run.googleapis.com`) using the active signed-in `gcloud` account (zero service-account JSON keys).
2. **New Agency Project Guided Setup (`Set Up Live Telemetry ->` / `Set Up Per-User Logging & Spend Caps ->`):** Always run read-only checks first and **pause for explicit approval** before any mutating command:
   - **Metadata-Only Per-User Token Logging (no prompts, code or responses; includes each user's email):** Enable **`Gemini Enterprise -> Settings -> AI developer tools -> Compliance settings -> Metadata logging`** (leave `Prompts and responses logging` OFF unless eDiscovery is approved), then route `businessaicode.googleapis.com/inference_response` to BigQuery via either `_Default` Observability Analytics link (`gcloud logging buckets update _Default --location=global --enable-analytics --project=<PROJECT_ID>` + `gcloud logging links create default_logs_link --bucket=_Default --location=global --project=<PROJECT_ID>`) OR a dedicated FinOps dataset + sink (`bq mk --dataset --location=US <PROJECT_ID>:ai_token_analytics` + `gcloud logging sinks create ai-token-usage-bq-sink bigquery.googleapis.com/projects/<PROJECT_ID>/datasets/ai_token_analytics --log-filter='logName="projects/<PROJECT_ID>/logs/businessaicode.googleapis.com%2Finference_response"' --use-partitioned-tables --project=<PROJECT_ID>` + grant `writerIdentity` `roles/bigquery.dataEditor`).
   - **GE `_AllSpans` Trace Link:** `gcloud logging links create trace_link --bucket=_Trace --location=global --project=<PROJECT_ID>` (rollback: `gcloud logging links delete trace_link --bucket=_Trace --location=global --project=<PROJECT_ID>`).
   - **Project Monthly Spend Caps, Single-User Multiplier & Reseller Per-User Option:** Enable `billingbudgets.googleapis.com` (`gcloud services enable billingbudgets.googleapis.com --project=<PROJECT_ID>`), set **`Project monthly spend limit`** under **`Gemini Enterprise -> Usage & spend -> Usage`** scoped to **1 project + `Vertex AI (aiplatform.googleapis.com)`** (Service ID `C7E2-9256-1C43`) plus optional **`Cloud Run (run.googleapis.com)`** (`152E-C115-5142`), and enable **`Limit any single-user's quota`** (Multiplier `1`–`10`). Note: Cloud Billing spend caps apply to direct 1P Cloud Billing accounts only; on reseller or channel-billed projects where Cloud Billing per-user spend caps are unavailable, offer `/ob-admin-user-spend-caps` (a **server-side cap, applied within minutes**, via log sink -> Pub/Sub -> Cloud Run -> Firestore -> Cloud Identity security group -> IAM deny policy; **stores the user's email and usage totals; never prompts, code or responses**; start in `monitor` mode).
   - **Official Token Counting Rule:** `cachedContentTokenCount` is a **subset** of `promptTokenCount` — never add cached tokens onto input or total tokens; `totalTokenCount` is authoritative.
3. **Offline Embedded JSON (`Orbit Admin -> Dashboards -> Import JSON`):** Gather strictly read-only metrics (`gcloud run services list --limit=50`, `gcloud projects get-iam-policy`, optional parameterized read-only BigQuery SQL with `maximumBytesBilled` cap) and output a clean JSON snapshot the admin can paste into **`Orbit Admin -> Dashboards -> Import JSON`** to populate all 5 sub-tabs (`Adoption & Rollout`, `Developer Tools & Metrics`, `Usage & Spend`, `Managed Users`, `Data Stores`), `Security`, and `Tokenomics`.
4. **Optional Standalone HTML Export:** Render deterministically via the bundled zero-clipping script:
   ```bash
   node ~/.gemini/config/plugins/orbit-admin/skills/ob-admin-adoption-dashboard/scripts/render_adoption_dashboard.mjs \
     --out ~/.gemini/antigravity/plugin_data/orbit-kit/admin/dashboards/adoption_dashboard.html \
     --data <OPTIONAL_METRICS_JSON_PATH>
   ```

## Step 2: Mandatory Zero-Clipping Visual & Security Rules
- Never place centered/white text inside narrow proportional funnel bars — always render full-width horizontal tracks with labels, counts, and `%` badges cleanly outside the fill bar.
- Auto-flag any cohort with `>1,000` provisioned seats and `<10%` active seats as an **Activation Blocker**.
- Construct all DOM nodes via `document.createElement` and `textContent`; reject any write SQL (`DROP`, `DELETE`, `UPDATE`, `INSERT`, `ALTER`, `TRUNCATE`).

## Rollback Procedure
Read-only generator - delete local snapshot JSON or HTML files under `~/.gemini/antigravity/plugin_data/orbit-kit/admin/` at any time with zero impact on Google Cloud resources.
