# Wave 4: Governed Cloud Sandbox (Antigravity `SSH Host` Bridge)

Wave 4 pairs **Antigravity Desktop (v2.39+ `This Computer -> SSH Host`)** with a zero-trust, private-IP Google Cloud sandbox inside an agency's own VPC. It provides an immediate, compliant, zero-local-footprint bridge for **FedRAMP High, DoD IL4, and CJIS** agencies today while managed Gemini Agent completes government accreditation.

![Wave 4 Governed Cloud Sandbox Architecture](../docs/screenshots/orbit-wave4-cloud-sandbox.png)

## Security, Compliance & Visibility Architecture

- **Zero Public Attack Surface:** Runs inside a dedicated isolated custom VPC (`orbit-sandbox-vpc`, `/24` private subnet) with `--no-address` (zero external IP), Private Google Access, logged Cloud NAT egress, and an IAP-only ingress firewall (`35.235.240.0/20` -> `tcp:22`) bound strictly to the sandbox service account. Zero modifications to existing VPCs, Cloud Run services, or Gemini Enterprise deployments.
- **Identity-Rooted Access (OS Login):** SSH access is enforced via IAM (`OS Login`), eliminating unmanaged static SSH keys. Revoking a user's IAM role immediately cuts sandbox access without touching their laptop.
- **Hardware Attestation & Least-Privilege SA:** Shielded VM Secure Boot, vTPM, and Integrity Monitoring verify every boot. A dedicated `orbit-sandbox-sa` carries only `roles/logging.logWriter` and `roles/monitoring.metricWriter` (zero Default Compute SA, zero downloadable JSON keys). Optional `--with-confidential-compute` (AMD SEV on `n2d-standard-4`) and `--kms-key` (CMEK) flags are included for agencies with stricter mandates.
- **End-to-End Monitoring & Fleet Visibility:** Google Cloud Ops Agent ships Linux `auditd` command/config logs, `/var/log/auth.log`, idle lifecycle events, and host CPU/memory/disk metrics to Cloud Logging and Cloud Monitoring alongside IAP audit logs, VPC Flow Logs, and Cloud NAT logs. View all live sandboxes, compliance badges, host health, IAP sessions, NAT top destinations, and gated Wake/Park controls directly inside **Orbit Admin -> Sandbox Fleet**, or run the read-only SQL views in [`monitoring/sandbox-visibility-views.sql`](monitoring/sandbox-visibility-views.sql).
- **Automatic Cost Control (Dual Layer):** Built-in systemd idle watchdog keys strictly on live SSH tunnels (`tcp:22`) and interactive shells (`who`), parking the VM cleanly after 60 minutes of zero active tunnels (`$0/hr` compute when parked, `$0` control-plane fee in Tier 1) even if background server daemons remain warm. Pass `--stop-schedule "0 19 * * *" --schedule-timezone America/Los_Angeles` to attach an optional native Compute Engine daily auto-stop **Instance Schedule** backstop.

## Quick Demo Setup (macOS / Linux -> Antigravity Desktop `SSH Host`)

### Step 1: Preview the Dry-Run Plan (Zero GCP Mutations)

```bash
bash wave4-cloud-sandbox/deploy/deploy-sandbox.sh \
  --project YOUR_PROJECT_ID \
  --region us-east4 \
  --zone us-east4-a
```

*(Optional: pass `--admin-settings mdm-templates/antigravity-mdm/admin_settings.enterprise.example.json` to validate and install a root-owned `0644` `/etc/antigravity/admin_settings.json` MDM pre-login policy inside the sandbox VM. Off by default; dry-run prints the exact rollback command to remove it.)*

### Step 2: Deploy the Isolated Cloud Sandbox

```bash
bash wave4-cloud-sandbox/deploy/deploy-sandbox.sh \
  --project YOUR_PROJECT_ID \
  --region us-east4 \
  --zone us-east4-a \
  --apply
```

### Step 3: Run the macOS Antigravity Connector Script on Your Mac

Run this single script on your Mac (requires `gcloud auth login` against your GCP account). It wakes the sandbox if parked, registers your SSH key with OS Login, writes a backed-up `Host orbit-cloud-sandbox` IAP tunnel entry into `~/.ssh/config`, verifies live `auditd` + Ops Agent telemetry, and installs `remote-cloud-auth.md` in the sandbox:

```bash
bash wave4-cloud-sandbox/scripts/setup-mac-agy-ssh.sh \
  --project YOUR_PROJECT_ID \
  --zone us-east4-a \
  --name orbit-cloud-sandbox
```

### Step 4: Connect Inside Antigravity Mac App

1. Open **Antigravity Desktop (v2.39+)** on your Mac.
2. Click **`This Computer`** above the prompt box.
3. Choose **`SSH Host` -> `orbit-cloud-sandbox`**.
4. Open `~/workspace` on the remote cloud sandbox and run any workflow.

![Live Antigravity Desktop connected to Wave 4 Cloud Sandbox](../docs/screenshots/orbit-wave4-live-sandbox.jpg)

### Step 5: Wake, Inspect Fleet Visibility, Park, or Tear Down

Monitor live compliance badges, Ops Agent CPU/memory/disk metrics, Compute Engine auto-stop schedules, IAP/OS Login sessions, Cloud NAT egress, decoded `auditd` logs, and gated **Wake VM / Park ($0/hr)** controls directly in **Orbit Admin -> Sandbox Fleet**, or via CLI:

![Orbit Admin Wave 4 Sandbox Fleet Governance](../docs/screenshots/orbit-admin-sandbox-fleet.png)

```bash
# Wake a parked sandbox VM and verify IAP SSH readiness (without rewriting ~/.ssh/config)
bash wave4-cloud-sandbox/scripts/setup-mac-agy-ssh.sh --project YOUR_PROJECT_ID --zone us-east4-a --name orbit-cloud-sandbox --check

# Or start directly via gcloud (allow ~20-35s for sshd over IAP before connecting)
gcloud compute instances start orbit-cloud-sandbox --project=YOUR_PROJECT_ID --zone=us-east4-a

# Read-only IT Admin fleet visibility & audit commands
bash wave4-cloud-sandbox/deploy/deploy-sandbox.sh --project YOUR_PROJECT_ID --status

# Park immediately after demo ($0/hr compute)
bash wave4-cloud-sandbox/scripts/setup-mac-agy-ssh.sh --project YOUR_PROJECT_ID --zone us-east4-a --stop

# Full rollback (removes only Wave 4 sandbox resources; touches nothing else)
bash wave4-cloud-sandbox/deploy/deploy-sandbox.sh --project YOUR_PROJECT_ID --region us-east4 --zone us-east4-a --teardown
bash wave4-cloud-sandbox/scripts/setup-mac-agy-ssh.sh --remove-ssh-config
```

## Scaling to Tier 2 (Managed Multi-User Fleet via Cloud Workstations)

When an agency graduates from a Tier 1 pilot VM to a department-wide multi-user fleet with pooled container images and per-user quotas, see [`deploy/workstations-reference.sh`](deploy/workstations-reference.sh) (dry-run by default; note the ~$0.20/hr Cloud Workstations cluster control-plane fee even with `--pool-size=0`).
