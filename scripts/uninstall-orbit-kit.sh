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

# Removes ONLY allowlisted `orbit-*` plugins under `~/.gemini/config/plugins/`.
# Preserves all other installed plugin suites, personal skills, and workspace memory.
set -euo pipefail

CONFIG_DIR="${HOME}/.gemini/config"
ADMIN_ONLY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --config-dir) CONFIG_DIR="${2:-}"; shift 2 ;;
    --admin-only) ADMIN_ONLY=1; shift ;;
    -h|--help) echo "Usage: uninstall-orbit-kit.sh [--admin-only] [--config-dir <dir>]"; exit 0 ;;
    *) echo "ERROR: Unknown argument: $1" >&2; exit 2 ;;
  esac
done

PLUGINS_DIR="${CONFIG_DIR}/plugins"
if [[ "$ADMIN_ONLY" -eq 1 ]]; then
  ALLOWED=(orbit-admin)
  if command -v pkill >/dev/null 2>&1; then
    pkill -TERM -f "${PLUGINS_DIR}/orbit-admin/sidecars/orbit-admin/main\\.mjs" 2>/dev/null || true
  fi
else
  ALLOWED=(
    orbit-hub
    orbit-onboarding
    orbit-design
    orbit-cloud
    orbit-security
    orbit-automations
    orbit-pack-gov
    orbit-pack-higher-ed
    orbit-pack-deepmind-science
    orbit-admin
    orbit-agency-skills
  )
  if command -v pkill >/dev/null 2>&1; then
    pkill -TERM -f "${PLUGINS_DIR}/orbit-(hub|onboarding|design|admin)/sidecars/orbit-(hub|skills|preview|admin)/main\\.mjs" 2>/dev/null || true
  fi
fi

removed=0
for name in "${ALLOWED[@]}"; do
  target="${PLUGINS_DIR}/${name}"
  if [[ -L "$target" ]]; then
    echo "Skipping symlink: $target"
    continue
  fi
  if [[ -d "$target" && -f "${target}/plugin.json" ]]; then
    rm -rf "$target"
    echo "Removed $target"
    removed=$((removed + 1))
  fi
done
echo "Removed ${removed} orbit-* plugin(s). Personal skills, memory (~/.gemini/antigravity/plugin_data/orbit-kit/), and unrelated suites were preserved."
