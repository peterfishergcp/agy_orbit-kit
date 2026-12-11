# Day-0 Agency Pre-Reqs Checklist (Orbit Kit for Antigravity)

Hand this checklist to Customer IT and Security before scheduling a Super-User Builder Workshop. Completing these steps eliminates Day-1 proxy, OAuth, and IAM friction so business power users can go from prompt to clickable Stage 1 / Zone 2 tools in their first session.

## 1. Endpoint & Network Readiness (Workstations)
- [ ] **Antigravity Desktop installed (v2.39+):** Confirm standard user launch without local admin prompts.
- [ ] **Corporate TLS Proxy & HTTPS 443 Allowlist:** Allow outbound TLS 1.2+ to `antigravity.google`, `googleapis.com`, `github.com` / `raw.githubusercontent.com` (or your internal agency HTTPS mirror via `--base-url`). Orbit Kit automatically loads Windows/macOS/Linux corporate root CAs via `tls_ca.mjs`.
- [ ] **Zero Local Web Server / Zero `/tmp` Verification:** Confirm Stage 1 HTML deliverables open in Antigravity's built-in Side-Pane Preview and **Orbit Preview** (no Python, no local Node server, no `127.0.0.1` ports required).
- [ ] **Sandbox + Auto-Execution Policy:** Verify Antigravity Sandbox Mode on one IT test workstation before rolling out to business power users.

## 2. Identity & Workspace Connectors
- [ ] **Google Identity / Microsoft Entra WIF:** Confirm user sign-in via Google Workspace or Entra ID Workforce Identity Federation (for IAP error `701` troubleshooting, run `/ob-admin-wif-entra-setup` in **Orbit Admin**).
- [ ] **Enterprise Connectors (Optional on Day 1):** Verify Google Workspace (Drive, Docs, Sheets, Gmail, Calendar) or Microsoft 365 / Federated Gemini Enterprise OAuth consent for pilot users. Orbit Kit operates cleanly offline on local Markdown memory if connectors are enabled later.

## 3. Zone 2 Governed GCP Sandbox (Only Needed for Stage 2 Sharing & Live Telemetry)
- [ ] **Dedicated AI Sandbox Project + Billing Cap:** Provision a ring-fenced GCP project (`<YOUR_PROJECT_ID>`) with budget alerts and per-user soft quota caps.
- [ ] **Least-Privilege Security Group & Runtime SA:** Create an agency deployer security group and pre-provision a dedicated runtime service account (`orbitapp-runtime@<YOUR_PROJECT_ID>.iam.gserviceaccount.com`) with zero primitive `roles/owner` or `roles/editor` bindings and zero downloadable JSON keys (run `/ob-admin-project-bootstrap` for dry-run + rollback commands).
- [ ] **Telemetry Links & Per-User FinOps (Lights Up All Orbit Admin Dashboards + Tokenomics):**
  - Cloud Run, IAM Policy, Discovery Engine (Licenses, Managed Users, Data Stores), and Billing work live with zero extra setup via `Orbit Admin -> Dashboards`.
  - **1. Metadata-Only Per-User Antigravity Token Logging (no prompts, code or responses; includes each user's email):** In the Google Cloud Console, go to **`Gemini Enterprise -> Settings -> AI developer tools -> Compliance settings`** and toggle **`Metadata logging`** to **Enabled** (keep **`Prompts and responses logging`** OFF unless eDiscovery/public-records transcript capture is explicitly approved). This emits `businessaicode.googleapis.com/inference_response` with `labels.user_id`, `labels.model`, `labels.model_provider` (1P Google vs. 3P Anthropic), `promptTokenCount`, `cachedContentTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`, `quotaUnitsConsumedWtu`, and `estimatedPaygCostUsd`.
  - **2. Route Per-User Token Logs to BigQuery (Choose Either Path):**
    - *Option A (Observability Analytics `_Default` Link - Zero Sink):*
      ```bash
      gcloud logging buckets update _Default --location=global --enable-analytics --project=<YOUR_PROJECT_ID>
      gcloud logging links create default_logs_link --bucket=_Default --location=global --project=<YOUR_PROJECT_ID>
      ```
    - *Option B (Dedicated >30d FinOps Dataset + Scoped Sink):*
      ```bash
      bq mk --dataset --location=US <YOUR_PROJECT_ID>:ai_token_analytics
      gcloud logging sinks create ai-token-usage-bq-sink \
        bigquery.googleapis.com/projects/<YOUR_PROJECT_ID>/datasets/ai_token_analytics \
        --log-filter='logName="projects/<YOUR_PROJECT_ID>/logs/businessaicode.googleapis.com%2Finference_response"' \
        --use-partitioned-tables --project=<YOUR_PROJECT_ID>
      ```
      *(Then grant the sink's `writerIdentity` `roles/bigquery.dataEditor` on `<YOUR_PROJECT_ID>:ai_token_analytics`.)*
  - **3. Cloud Trace `_AllSpans` Link (Gemini Enterprise Web/Agent Per-Model Tokens):**
    ```bash
    gcloud logging links create trace_link --bucket=_Trace --location=global --project=<YOUR_PROJECT_ID>
    ```
  - **4. Hard Project Monthly Spend Limits & Single-User Quota Guardrail:**
    - Enable the Cloud Billing Budgets API so **Orbit Admin -> Tokenomics** can read live spend cap posture:
      ```bash
      gcloud services enable billingbudgets.googleapis.com --project=<YOUR_PROJECT_ID>
      ```
    - In the Console, go to **`Gemini Enterprise -> Usage & spend -> Usage tab -> Project monthly spend limit -> Set limit`** and configure a monthly hard spend cap scoped strictly to **1 project + `Vertex AI (aiplatform.googleapis.com)`** (Service ID `C7E2-9256-1C43`, which caps GE PayGo, Agent Platform, Antigravity overages, and 3P Claude), plus an optional second cap on **`Cloud Run (run.googleapis.com)`** (Service ID `152E-C115-5142`, capping the Zone 2 floor).
    - Under **`Feature usage -> Limit any single-user's quota`**, toggle **Enabled** and set a **Multiplier** (`1`–`10`, default `10`) to prevent one power user from draining the shared edition pool.
    - *Reseller Billing Note:* Cloud Billing spend caps apply to direct 1P Cloud Billing accounts only. On reseller or channel-billed projects where Cloud Billing per-user spend caps are unavailable, run `/ob-admin-user-spend-caps` in **Orbit Admin** to deploy a **server-side cap, applied within minutes** (log sink -> Pub/Sub -> Cloud Run -> Firestore -> Cloud Identity security group -> IAM deny policy; **stores the user's email and usage totals; never prompts, code or responses**; start in `monitor` mode).
- [ ] **MDM Layer 3 Config (`agency-config.json`):** Export from `Orbit Admin -> Configurations` and push via Microsoft Intune, Windows GPO, or macOS Jamf Pro (`mdm-templates/`).

## 4. Zero-Local-Footprint Regulated Option (Wave 4 Cloud Sandbox)
For **FedRAMP High, DoD IL4, CJIS**, or strict state CISO environments where agency files or local `gcloud`/CLI tooling cannot live on endpoints:
- [ ] Deploy the private-IP Shielded VM sandbox with `--stop-schedule "0 19 * * *"` (which attaches the daily auto-stop Instance Schedule + instance-scoped `compute-system` stop binding alongside the 60-minute SSH-only idle watchdog):
  ```bash
  bash wave4-cloud-sandbox/deploy/deploy-sandbox.sh \
    --project <YOUR_PROJECT_ID> --region us-east4 --zone us-east4-a \
    --stop-schedule "0 19 * * *" --apply
  ```
- [ ] Connect macOS/Linux Antigravity Desktop (`This Computer -> SSH Host`) and optionally pre-bake Orbit Kit with zero GitHub credentials on the VM:
  ```bash
  bash wave4-cloud-sandbox/scripts/setup-mac-agy-ssh.sh \
    --project <YOUR_PROJECT_ID> --zone us-east4-a \
    --prebake-orbit-kit . --agency-config layer3-configs/examples/state-dot.agency-config.json
  ```
- [ ] Verify green `1/1 Compliant` zero-trust posture and `IAM Verified` schedule status inside **`Orbit Admin -> Sandbox Fleet`**.
