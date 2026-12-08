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

# Deploy Tier B Agency Skill, Bulletin & Telemetry Hub to Zone 2 Cloud Run + IAP.
# Dry-run by default: prints exact sanitized commands + rollback unless `--execute` is supplied.
set -euo pipefail

PROJECT_ID=""
REGION="us-east4"
SERVICE_NAME="orbit-agency-hub"
RUNTIME_SA=""
IAP_AUDIENCE=""
ADMIN_EMAILS=""
ALLOWED_PROJECTS=""
GCS_BUCKET=""
ORG_NAME="Public Sector Agency"
EXECUTE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROJECT_ID="${2:-}"; shift 2 ;;
    --region) REGION="${2:-}"; shift 2 ;;
    --service) SERVICE_NAME="${2:-}"; shift 2 ;;
    --runtime-sa) RUNTIME_SA="${2:-}"; shift 2 ;;
    --iap-audience) IAP_AUDIENCE="${2:-}"; shift 2 ;;
    --admin-emails) ADMIN_EMAILS="${2:-}"; shift 2 ;;
    --allowed-projects) ALLOWED_PROJECTS="${2:-}"; shift 2 ;;
    --gcs-bucket) GCS_BUCKET="${2:-}"; shift 2 ;;
    --org-name) ORG_NAME="${2:-}"; shift 2 ;;
    --execute) EXECUTE=1; shift ;;
    -h|--help)
      cat <<'USAGE'
Usage: deploy-cloudrun.sh --project <PROJECT_ID> --region <REGION> \
  --runtime-sa <orbitapp-runtime@PROJECT_ID.iam.gserviceaccount.com> \
  --iap-audience </projects/NUMBER/global/backendServices/ID> \
  [--service orbit-agency-hub] [--admin-emails a@agency.gov] \
  [--allowed-projects proj-a,proj-b] [--gcs-bucket bucket-name] \
  [--org-name "Agency Name"] [--execute]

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
AUD_RE='^/projects/[0-9]+/global/backendServices/[0-9]+$'

[[ "$PROJECT_ID" =~ $PROJECT_RE ]] || { echo "ERROR: Valid --project is required" >&2; exit 2; }
[[ "$REGION" =~ $REGION_RE ]] || { echo "ERROR: Valid --region is required" >&2; exit 2; }
[[ "$SERVICE_NAME" =~ $SERVICE_RE ]] || { echo "ERROR: Valid --service is required" >&2; exit 2; }
[[ -n "$RUNTIME_SA" ]] || { echo "ERROR: Pre-provisioned least-privilege --runtime-sa is required" >&2; exit 2; }
if [[ "$RUNTIME_SA" == *"-compute@developer.gserviceaccount.com" ]]; then
  echo "ERROR: Default Compute Engine service account is prohibited. Supply a dedicated least-privilege runtime SA." >&2
  exit 2
fi
[[ "$IAP_AUDIENCE" =~ $AUD_RE ]] || { echo "ERROR: Valid --iap-audience (/projects/<num>/global/backendServices/<id>) is required" >&2; exit 2; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
STORAGE_BACKEND="file"
if [[ -n "$GCS_BUCKET" ]]; then
  STORAGE_BACKEND="gcp"
fi

ENV_VARS="ORG_DISPLAY_NAME=${ORG_NAME},IAP_EXPECTED_AUDIENCE=${IAP_AUDIENCE},ADMIN_EMAILS=${ADMIN_EMAILS},ALLOWED_PROJECTS=${ALLOWED_PROJECTS:-$PROJECT_ID},STORAGE_BACKEND=${STORAGE_BACKEND},GCS_SKILL_BUCKET=${GCS_BUCKET},LOCAL_DEV_AUTH=0,TELEMETRY_MODE=unconfigured"

DEPLOY_CMD=(
  gcloud run deploy "$SERVICE_NAME"
  --project "$PROJECT_ID"
  --region "$REGION"
  --source "$APP_DIR"
  --service-account "$RUNTIME_SA"
  --no-allow-unauthenticated
  --ingress internal-and-cloud-load-balancing
  --set-env-vars "$ENV_VARS"
  --cpu 1
  --memory 512Mi
  --min-instances 0
  --max-instances 3
  --concurrency 40
)

echo "=== Planned Zone 2 Cloud Run Deployment (Dry-Run=$((1 - EXECUTE))) ==="
printf '  %q' "${DEPLOY_CMD[@]}"
echo ""
echo ""
echo "=== Rollback Command ==="
echo "  gcloud run revisions list --project ${PROJECT_ID} --region ${REGION} --service ${SERVICE_NAME}"
echo "  gcloud run services update-traffic ${SERVICE_NAME} --project ${PROJECT_ID} --region ${REGION} --to-revisions <PREVIOUS_REVISION>=100"
echo "  # Or remove completely:"
echo "  gcloud run services delete ${SERVICE_NAME} --project ${PROJECT_ID} --region ${REGION}"

if [[ "$EXECUTE" -ne 1 ]]; then
  echo ""
  echo "Dry-run complete. No Google Cloud resources were modified. Re-run with --execute to deploy."
  exit 0
fi

"${DEPLOY_CMD[@]}"
