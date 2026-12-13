#!/usr/bin/env bash
# Copyright 2026 Google LLC
# SPDX-License-Identifier: Apache-2.0
#
# Wave 4 Cloud Sandbox Provisioner (Tier 1: Private-IP Shielded GCE VM + IAP + OS Login)
# Safe-by-default: prints dry-run + rollback plan unless --apply is explicitly passed.
#
# Guardrails enforced:
#   - Isolated custom VPC (zero changes to existing default VPCs, Cloud Run, or GE apps)
#   - Zero external/public IP address (--no-address)
#   - IAP-only ingress firewall (35.235.240.0/20 tcp:22) bound to dedicated SA
#   - Shielded VM (Secure Boot + vTPM + Integrity Monitoring) + OS Login IAM auth
#   - Dedicated least-privilege SA (logging.logWriter + monitoring.metricWriter only)
#   - No Default Compute SA, no SA JSON keys, no CMEK required by default (optional flag)
#   - Ops Agent + Linux auditd + 60-minute idle auto-stop ($0/hr compute when parked)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STARTUP_SCRIPT="${SCRIPT_DIR}/../scripts/sandbox-startup.sh"

PROJECT_ID="${ORBIT_SANDBOX_PROJECT:-}"
REGION="us-east4"
ZONE="us-east4-a"
VM_NAME="orbit-cloud-sandbox"
MACHINE_TYPE="e2-standard-4"
DISK_SIZE="50GB"
VPC_NAME="orbit-sandbox-vpc"
SUBNET_NAME="orbit-sandbox-subnet"
SUBNET_RANGE="10.240.0.0/24"
ROUTER_NAME="orbit-sandbox-router"
NAT_NAME="orbit-sandbox-nat"
FIREWALL_NAME="orbit-sandbox-allow-iap-ssh"
SA_NAME="orbit-sandbox-sa"
IDLE_MINUTES="60"
STOP_SCHEDULE=""
SCHEDULE_TIMEZONE="America/Los_Angeles"
SCHEDULE_NAME="orbit-sandbox-auto-stop"
CONFIDENTIAL_COMPUTE=0
KMS_KEY=""
ADMIN_SETTINGS_FILE=""
MODE="dry-run" # dry-run | apply | status | teardown

usage() {
  cat <<'EOF'
Usage:
  bash wave4-cloud-sandbox/deploy/deploy-sandbox.sh --project <PROJECT_ID> [options]

Modes (default: --dry-run):
  --dry-run                    Print exact gcloud commands + rollback plan without mutating GCP
  --apply                      Execute provisioning inside an isolated custom VPC
  --status                     Read-only fleet visibility & compliance posture check
  --teardown                   Cleanly delete sandbox VM, isolated VPC/NAT/firewall, and sandbox SA

Options:
  --project <PROJECT_ID>       Target GCP project ID (required)
  --region <REGION>            GCP region (default: us-east4)
  --zone <ZONE>                GCP zone (default: us-east4-a)
  --name <VM_NAME>             Sandbox VM name (default: orbit-cloud-sandbox)
  --machine-type <TYPE>        Machine type (default: e2-standard-4; use n2d-standard-4 for Confidential VM)
  --disk-size <SIZE>           Boot disk size (default: 50GB)
  --idle-minutes <N>           Auto-stop after N idle minutes with 0 SSH tunnels; 0 disables (default: 60)
  --stop-schedule <CRON>       Optional native GCE daily stop CRON (e.g. "0 19 * * *" for 7:00 PM hard backstop)
  --schedule-timezone <IANA>   IANA timezone for --stop-schedule (default: America/Los_Angeles)
  --schedule-name <NAME>       Resource policy name for --stop-schedule (default: orbit-sandbox-auto-stop)
  --with-confidential-compute  Enable AMD SEV Confidential Compute (requires n2d/c2d/c3 machine type)
  --kms-key <FULL_KEY_URI>     Optional CMEK key for boot disk (omitted by default)
  --admin-settings <PATH>      Optional validated Antigravity admin_settings.json to install at /etc/antigravity/admin_settings.json (root:root 0644)
  -h, --help                   Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT_ID="$2"; shift 2 ;;
    --region) REGION="$2"; shift 2 ;;
    --zone) ZONE="$2"; shift 2 ;;
    --name) VM_NAME="$2"; shift 2 ;;
    --machine-type) MACHINE_TYPE="$2"; shift 2 ;;
    --disk-size) DISK_SIZE="$2"; shift 2 ;;
    --idle-minutes) IDLE_MINUTES="$2"; shift 2 ;;
    --stop-schedule) STOP_SCHEDULE="$2"; shift 2 ;;
    --schedule-timezone) SCHEDULE_TIMEZONE="$2"; shift 2 ;;
    --schedule-name) SCHEDULE_NAME="$2"; shift 2 ;;
    --with-confidential-compute) CONFIDENTIAL_COMPUTE=1; shift ;;
    --kms-key) KMS_KEY="$2"; shift 2 ;;
    --admin-settings) ADMIN_SETTINGS_FILE="$2"; shift 2 ;;
    --dry-run) MODE="dry-run"; shift ;;
    --apply) MODE="apply"; shift ;;
    --status) MODE="status"; shift ;;
    --teardown) MODE="teardown"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 1 ;;
  esac
done

if [ -z "$PROJECT_ID" ]; then
  echo "ERROR: --project <PROJECT_ID> is required (never hardcoded)." >&2
  usage
  exit 1
fi

if ! [[ "$PROJECT_ID" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]; then
  echo "ERROR: Invalid GCP project ID format: $PROJECT_ID" >&2
  exit 1
fi

if [ -n "$STOP_SCHEDULE" ] && ! [[ "$STOP_SCHEDULE" =~ ^[0-9*,/-]+[[:space:]]+[0-9*,/-]+[[:space:]]+[0-9*,/-]+[[:space:]]+[0-9*,/-]+[[:space:]]+[0-9*,/-]+$ ]]; then
  echo "ERROR: Invalid --stop-schedule 5-field CRON expression: $STOP_SCHEDULE" >&2
  exit 1
fi

if ! [[ "$SCHEDULE_TIMEZONE" =~ ^[A-Za-z0-9_/+.-]{2,64}$ ]]; then
  echo "ERROR: Invalid --schedule-timezone value: $SCHEDULE_TIMEZONE" >&2
  exit 1
fi

if ! [[ "$SCHEDULE_NAME" =~ ^[a-z][a-z0-9-]{1,61}[a-z0-9]$ ]]; then
  echo "ERROR: Invalid --schedule-name value: $SCHEDULE_NAME" >&2
  exit 1
fi

if [ "$CONFIDENTIAL_COMPUTE" -eq 1 ] && [[ "$MACHINE_TYPE" == e2-* ]]; then
  echo "ERROR: --with-confidential-compute is incompatible with $MACHINE_TYPE. Use --machine-type n2d-standard-4 (or c2d/c3)." >&2
  exit 1
fi

validate_admin_settings_file() {
  local f="$1"
  if [ ! -f "$f" ] || [ -L "$f" ]; then
    echo "ERROR: --admin-settings must point to an existing regular non-symlink JSON file: $f" >&2
    exit 1
  fi
  local size_bytes
  size_bytes="$(wc -c < "$f" | tr -d ' ')"
  if [ "$size_bytes" -eq 0 ] || [ "$size_bytes" -gt 65536 ]; then
    echo "ERROR: --admin-settings file must be between 1 and 65536 bytes (got ${size_bytes})." >&2
    exit 1
  fi
  if command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("node:fs");
      const raw = fs.readFileSync(process.argv[1], "utf8");
      if (/BEGIN [A-Z ]*PRIVATE KEY|\bAIza[0-9A-Za-z_-]{35}\b|\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/.test(raw)) {
        console.error("ERROR: --admin-settings must never contain private keys or API tokens.");
        process.exit(1);
      }
      let obj;
      try { obj = JSON.parse(raw); } catch (e) { console.error("ERROR: Invalid JSON in --admin-settings: " + e.message); process.exit(1); }
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        console.error("ERROR: --admin-settings must be a JSON object.");
        process.exit(1);
      }
      const ac = obj.authControls;
      if (ac !== undefined) {
        if (!ac || typeof ac !== "object" || Array.isArray(ac)) { console.error("ERROR: authControls must be an object."); process.exit(1); }
        const hasP = typeof ac.gcpProjectId === "string" && ac.gcpProjectId.length > 0;
        const hasL = typeof ac.gcpLocation === "string" && ac.gcpLocation.length > 0;
        const hasT = typeof ac.licenseType === "string" && ac.licenseType.length > 0;
        if ((hasP || hasL) && !(hasP && hasL && hasT)) {
          console.error("ERROR: authControls dependentRequired violation - gcpProjectId, gcpLocation, and licenseType must all be set together.");
          process.exit(1);
        }
        if (hasP && !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(ac.gcpProjectId)) { console.error("ERROR: Invalid authControls.gcpProjectId."); process.exit(1); }
        if (hasL && !["global", "us", "eu"].includes(ac.gcpLocation)) { console.error("ERROR: authControls.gcpLocation must be global, us, or eu."); process.exit(1); }
        if (hasT && !["enterprise", "paygo"].includes(ac.licenseType)) { console.error("ERROR: authControls.licenseType must be enterprise or paygo."); process.exit(1); }
        if (ac.wifProvider !== undefined) {
          const re = /^(?:\/\/iam\.googleapis\.com\/)?locations\/[^/\s]+\/workforcePools\/[^/\s]+\/providers\/[^/\s]+$/;
          if (typeof ac.wifProvider !== "string" || ac.wifProvider.includes("..") || !re.test(ac.wifProvider)) {
            console.error("ERROR: Invalid authControls.wifProvider format.");
            process.exit(1);
          }
        }
      }
    ' "$f"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c '
import json, re, sys
raw = open(sys.argv[1], encoding="utf-8").read()
if re.search(r"BEGIN [A-Z ]*PRIVATE KEY|\bAIza[0-9A-Za-z_-]{35}\b|\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b", raw):
    sys.exit("ERROR: --admin-settings must never contain private keys or API tokens.")
obj = json.loads(raw)
if not isinstance(obj, dict):
    sys.exit("ERROR: --admin-settings must be a JSON object.")
ac = obj.get("authControls")
if ac is not None:
    if not isinstance(ac, dict):
        sys.exit("ERROR: authControls must be an object.")
    has_p = bool(ac.get("gcpProjectId"))
    has_l = bool(ac.get("gcpLocation"))
    has_t = bool(ac.get("licenseType"))
    if (has_p or has_l) and not (has_p and has_l and has_t):
        sys.exit("ERROR: authControls dependentRequired violation - gcpProjectId, gcpLocation, and licenseType must all be set together.")
    if has_l and ac["gcpLocation"] not in ("global", "us", "eu"):
        sys.exit("ERROR: authControls.gcpLocation must be global, us, or eu.")
    if has_t and ac["licenseType"] not in ("enterprise", "paygo"):
        sys.exit("ERROR: authControls.licenseType must be enterprise or paygo.")
    wp = ac.get("wifProvider")
    if wp is not None and (not isinstance(wp, str) or ".." in wp or not re.match(r"^(//iam\.googleapis\.com/)?locations/[^/\s]+/workforcePools/[^/\s]+/providers/[^/\s]+$", wp)):
        sys.exit("ERROR: Invalid authControls.wifProvider format.")
' "$f"
  elif command -v jq >/dev/null 2>&1; then
    jq -e 'type == "object"' "$f" >/dev/null || { echo "ERROR: --admin-settings must be a valid JSON object." >&2; exit 1; }
  else
    echo "ERROR: node, python3, or jq is required to validate --admin-settings locally." >&2
    exit 1
  fi
}

if [ -n "$ADMIN_SETTINGS_FILE" ]; then
  validate_admin_settings_file "$ADMIN_SETTINGS_FILE"
fi

SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

if [ "$MODE" = "status" ]; then
  echo "=== Orbit Wave 4 Cloud Sandbox Fleet Visibility ($PROJECT_ID) ==="
  gcloud compute instances list \
    --project="$PROJECT_ID" \
    --filter="labels.wave=wave4-cloud-sandbox" \
    --format="table(name,zone.basename(),status,machineType.basename(),networkInterfaces[0].networkIP:label=PRIVATE_IP,networkInterfaces[0].accessConfigs[0].natIP.yesno(no=NONE):label=PUBLIC_IP,shieldedInstanceConfig.enableSecureBoot:label=SECURE_BOOT,resourcePolicies.basename():label=SCHEDULES,serviceAccounts[0].email:label=SERVICE_ACCOUNT)" \
    --quiet

  echo ""
  echo "=== Recent Cloud Logging Audit Commands (Copy/Run Read-Only) ==="
  echo "# IAP TCP SSH tunnel events:"
  echo "gcloud logging read 'protoPayload.serviceName=\"iap.googleapis.com\"' --project=${PROJECT_ID} --limit=15 --format='table(timestamp,protoPayload.authenticationInfo.principalEmail,protoPayload.methodName)'"
  echo ""
  echo "# Host Linux auditd + Ops Agent telemetry:"
  echo "gcloud logging read 'logName:\"orbit_auditd\" OR logName:\"orbit_auth\" OR logName:\"orbit_lifecycle\"' --project=${PROJECT_ID} --limit=20 --format='table(timestamp,logName.basename(),jsonPayload.message)'"
  exit 0
fi

print_plan() {
  cat <<EOF
========================================================================
Orbit Wave 4 Cloud Sandbox Plan ($(printf '%s' "$MODE" | tr '[:lower:]' '[:upper:]'))
========================================================================
Project:       ${PROJECT_ID}
Region / Zone: ${REGION} / ${ZONE}
Sandbox VM:    ${VM_NAME} (${MACHINE_TYPE}, ${DISK_SIZE}, Debian 12 Shielded VM)
Network:       Isolated VPC ${VPC_NAME} / ${SUBNET_NAME} (${SUBNET_RANGE}, Private IP ONLY)
Ingress:       IAP TCP Tunnel ONLY (35.235.240.0/20 -> tcp:22, target SA bound)
Egress:        Private Google Access + Logged Cloud NAT (${NAT_NAME})
Identity:      OS Login IAM SSH + least-privilege SA (${SA_EMAIL})
Telemetry:     VPC Flow Logs + NAT Logs + Firewall Logs + Ops Agent + Linux auditd
Cost Control:  Idle auto-stop after ${IDLE_MINUTES} min of 0 SSH tunnels (\$0/hr when parked)
Hard Schedule: $([ -n "$STOP_SCHEDULE" ] && echo "${SCHEDULE_NAME}: stop '${STOP_SCHEDULE}' (${SCHEDULE_TIMEZONE})" || echo "Off (pass --stop-schedule '0 19 * * *' for daily backstop)")
Confidential:  $([ "$CONFIDENTIAL_COMPUTE" -eq 1 ] && echo "ENABLED (AMD SEV)" || echo "Off (optional upgrade)")
CMEK Key:      $([ -n "$KMS_KEY" ] && echo "$KMS_KEY" || echo "Google-managed encryption (optional upgrade)")
Antigravity MDM: $([ -n "$ADMIN_SETTINGS_FILE" ] && echo "ENABLED -> /etc/antigravity/admin_settings.json (validated from ${ADMIN_SETTINGS_FILE}, root:root 0644)" || echo "Off (optional: pass --admin-settings <path>)")
Blast Radius:  Zero modifications to default VPC, Cloud Run, or Gemini Enterprise apps
========================================================================

[1/7] Create isolated custom VPC:
  gcloud compute networks create ${VPC_NAME} --project=${PROJECT_ID} --subnet-mode=custom --bgp-routing-mode=regional --quiet

[2/7] Create private subnet with Private Google Access + VPC Flow Logs:
  gcloud compute networks subnets create ${SUBNET_NAME} --project=${PROJECT_ID} --network=${VPC_NAME} --region=${REGION} --range=${SUBNET_RANGE} --enable-private-ip-google-access --enable-flow-logs --quiet

[3/7] Create Cloud Router + logged Cloud NAT for private outbound updates:
  gcloud compute routers create ${ROUTER_NAME} --project=${PROJECT_ID} --network=${VPC_NAME} --region=${REGION} --quiet
  gcloud compute routers nats create ${NAT_NAME} --project=${PROJECT_ID} --router=${ROUTER_NAME} --region=${REGION} --auto-allocate-nat-external-ips --nat-custom-subnet-ip-ranges=${SUBNET_NAME} --enable-logging --quiet

[4/7] Create dedicated least-privilege sandbox SA (zero Default Compute SA, zero JSON keys):
  gcloud iam service-accounts create ${SA_NAME} --project=${PROJECT_ID} --display-name="Orbit Wave 4 Cloud Sandbox SA" --quiet
  gcloud projects add-iam-policy-binding ${PROJECT_ID} --member="serviceAccount:${SA_EMAIL}" --role="roles/logging.logWriter" --condition=None --quiet
  gcloud projects add-iam-policy-binding ${PROJECT_ID} --member="serviceAccount:${SA_EMAIL}" --role="roles/monitoring.metricWriter" --condition=None --quiet

[5/7] Create IAP-only SSH ingress firewall rule (35.235.240.0/20 -> tcp:22, logged):
  gcloud compute firewall-rules create ${FIREWALL_NAME} --project=${PROJECT_ID} --network=${VPC_NAME} --direction=INGRESS --action=ALLOW --rules=tcp:22 --source-ranges=35.235.240.0/20 --target-service-accounts=${SA_EMAIL} --enable-logging --quiet

[6/7] Create hardened Private-IP Shielded VM with OS Login + Ops Agent + auditd + idle auto-stop:
  gcloud compute instances create ${VM_NAME} --project=${PROJECT_ID} --zone=${ZONE} --machine-type=${MACHINE_TYPE} --image-family=debian-12 --image-project=debian-cloud --boot-disk-size=${DISK_SIZE} --boot-disk-type=pd-balanced --subnet=${SUBNET_NAME} --no-address --service-account=${SA_EMAIL} --scopes=logging-write,monitoring-write --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring --metadata=enable-oslogin=TRUE,orbit-idle-minutes=${IDLE_MINUTES} --metadata-from-file=startup-script=${STARTUP_SCRIPT}$([ -n "$ADMIN_SETTINGS_FILE" ] && printf ',orbit-admin-settings=%s' "$ADMIN_SETTINGS_FILE") --labels=managed-by=orbit-kit,wave=wave4-cloud-sandbox,compliance=fedramp-high-il4-cjis-ready --quiet
EOF
  if [ -n "$ADMIN_SETTINGS_FILE" ]; then
    cat <<EOF

[Optional MDM Rollback] Remove /etc/antigravity/admin_settings.json from the sandbox VM:
  gcloud compute instances remove-metadata ${VM_NAME} --project=${PROJECT_ID} --zone=${ZONE} --keys=orbit-admin-settings --quiet
  gcloud compute ssh ${VM_NAME} --project=${PROJECT_ID} --zone=${ZONE} --tunnel-through-iap --command='sudo rm -f /etc/antigravity/admin_settings.json'
EOF
  fi
  if [ -n "$STOP_SCHEDULE" ]; then
    cat <<EOF

[Optional] Attach native GCE Instance Schedule (${SCHEDULE_NAME}) + instance-scoped stop IAM binding:
  gcloud compute resource-policies create instance-schedule ${SCHEDULE_NAME} --project=${PROJECT_ID} --region=${REGION} --vm-stop-schedule="${STOP_SCHEDULE}" --timezone="${SCHEDULE_TIMEZONE}" --description="Orbit Wave 4 daily auto-stop cost guard" --quiet
  gcloud compute instances add-resource-policies ${VM_NAME} --project=${PROJECT_ID} --zone=${ZONE} --resource-policies=${SCHEDULE_NAME} --quiet
  PROJECT_NUMBER=\$(gcloud projects describe ${PROJECT_ID} --format="value(projectNumber)" --quiet)
  gcloud compute instances add-iam-policy-binding ${VM_NAME} --project=${PROJECT_ID} --zone=${ZONE} --member="serviceAccount:service-\${PROJECT_NUMBER}@compute-system.iam.gserviceaccount.com" --role="roles/compute.instanceAdmin.v1" --quiet
EOF
  fi
  cat <<EOF

[7/7] Rollback / Teardown Plan:
  bash wave4-cloud-sandbox/deploy/deploy-sandbox.sh --project ${PROJECT_ID} --region ${REGION} --zone ${ZONE} --name ${VM_NAME} --teardown
EOF
}

if [ "$MODE" = "dry-run" ]; then
  print_plan
  echo ""
  echo "Dry-run complete (zero resources modified). Pass --apply to deploy."
  exit 0
fi

if [ "$MODE" = "teardown" ]; then
  echo "=== Tearing down Orbit Wave 4 Cloud Sandbox in ${PROJECT_ID} ==="
  PROJ_NUM_TD="$(gcloud projects describe "${PROJECT_ID}" --format="value(projectNumber)" --quiet 2>/dev/null || true)"
  if [ -n "$PROJ_NUM_TD" ]; then
    gcloud compute instances remove-iam-policy-binding "${VM_NAME}" \
      --project="${PROJECT_ID}" --zone="${ZONE}" \
      --member="serviceAccount:service-${PROJ_NUM_TD}@compute-system.iam.gserviceaccount.com" \
      --role="roles/compute.instanceAdmin.v1" --quiet >/dev/null 2>&1 || true
  fi
  gcloud compute instances remove-resource-policies "${VM_NAME}" --resource-policies="${SCHEDULE_NAME}" --zone="${ZONE}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1 || true
  gcloud compute instances delete "${VM_NAME}" --project="${PROJECT_ID}" --zone="${ZONE}" --quiet || true
  gcloud compute resource-policies delete "${SCHEDULE_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1 || true
  gcloud compute firewall-rules delete "${FIREWALL_NAME}" --project="${PROJECT_ID}" --quiet || true
  gcloud compute routers nats delete "${NAT_NAME}" --router="${ROUTER_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet || true
  gcloud compute routers delete "${ROUTER_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet || true
  gcloud compute networks subnets delete "${SUBNET_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet || true
  gcloud compute networks delete "${VPC_NAME}" --project="${PROJECT_ID}" --quiet || true
  gcloud projects remove-iam-policy-binding "${PROJECT_ID}" --member="serviceAccount:${SA_EMAIL}" --role="roles/logging.logWriter" --quiet || true
  gcloud projects remove-iam-policy-binding "${PROJECT_ID}" --member="serviceAccount:${SA_EMAIL}" --role="roles/monitoring.metricWriter" --quiet || true
  gcloud iam service-accounts delete "${SA_EMAIL}" --project="${PROJECT_ID}" --quiet || true
  echo "Teardown complete. No other VPCs, Cloud Run services, or GE apps were touched."
  exit 0
fi

# --apply mode
if [ ! -f "$STARTUP_SCRIPT" ]; then
  echo "ERROR: Missing startup script at $STARTUP_SCRIPT" >&2
  exit 1
fi

print_plan
echo ""
echo "Applying Wave 4 Cloud Sandbox deployment..."

# 1. VPC
if ! gcloud compute networks describe "${VPC_NAME}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1; then
  gcloud compute networks create "${VPC_NAME}" \
    --project="${PROJECT_ID}" \
    --subnet-mode=custom \
    --bgp-routing-mode=regional \
    --description="Isolated custom VPC for Orbit Kit Wave 4 Cloud Sandboxes" \
    --quiet
fi

# 2. Subnet
if ! gcloud compute networks subnets describe "${SUBNET_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1; then
  gcloud compute networks subnets create "${SUBNET_NAME}" \
    --project="${PROJECT_ID}" \
    --network="${VPC_NAME}" \
    --region="${REGION}" \
    --range="${SUBNET_RANGE}" \
    --enable-private-ip-google-access \
    --enable-flow-logs \
    --description="Private-IP-only subnet for Orbit Wave 4 Cloud Sandboxes" \
    --quiet
fi

# 3. Cloud Router + Cloud NAT
if ! gcloud compute routers describe "${ROUTER_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1; then
  gcloud compute routers create "${ROUTER_NAME}" \
    --project="${PROJECT_ID}" \
    --network="${VPC_NAME}" \
    --region="${REGION}" \
    --quiet
fi
if ! gcloud compute routers nats describe "${NAT_NAME}" --router="${ROUTER_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1; then
  gcloud compute routers nats create "${NAT_NAME}" \
    --project="${PROJECT_ID}" \
    --router="${ROUTER_NAME}" \
    --region="${REGION}" \
    --auto-allocate-nat-external-ips \
    --nat-custom-subnet-ip-ranges="${SUBNET_NAME}" \
    --enable-logging \
    --quiet
fi

# 4. Dedicated least-privilege SA
if ! gcloud iam service-accounts describe "${SA_EMAIL}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1; then
  gcloud iam service-accounts create "${SA_NAME}" \
    --project="${PROJECT_ID}" \
    --display-name="Orbit Wave 4 Cloud Sandbox SA" \
    --description="Least-privilege telemetry SA for Wave 4 Cloud Sandboxes" \
    --quiet
  # Brief propagation pause for newly created SA before IAM/firewall bindings
  sleep 8
fi

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/logging.logWriter" \
  --condition=None \
  --quiet >/dev/null

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/monitoring.metricWriter" \
  --condition=None \
  --quiet >/dev/null

# 5. IAP-only SSH firewall rule
if ! gcloud compute firewall-rules describe "${FIREWALL_NAME}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1; then
  gcloud compute firewall-rules create "${FIREWALL_NAME}" \
    --project="${PROJECT_ID}" \
    --network="${VPC_NAME}" \
    --direction=INGRESS \
    --action=ALLOW \
    --rules=tcp:22 \
    --source-ranges=35.235.240.0/20 \
    --target-service-accounts="${SA_EMAIL}" \
    --enable-logging \
    --description="Allow SSH strictly via Google Identity-Aware Proxy TCP forwarding" \
    --quiet
fi

# 6. Hardened Private-IP Shielded VM
if ! gcloud compute instances describe "${VM_NAME}" --zone="${ZONE}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1; then
  EXTRA_FLAGS=()
  if [ "$CONFIDENTIAL_COMPUTE" -eq 1 ]; then
    EXTRA_FLAGS+=(--confidential-compute --maintenance-policy=TERMINATE)
  fi
  if [ -n "$KMS_KEY" ]; then
    EXTRA_FLAGS+=(--boot-disk-kms-key="$KMS_KEY")
  fi
  METADATA_FILES="startup-script=${STARTUP_SCRIPT}"
  if [ -n "$ADMIN_SETTINGS_FILE" ]; then
    METADATA_FILES="${METADATA_FILES},orbit-admin-settings=${ADMIN_SETTINGS_FILE}"
  fi
  gcloud compute instances create "${VM_NAME}" \
    --project="${PROJECT_ID}" \
    --zone="${ZONE}" \
    --machine-type="${MACHINE_TYPE}" \
    --image-family=debian-12 \
    --image-project=debian-cloud \
    --boot-disk-size="${DISK_SIZE}" \
    --boot-disk-type=pd-balanced \
    --subnet="${SUBNET_NAME}" \
    --no-address \
    --service-account="${SA_EMAIL}" \
    --scopes=logging-write,monitoring-write \
    --shielded-secure-boot \
    --shielded-vtpm \
    --shielded-integrity-monitoring \
    --metadata="enable-oslogin=TRUE,orbit-idle-minutes=${IDLE_MINUTES}" \
    --metadata-from-file="${METADATA_FILES}" \
    --labels="managed-by=orbit-kit,wave=wave4-cloud-sandbox,compliance=fedramp-high-il4-cjis-ready" \
    ${EXTRA_FLAGS[@]+"${EXTRA_FLAGS[@]}"} \
    --quiet
fi

# 7. Optional native GCE Instance Schedule (hard after-hours auto-stop backstop)
if [ -n "$STOP_SCHEDULE" ]; then
  if ! gcloud compute resource-policies describe "${SCHEDULE_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1; then
    gcloud compute resource-policies create instance-schedule "${SCHEDULE_NAME}" \
      --project="${PROJECT_ID}" \
      --region="${REGION}" \
      --vm-stop-schedule="${STOP_SCHEDULE}" \
      --timezone="${SCHEDULE_TIMEZONE}" \
      --description="Orbit Wave 4 daily auto-stop cost guard" \
      --quiet
  fi
  ATTACHED_POLICIES="$(gcloud compute instances describe "${VM_NAME}" --zone="${ZONE}" --project="${PROJECT_ID}" --format="value(resourcePolicies)" --quiet 2>/dev/null || true)"
  if [[ "$ATTACHED_POLICIES" != *"${SCHEDULE_NAME}"* ]]; then
    gcloud compute instances add-resource-policies "${VM_NAME}" \
      --project="${PROJECT_ID}" \
      --zone="${ZONE}" \
      --resource-policies="${SCHEDULE_NAME}" \
      --quiet
  fi
  PROJ_NUM="$(gcloud projects describe "${PROJECT_ID}" --format="value(projectNumber)" --quiet 2>/dev/null || true)"
  if [ -n "$PROJ_NUM" ]; then
    gcloud compute instances add-iam-policy-binding "${VM_NAME}" \
      --project="${PROJECT_ID}" \
      --zone="${ZONE}" \
      --member="serviceAccount:service-${PROJ_NUM}@compute-system.iam.gserviceaccount.com" \
      --role="roles/compute.instanceAdmin.v1" \
      --quiet >/dev/null
    echo "Granted instance-scoped compute.instanceAdmin.v1 on ${VM_NAME} to service-${PROJ_NUM}@compute-system.iam.gserviceaccount.com."
  fi
  echo "Attached Compute Engine Instance Schedule '${SCHEDULE_NAME}' (${STOP_SCHEDULE} ${SCHEDULE_TIMEZONE}) to ${VM_NAME}."
fi

echo ""
echo "Deployment complete. Run the Mac/Linux Antigravity connector next:"
echo "  bash wave4-cloud-sandbox/scripts/setup-mac-agy-ssh.sh --project ${PROJECT_ID} --zone ${ZONE} --name ${VM_NAME}"
