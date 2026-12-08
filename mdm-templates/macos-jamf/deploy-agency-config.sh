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

# Jamf Pro / macOS MDM Deployment Script — Layer 3 agency-config.json
# Installs a validated, read-only agency-config.json into:
#   /Library/Application Support/Google/Antigravity/agency-config.json
# Run as root via MDM policy; pass path to staged JSON as $1 and optional 64-hex SHA-256 as $2.
set -euo pipefail

SRC_PATH="${1:-${4:-}}"
EXPECTED_SHA256="${2:-${5:-}}"
TARGET_DIR="/Library/Application Support/Google/Antigravity"
TARGET_FILE="${TARGET_DIR}/agency-config.json"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Error: Must run as root (via Jamf/MDM)." >&2
  exit 10
fi
if [[ -z "${SRC_PATH}" || ! -f "${SRC_PATH}" || -L "${SRC_PATH}" ]]; then
  echo "Error: Provide a regular non-symlink source agency-config.json path." >&2
  exit 11
fi
if [[ -n "${EXPECTED_SHA256}" ]]; then
  if [[ ! "${EXPECTED_SHA256}" =~ ^[0-9a-fA-F]{64}$ ]]; then
    echo "Error: EXPECTED_SHA256 must be a 64-character hex string." >&2
    exit 12
  fi
  ACTUAL_SHA256="$(shasum -a 256 "${SRC_PATH}" | awk '{print tolower($1)}')"
  if [[ "${ACTUAL_SHA256}" != "$(printf '%s' "${EXPECTED_SHA256}" | tr '[:upper:]' '[:lower:]')" ]]; then
    echo "Error: SHA-256 mismatch (${ACTUAL_SHA256})." >&2
    exit 13
  fi
fi

/usr/bin/plutil -lint "${SRC_PATH}" >/dev/null
mkdir -p "${TARGET_DIR}"
if [[ -L "${TARGET_DIR}" || -L "${TARGET_FILE}" ]]; then
  echo "Error: Refusing symlink at ${TARGET_DIR}." >&2
  exit 14
fi

TMP_FILE="${TARGET_FILE}.tmp.$$"
cp "${SRC_PATH}" "${TMP_FILE}"
chown root:wheel "${TMP_FILE}"
chmod 0644 "${TMP_FILE}"
mv -f "${TMP_FILE}" "${TARGET_FILE}"
echo "Installed read-only managed Layer 3 config to ${TARGET_FILE}"
