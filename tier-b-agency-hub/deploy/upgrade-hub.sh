#!/usr/bin/env bash

# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# In-Place Zero-Data-Loss Upgrade Script for Tier B Agency Hub (`upgrade-hub.sh`)
#
# Preserves existing Cloud Run environment variables (including STORAGE_BACKEND,
# GCS_SKILL_BUCKET, IAP_EXPECTED_AUDIENCE, ADMIN_EMAILS, and ALLOWED_PROJECTS)
# while upgrading the container image from the local `tier-b-agency-hub/` source.
#
# Dry-run by default: prints exact sanitized commands + rollback unless `--execute` is supplied.
set -euo pipefail

PROJECT_ID=""
REGION="us-east4"
SERVICE_NAME="orbit-agency-hub"
RUNTIME_SA=""
MIRROR_BUCKET=""
ENABLE_NATIVE_IAP=1
EXECUTE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROJECT_ID="${2:-}"; shift 2 ;;
    --region) REGION="${2:-}"; shift 2 ;;
    --service) SERVICE_NAME="${2:-}"; shift 2 ;;
    --runtime-sa) RUNTIME_SA="${2:-}"; shift 2 ;;
    --mirror-bucket) MIRROR_BUCKET="${2:-}"; shift 2 ;;
    --no-native-iap-flag) ENABLE_NATIVE_IAP=0; shift ;;
    --execute) EXECUTE=1; shift ;;
    -h|--help)
      cat <<'USAGE'
Usage: upgrade-hub.sh --project <PROJECT_ID> --region <REGION> \
  [--service orbit-agency-hub] \
  [--runtime-sa <orbitapp-runtime@PROJECT_ID.iam.gserviceaccount.com>] \
  [--mirror-bucket <read-only-mirror-bucket-name>] \
  [--no-native-iap-flag] [--execute]

Upgrades the Tier B Agency Hub container in place without clearing existing
environment variables or GCS persistence settings.

Dry-run by default. Pass --execute only after IT Admin review.
USAGE
      exit 0
      ;;
    *) echo "ERROR: Unknown argument: $1" >&2; exit 2 ;;
  esac
done

PROJECT_RE='^[a-z][a-z0-9-]{4,28}[a-z0-9]$'
REGION_RE='^[a-z]+-[a-z]+[0-9]+$'
SERVICE_RE='^[a-z][a-z0-9-]{1,48}[a-z0-9]$'
BUCKET_RE='^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$'

[[ "$PROJECT_ID" =~ $PROJECT_RE ]] || { echo "ERROR: Valid --project is required" >&2; exit 2; }
[[ "$REGION" =~ $REGION_RE ]] || { echo "ERROR: Valid --region is required" >&2; exit 2; }
[[ "$SERVICE_NAME" =~ $SERVICE_RE ]] || { echo "ERROR: Valid --service is required" >&2; exit 2; }
if [[ -n "$RUNTIME_SA" && "$RUNTIME_SA" == *"-compute@developer.gserviceaccount.com" ]]; then
  echo "ERROR: Default Compute Engine service account is prohibited. Supply a dedicated least-privilege runtime SA." >&2
  exit 2
fi
if [[ -n "$MIRROR_BUCKET" && ! "$MIRROR_BUCKET" =~ $BUCKET_RE ]]; then
  echo "ERROR: Invalid --mirror-bucket name: $MIRROR_BUCKET" >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

CURRENT_REV="<PREVIOUS_REVISION>"
CURRENT_SA=""
if command -v gcloud >/dev/null 2>&1; then
  CURRENT_REV="$(gcloud run services describe "$SERVICE_NAME" --project "$PROJECT_ID" --region "$REGION" --format='value(status.latestReadyRevisionName)' 2>/dev/null || echo '<PREVIOUS_REVISION>')"
  CURRENT_SA="$(gcloud run services describe "$SERVICE_NAME" --project "$PROJECT_ID" --region "$REGION" --format='value(spec.template.spec.serviceAccountName)' 2>/dev/null || echo '')"
fi

EFFECTIVE_SA="${RUNTIME_SA:-$CURRENT_SA}"
if [[ -n "$EFFECTIVE_SA" && "$EFFECTIVE_SA" == *"-compute@developer.gserviceaccount.com" ]]; then
  echo "ERROR: Live service uses the Default Compute SA ($EFFECTIVE_SA). Pass a dedicated --runtime-sa before upgrading." >&2
  exit 2
fi

DEPLOY_CMD=(
  gcloud run deploy "$SERVICE_NAME"
  --project "$PROJECT_ID"
  --region "$REGION"
  --source "$APP_DIR"
  --no-allow-unauthenticated
  --quiet
)

if [[ -n "$EFFECTIVE_SA" ]]; then
  DEPLOY_CMD+=(--service-account "$EFFECTIVE_SA")
fi
if [[ "$ENABLE_NATIVE_IAP" -eq 1 ]]; then
  DEPLOY_CMD+=(--iap)
fi
if [[ -n "$MIRROR_BUCKET" ]]; then
  DEPLOY_CMD+=(--update-env-vars "GCS_MIRROR_BUCKET=${MIRROR_BUCKET}")
fi

echo "=== Planned In-Place Tier B Hub Upgrade (Dry-Run=$((1 - EXECUTE))) ==="
echo "  Active Ready Revision: ${CURRENT_REV}"
echo "  Preserves existing env vars (STORAGE_BACKEND, GCS_SKILL_BUCKET, IAP_EXPECTED_AUDIENCE, ADMIN_EMAILS, ALLOWED_PROJECTS)."
printf '  %q' "${DEPLOY_CMD[@]}"
echo ""
echo ""
echo "=== Rollback Command (Instant Traffic Shift) ==="
echo "  gcloud run services update-traffic ${SERVICE_NAME} --project ${PROJECT_ID} --region ${REGION} --to-revisions ${CURRENT_REV}=100 --quiet"

if [[ "$EXECUTE" -ne 1 ]]; then
  echo ""
  echo "Dry-run complete. No Google Cloud resources were modified. Re-run with --execute to deploy."
  exit 0
fi

"${DEPLOY_CMD[@]}"
