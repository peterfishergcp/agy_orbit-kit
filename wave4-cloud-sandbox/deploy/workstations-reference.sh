#!/usr/bin/env bash
# Copyright 2026 Google LLC
# SPDX-License-Identifier: Apache-2.0
#
# Wave 4 Cloud Sandbox - Tier 2 Managed Multi-User Fleet Reference (Cloud Workstations, GA)
# Safe-by-default: dry-run only unless --apply is explicitly passed.
#
# NOTE ON STANDING COST:
#   Cloud Workstations bills ~$0.20/hr (~$145/mo) for the Workstation Cluster control
#   plane while the cluster exists, even when --pool-size=0 and all workstations are
#   stopped. For single-user demos or $0/hr idle pilots, use Tier 1 (deploy-sandbox.sh).
#
# NOTE ON ANTIGRAVITY MDM POLICY (OPTIONAL):
#   To enforce /etc/antigravity/admin_settings.json (root:root 0644) across a Tier 2
#   Cloud Workstations fleet, bake your validated admin_settings.json (see
#   mdm-templates/antigravity-mdm/admin_settings.enterprise.example.json) into your
#   custom Workstation container image or startup hook. For single-VM Tier 1 pilots,
#   use `deploy-sandbox.sh --admin-settings <path>`.
#
# Validated flags against `gcloud help workstations clusters create` and
# `gcloud help workstations configs create`.

set -euo pipefail

PROJECT_ID="${ORBIT_SANDBOX_PROJECT:-}"
REGION="us-east4"
CLUSTER_NAME="orbit-workstations-cluster"
CONFIG_NAME="orbit-hardened-sandbox"
NETWORK_NAME="orbit-sandbox-vpc"
SUBNET_NAME="orbit-sandbox-subnet"
SA_NAME="orbit-sandbox-sa"
MACHINE_TYPE="e2-standard-4"
CONFIDENTIAL_COMPUTE=0
KMS_KEY=""
KMS_SA=""
MODE="dry-run"

usage() {
  cat <<'EOF'
Usage:
  bash wave4-cloud-sandbox/deploy/workstations-reference.sh --project <PROJECT_ID> [options]

Modes (default: --dry-run):
  --dry-run                    Print exact Tier 2 Cloud Workstations commands + rollback plan
  --apply                      Create Cloud Workstations cluster and hardened config
  --teardown                   Delete Cloud Workstations config and cluster

Options:
  --project <PROJECT_ID>       Target GCP project ID (required)
  --region <REGION>            GCP region (default: us-east4)
  --machine-type <TYPE>        Machine type (default: e2-standard-4; use n2d-standard-4 for Confidential VM)
  --with-confidential-compute  Enable Confidential Compute (requires n2d/c2d/c3 machine type)
  --kms-key <KEY_URI>          Optional CMEK key URI (requires --kms-key-sa)
  --kms-key-sa <SA_EMAIL>      Service account used with --kms-key
  -h, --help                   Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT_ID="$2"; shift 2 ;;
    --region) REGION="$2"; shift 2 ;;
    --machine-type) MACHINE_TYPE="$2"; shift 2 ;;
    --with-confidential-compute) CONFIDENTIAL_COMPUTE=1; shift ;;
    --kms-key) KMS_KEY="$2"; shift 2 ;;
    --kms-key-sa) KMS_SA="$2"; shift 2 ;;
    --dry-run) MODE="dry-run"; shift ;;
    --apply) MODE="apply"; shift ;;
    --teardown) MODE="teardown"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 1 ;;
  esac
done

if [ -z "$PROJECT_ID" ]; then
  echo "ERROR: --project <PROJECT_ID> is required." >&2
  usage
  exit 1
fi

if [ "$CONFIDENTIAL_COMPUTE" -eq 1 ] && [[ "$MACHINE_TYPE" == e2-* ]]; then
  echo "ERROR: --with-confidential-compute is incompatible with ${MACHINE_TYPE}. Use --machine-type n2d-standard-4." >&2
  exit 1
fi

if [ -n "$KMS_KEY" ] && [ -z "$KMS_SA" ]; then
  echo "ERROR: --kms-key requires --kms-key-sa." >&2
  exit 1
fi

SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
NETWORK_URI="projects/${PROJECT_ID}/global/networks/${NETWORK_NAME}"
SUBNET_URI="projects/${PROJECT_ID}/regions/${REGION}/subnetworks/${SUBNET_NAME}"

EXTRA_FLAGS=()
if [ "$CONFIDENTIAL_COMPUTE" -eq 1 ]; then
  EXTRA_FLAGS+=(--enable-confidential-compute)
fi
if [ -n "$KMS_KEY" ]; then
  EXTRA_FLAGS+=(--kms-key="$KMS_KEY" --kms-key-service-account="$KMS_SA")
fi

if [ "$MODE" = "dry-run" ]; then
  cat <<EOF
========================================================================
Orbit Wave 4 Tier 2 - Cloud Workstations Fleet Reference (DRY-RUN)
========================================================================
Standing cluster control-plane cost: ~\$0.20/hr while cluster exists.
Ensure ${NETWORK_NAME}/${SUBNET_NAME} and ${SA_EMAIL} exist first
(e.g., via deploy-sandbox.sh or your agency's existing private VPC).

[1/3] Create Cloud Workstations Cluster (isolated private VPC):
  gcloud workstations clusters create ${CLUSTER_NAME} \\
    --project=${PROJECT_ID} \\
    --region=${REGION} \\
    --network=${NETWORK_URI} \\
    --subnetwork=${SUBNET_URI} \\
    --labels=managed-by=orbit-kit,wave=wave4-cloud-sandbox \\
    --quiet

[2/3] Create Hardened Workstation Config (Private IP, Shielded VM, auditd, pool-size=0):
  gcloud workstations configs create ${CONFIG_NAME} \\
    --project=${PROJECT_ID} \\
    --region=${REGION} \\
    --cluster=${CLUSTER_NAME} \\
    --machine-type=${MACHINE_TYPE} \\
    --pool-size=0 \\
    --idle-timeout=3600 \\
    --running-timeout=43200 \\
    --disable-public-ip-addresses \\
    --shielded-secure-boot \\
    --shielded-vtpm \\
    --shielded-integrity-monitoring \\
    --enable-audit-agent \\
    --service-account=${SA_EMAIL} \\
    ${EXTRA_FLAGS[*]:-} \\
    --quiet

[3/3] Rollback / Teardown:
  bash wave4-cloud-sandbox/deploy/workstations-reference.sh --project ${PROJECT_ID} --region ${REGION} --teardown
========================================================================
EOF
  exit 0
fi

if [ "$MODE" = "teardown" ]; then
  gcloud workstations configs delete "${CONFIG_NAME}" \
    --project="${PROJECT_ID}" --region="${REGION}" --cluster="${CLUSTER_NAME}" --force --quiet || true
  gcloud workstations clusters delete "${CLUSTER_NAME}" \
    --project="${PROJECT_ID}" --region="${REGION}" --force --quiet || true
  echo "Cloud Workstations teardown complete."
  exit 0
fi

gcloud workstations clusters create "${CLUSTER_NAME}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --network="${NETWORK_URI}" \
  --subnetwork="${SUBNET_URI}" \
  --labels=managed-by=orbit-kit,wave=wave4-cloud-sandbox \
  --quiet

gcloud workstations configs create "${CONFIG_NAME}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --cluster="${CLUSTER_NAME}" \
  --machine-type="${MACHINE_TYPE}" \
  --pool-size=0 \
  --idle-timeout=3600 \
  --running-timeout=43200 \
  --disable-public-ip-addresses \
  --shielded-secure-boot \
  --shielded-vtpm \
  --shielded-integrity-monitoring \
  --enable-audit-agent \
  --service-account="${SA_EMAIL}" \
  ${EXTRA_FLAGS[@]+"${EXTRA_FLAGS[@]}"} \
  --quiet

echo "Tier 2 Cloud Workstations cluster and hardened config created."
