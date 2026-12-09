---
name: ob-admin-adoption-dashboard
description: Collects read-only project metrics (Provisioned -> Active -> MAU activation funnel, Developer Tools metrics HAU/DAU/WAU/MAU + token cache hit rate + tool calls, Usage & Spend pooled quotas, Managed Users, Data Stores, IAM hygiene, and _AllSpans model usage) for direct import into Orbit Admin Dashboards or standalone zero-clipping HTML export via render_adoption_dashboard.mjs. Trigger on /ob-admin-adoption-dashboard, "build project adoption dashboard", "show admin health dashboard", "track seat activation funnel", or "generate executive IT admin dashboard". Don't use for modifying GCP resources or running write SQL queries.
---

# Admin Project-Wide Adoption & Operations Dashboard

**Category:** Project-Wide Analytics & Dashboards | **Risk Level:** Read-Only | **Origin:** `PF-ORBIT-ADMIN`

## Step 1: Collect Metrics (1-Click Keyless GCP REST, Guided Setup, or Standalone HTML)
1. **1-Click Keyless Live GCP REST (`Orbit Admin -> Dashboards -> Refresh Live`):** Reads live Discovery Engine (`userLicenses`, `engines`, `dataStores`), Cloud Run + IAP, `cloudresourcemanager` IAM policy, auto-discovered Cloud Trace `_AllSpans` BigQuery datasets, and Cloud Billing using the active signed-in `gcloud` account (zero service-account JSON keys). If any source badge shows `Setup`, click **`Set Up Live Telemetry ->`** to run a read-only IAM/API check and dry-run `_Trace -> trace_link._AllSpans` BigQuery link walkthrough (always pausing before any mutation).
2. **Offline Embedded JSON (`Orbit Admin -> Dashboards -> Import JSON`):** Gather strictly read-only metrics (`gcloud run services list --limit=50`, `gcloud projects get-iam-policy`, optional parameterized read-only BigQuery SQL with `maximumBytesBilled` cap) and output a clean JSON snapshot the admin can paste into **`Orbit Admin -> Dashboards -> Import JSON`** to populate all 5 sub-tabs (`Adoption & Rollout`, `Developer Tools & Metrics`, `Usage & Spend`, `Managed Users`, `Data Stores`), `Security`, and `Tokenomics`.
3. **Optional Standalone HTML Export:** Render deterministically via the bundled zero-clipping script:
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
