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

# Zero-/tmp SHA-256-verified 1-command installer for Orbit Kit for Antigravity (`orbit-*`).
# Completely isolated from any other plugin suite; preserves personal skills, toggles, and memory.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_REPO="peterfishergcp/agy_orbit-kit"

LOCAL_DIR=""
REPO=""
BASE_URL=""
REF="orbit-v1.6.1"
PROFILE=""
PACKS=""
PACKS_SET=0
WITH_ADMIN=0
REINSTALL=0
CONFIG_SRC=""
CONFIG_DIR="${HOME}/.gemini/config"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --local-dir) LOCAL_DIR="${2:-}"; shift 2 ;;
    --repo) REPO="${2:-}"; shift 2 ;;
    --base-url) BASE_URL="${2:-}"; shift 2 ;;
    --ref) REF="${2:-}"; shift 2 ;;
    --profile) PROFILE="${2:-}"; shift 2 ;;
    --packs) PACKS="${2:-}"; PACKS_SET=1; shift 2 ;;
    --with-admin) WITH_ADMIN=1; shift ;;
    --reinstall) REINSTALL=1; shift ;;
    --config) CONFIG_SRC="${2:-}"; shift 2 ;;
    --config-dir) CONFIG_DIR="${2:-}"; shift 2 ;;
    -h|--help)
      cat <<'USAGE'
Usage:
  Zero-flag default (Core + Gov Pack):
    install-orbit-kit.sh

  Presets & options:
    install-orbit-kit.sh [--profile core|gov|higher-ed|science|all-packs|full]
                         [--packs gov,higher-ed,science] [--with-admin] [--reinstall]
                         [--config <agency-config.json>]
                         [--local-dir <path-to-repo> | --repo <owner/repo> | --base-url <https-url>]
                         [--ref orbit-v1.6.1] [--config-dir <dir>]
USAGE
      exit 0
      ;;
    *) echo "ERROR: Unknown argument: $1" >&2; exit 2 ;;
  esac
done

TAG_RE='^orbit-v[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.]+)?$'
REPO_RE='^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
HTTPS_RE='^https://[A-Za-z0-9._:/-]+$'
[[ "$REF" =~ $TAG_RE ]] || { echo "ERROR: --ref must match pinned release tag orbit-vX.Y.Z" >&2; exit 2; }

# Zero-flag smart source detection: prefer local checkout dist/ when present, else default pinned GitHub repo.
if [[ -z "$LOCAL_DIR" && -z "$REPO" && -z "$BASE_URL" ]]; then
  if [[ -f "${SCRIPT_DIR}/../dist/orbit-layer1-core.zip" && -f "${SCRIPT_DIR}/../dist/orbit-layer1-core.zip.sha256" ]]; then
    LOCAL_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
  else
    REPO="$DEFAULT_REPO"
  fi
fi

if [[ -n "$REPO" && ! "$REPO" =~ $REPO_RE ]]; then
  echo "ERROR: Invalid --repo format (expected owner/repo)" >&2
  exit 2
fi
if [[ -n "$BASE_URL" && ! "$BASE_URL" =~ $HTTPS_RE ]]; then
  echo "ERROR: --base-url must be a valid https:// URL" >&2
  exit 2
fi

# Resolve profile / default pack selection (default: Core + Gov Pack; Admin stays opt-in).
if [[ -n "$PROFILE" ]]; then
  case "$PROFILE" in
    core) PACKS=""; WITH_ADMIN=0 ;;
    gov) PACKS="gov" ;;
    higher-ed) PACKS="higher-ed" ;;
    science|deepmind-science) PACKS="science" ;;
    all-packs) PACKS="gov,higher-ed,science" ;;
    full) PACKS="gov,higher-ed,science"; WITH_ADMIN=1 ;;
    *) echo "ERROR: Unknown --profile '$PROFILE' (supported: core, gov, higher-ed, science, all-packs, full)" >&2; exit 2 ;;
  esac
elif [[ "$PACKS_SET" -eq 0 ]]; then
  PACKS="gov"
fi

PLUGINS_DIR="${CONFIG_DIR}/plugins"
STAGE_DIR="${CONFIG_DIR}/.orbit-kit-stage-$$"
mkdir -p "$PLUGINS_DIR" "$STAGE_DIR"
chmod 700 "$STAGE_DIR"
trap 'rm -rf "$STAGE_DIR"' EXIT

BUNDLES=("orbit-layer1-core.zip")
if [[ -n "$PACKS" ]]; then
  IFS=',' read -r -a PACK_ARR <<< "$PACKS"
  for p in "${PACK_ARR[@]}"; do
    case "$p" in
      gov) BUNDLES+=("orbit-pack-gov.zip") ;;
      higher-ed) BUNDLES+=("orbit-pack-higher-ed.zip") ;;
      science|deepmind-science) BUNDLES+=("orbit-pack-deepmind-science.zip") ;;
      "") ;;
      *) echo "ERROR: Unknown vertical pack '$p' (supported: gov, higher-ed, science)" >&2; exit 2 ;;
    esac
  done
fi
if [[ "$WITH_ADMIN" -eq 1 ]]; then
  BUNDLES+=("orbit-admin.zip")
fi

GH_AUTH_TOKEN="${GITHUB_TOKEN:-}"
if [[ -z "$GH_AUTH_TOKEN" && -n "$REPO" ]] && command -v gh >/dev/null 2>&1; then
  GH_AUTH_TOKEN="$(gh auth token 2>/dev/null || true)"
fi

fetch_artifact() {
  local name="$1"
  local dest="${STAGE_DIR}/${name}"
  if [[ -n "$LOCAL_DIR" ]]; then
    local src="${LOCAL_DIR}/dist/${name}"
    [[ -f "$src" && ! -L "$src" ]] || { echo "ERROR: Missing local artifact: $src" >&2; exit 1; }
    cp "$src" "$dest"
    return 0
  fi
  if [[ -n "$BASE_URL" ]]; then
    local url="${BASE_URL%/}/${name}"
    curl --fail --silent --show-error --location --max-redirs 3 --proto '=https' --tlsv1.2 --output "$dest" "$url"
    return 0
  fi

  local rel_url="https://github.com/${REPO}/releases/download/${REF}/${name}"
  local raw_url="https://raw.githubusercontent.com/${REPO}/${REF}/dist/${name}"
  if curl --fail --silent --location --max-redirs 3 --proto '=https' --tlsv1.2 --output "$dest" "$rel_url" 2>/dev/null; then
    return 0
  fi
  if curl --fail --silent --location --max-redirs 3 --proto '=https' --tlsv1.2 --output "$dest" "$raw_url" 2>/dev/null; then
    return 0
  fi
  if [[ -n "$GH_AUTH_TOKEN" ]]; then
    if command -v gh >/dev/null 2>&1 && gh release download "$REF" --repo "$REPO" --pattern "$name" --dir "$STAGE_DIR" --clobber >/dev/null 2>&1; then
      return 0
    fi
    if curl --fail --silent --show-error --location --max-redirs 3 --proto '=https' --tlsv1.2 \
      -H "Authorization: Bearer ${GH_AUTH_TOKEN}" --output "$dest" "$raw_url"; then
      return 0
    fi
  fi
  echo "ERROR: Could not download ${name} from ${REPO}@${REF} (if the repo is private, sign in with 'gh auth login' or set GITHUB_TOKEN)." >&2
  exit 1
}

verify_and_extract() {
  local zip_name="$1"
  local zip_path="${STAGE_DIR}/${zip_name}"
  local sha_path="${STAGE_DIR}/${zip_name}.sha256"
  python3 - "$zip_path" "$sha_path" "$PLUGINS_DIR" <<'PYEOF'
import hashlib, os, re, shutil, sys, zipfile
zip_path, sha_path, plugins_dir = sys.argv[1], sys.argv[2], os.path.realpath(sys.argv[3])
ALLOWED_TOP = {
    "orbit-hub", "orbit-onboarding", "orbit-design", "orbit-cloud",
    "orbit-security", "orbit-automations", "orbit-pack-gov",
    "orbit-pack-higher-ed", "orbit-pack-deepmind-science", "orbit-admin",
}
with open(sha_path, "r", encoding="utf-8") as fh:
    expected = fh.read().strip().split()[0].lower()
if not re.fullmatch(r"[a-f0-9]{64}", expected):
    raise SystemExit(f"Invalid SHA-256 sidecar format: {sha_path}")
h = hashlib.sha256()
with open(zip_path, "rb") as fh:
    for chunk in iter(lambda: fh.read(65536), b""):
        h.update(chunk)
actual = h.hexdigest()
if actual != expected:
    raise SystemExit(f"SHA-256 mismatch for {os.path.basename(zip_path)}: expected {expected}, got {actual}")

touched = set()
with zipfile.ZipFile(zip_path, "r") as zf:
    infos = zf.infolist()
    if len(infos) > 4000:
        raise SystemExit("Archive entry count cap exceeded")
    total_size = 0
    for zi in infos:
        name = zi.filename
        if name.startswith("/") or "\\" in name or ".." in name.split("/"):
            raise SystemExit(f"Zip-Slip entry blocked: {name}")
        top = name.split("/")[0]
        if top not in ALLOWED_TOP:
            raise SystemExit(f"Disallowed top-level plugin in zip: {top}")
        if (zi.external_attr >> 16) & 0o170000 == 0o120000:
            raise SystemExit(f"Symlink entry blocked in zip: {name}")
        total_size += zi.file_size
        if total_size > 80 * 1024 * 1024:
            raise SystemExit("Archive uncompressed size cap exceeded")
        touched.add(top)
    for top in sorted(touched):
        dest_plugin = os.path.realpath(os.path.join(plugins_dir, top))
        if not dest_plugin.startswith(plugins_dir + os.sep):
            raise SystemExit(f"Unsafe target plugin path: {dest_plugin}")
        if os.path.islink(os.path.join(plugins_dir, top)):
            raise SystemExit(f"Refusing symlink plugin directory: {top}")
    for zi in infos:
        if zi.is_dir():
            continue
        target = os.path.realpath(os.path.join(plugins_dir, zi.filename))
        if not target.startswith(plugins_dir + os.sep):
            raise SystemExit(f"Zip-Slip resolved target blocked: {zi.filename}")
        os.makedirs(os.path.dirname(target), exist_ok=True)
        # Preserve user's disabled skill toggle if SKILL.md.disabled already exists
        if os.path.basename(target) == "SKILL.md" and os.path.exists(target + ".disabled"):
            target = target + ".disabled"
        with zf.open(zi, "r") as src, open(target, "wb") as dst:
            shutil.copyfileobj(src, dst)
print(f"Verified & extracted {os.path.basename(zip_path)} (sha256={actual[:16]}...) -> {', '.join(sorted(touched))}")
PYEOF
}

restart_orbit_sidecars() {
  # Gracefully stop only Orbit Kit sidecars so Antigravity respawns them fresh (including Orbit Admin).
  if command -v pkill >/dev/null 2>&1; then
    pkill -TERM -f "${PLUGINS_DIR}/orbit-(hub|onboarding|design|admin)/sidecars/orbit-(hub|skills|preview|admin)/main\\.mjs" 2>/dev/null || true
  fi
}

DISABLED_MANIFEST="${STAGE_DIR}/preserved-disabled.txt"
: > "$DISABLED_MANIFEST"

if [[ "$REINSTALL" -eq 1 ]]; then
  restart_orbit_sidecars
  python3 - "$PLUGINS_DIR" "$DISABLED_MANIFEST" <<'PYEOF'
import os, shutil, sys
plugins_dir, manifest_path = os.path.realpath(sys.argv[1]), sys.argv[2]
ALLOWED = [
    "orbit-hub", "orbit-onboarding", "orbit-design", "orbit-cloud",
    "orbit-security", "orbit-automations", "orbit-pack-gov",
    "orbit-pack-higher-ed", "orbit-pack-deepmind-science", "orbit-admin",
]
disabled = []
for name in ALLOWED:
    pdir = os.path.join(plugins_dir, name)
    if os.path.islink(pdir) or not os.path.isdir(pdir):
        continue
    if not os.path.isfile(os.path.join(pdir, "plugin.json")):
        continue
    for root, _, files in os.walk(pdir):
        if "SKILL.md.disabled" in files:
            rel = os.path.relpath(os.path.join(root, "SKILL.md"), plugins_dir)
            disabled.append(rel)
    shutil.rmtree(pdir)
with open(manifest_path, "w", encoding="utf-8") as fh:
    fh.write("\n".join(disabled))
print(f"Clean reinstall prepared (preserved {len(disabled)} disabled skill toggle(s)).")
PYEOF
fi

for bundle in "${BUNDLES[@]}"; do
  fetch_artifact "$bundle"
  fetch_artifact "${bundle}.sha256"
  verify_and_extract "$bundle"
done

if [[ "$REINSTALL" -eq 1 && -s "$DISABLED_MANIFEST" ]]; then
  python3 - "$PLUGINS_DIR" "$DISABLED_MANIFEST" <<'PYEOF'
import os, sys
plugins_dir, manifest_path = os.path.realpath(sys.argv[1]), sys.argv[2]
with open(manifest_path, "r", encoding="utf-8") as fh:
    for line in fh:
        rel = line.strip()
        if not rel or ".." in rel.split(os.sep):
            continue
        target = os.path.realpath(os.path.join(plugins_dir, rel))
        if target.startswith(plugins_dir + os.sep) and os.path.isfile(target):
            os.replace(target, target + ".disabled")
PYEOF
fi

restart_orbit_sidecars

if [[ -n "$CONFIG_SRC" ]]; then
  [[ -f "$CONFIG_SRC" && ! -L "$CONFIG_SRC" ]] || { echo "ERROR: Invalid --config file: $CONFIG_SRC" >&2; exit 1; }
  python3 - "$CONFIG_SRC" "${CONFIG_DIR}/agency-config.json" <<'PYEOF'
import json, os, sys
src, dst = sys.argv[1], sys.argv[2]
with open(src, "r", encoding="utf-8-sig") as fh:
    data = json.load(fh)
if not isinstance(data, dict) or data.get("schemaVersion") != "1.0":
    raise SystemExit("Invalid agency-config.json: schemaVersion 1.0 object required")
if os.path.islink(dst):
    raise SystemExit("Refusing to overwrite symlinked agency-config.json")
tmp = f"{dst}.tmp-{os.getpid()}"
with open(tmp, "w", encoding="utf-8") as fh:
    json.dump(data, fh, indent=2)
    fh.write("\n")
os.chmod(tmp, 0o600)
os.replace(tmp, dst)
print(f"Installed validated Layer 3 config -> {dst}")
PYEOF
fi

echo "Done. Reload Window or restart Antigravity Desktop to activate orbit-* panels."
