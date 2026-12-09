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
- [ ] **Telemetry Links (Lights Up All Orbit Admin Dashboards):**
  - Cloud Run, IAM Policy, Discovery Engine (Licenses, Managed Users, Data Stores), and Billing work live with zero extra setup via `Orbit Admin -> Dashboards`.
  - To light up **Developer Tools & OTel Spans (`_AllSpans`)**, link the project's `_Trace` Log Analytics bucket to BigQuery once:
    ```bash
    gcloud logging links create trace_link --bucket=_Trace --location=global --project=<YOUR_PROJECT_ID>
    ```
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
