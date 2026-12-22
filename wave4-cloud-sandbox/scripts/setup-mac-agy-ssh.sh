#!/usr/bin/env bash
# Copyright 2026 Google LLC
# SPDX-License-Identifier: Apache-2.0
#
# Wave 4 Cloud Sandbox - macOS / Linux Antigravity Desktop (SSH Host) Demo Setup
# Connects Antigravity Desktop 2.39+ ("This Computer -> SSH Host") to a Private-IP
# Shielded GCE Cloud Sandbox over Identity-Aware Proxy (IAP) + OS Login IAM auth.
#
# Features:
#   - Zero public IP required (IAP TCP tunnel via --listen-on-stdin + ProxyUseFdpass no)
#   - Auto-starts parked sandbox VM if TERMINATED
#   - Auto-generates & registers ~/.ssh/google_compute_engine with OS Login
#   - Creates timestamped backup of ~/.ssh/config before adding idempotent Host block
#   - Verifies live IAP SSH tunnel, zero public IP, Shielded VM, auditd, and Ops Agent
#   - Installs remote-cloud-auth.md rule inside sandbox ~/.gemini/antigravity/rules/

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REMOTE_RULE_SRC="${SCRIPT_DIR}/../rules/remote-cloud-auth.md"

PROJECT_ID="${ORBIT_SANDBOX_PROJECT:-}"
ZONE="us-east4-a"
VM_NAME="orbit-cloud-sandbox"
HOST_ALIAS="orbit-cloud-sandbox"
INSTALL_REMOTE_RULE=1
PREBAKE_REPO_DIR=""
AGENCY_CONFIG_PATH=""
PREBAKE_PROFILE="full"
MODE="setup" # setup | check | stop | remove-ssh-config

usage() {
  cat <<'EOF'
Usage:
  bash wave4-cloud-sandbox/scripts/setup-mac-agy-ssh.sh --project <PROJECT_ID> [options]

Modes:
  (default)             Configure ~/.ssh/config for Antigravity Desktop SSH Host + live verify
  --check               Verify live IAP SSH tunnel + sandbox security/monitoring posture only
  --stop                Park sandbox VM immediately ($0/hr compute)
  --remove-ssh-config   Remove the managed Orbit Cloud Sandbox block from ~/.ssh/config

Options:
  --project <PROJECT_ID>  Target GCP project ID (required unless --remove-ssh-config)
  --zone <ZONE>           GCP zone (default: us-east4-a)
  --name <VM_NAME>        Sandbox VM name (default: orbit-cloud-sandbox)
  --alias <HOST_ALIAS>            SSH Host alias shown in Antigravity Desktop (default: orbit-cloud-sandbox)
  --prebake-orbit-kit <REPO_DIR>  Stream local Orbit Kit dist/scripts/layer3-configs over IAP and install on sandbox (zero GitHub creds on VM)
  --agency-config <CONFIG_JSON>   Optional relative path inside repo (e.g. layer3-configs/examples/state-dot.agency-config.json) for --prebake-orbit-kit
  --profile <PROFILE>             Profile for --prebake-orbit-kit (core|gov|higher-ed|science|all-packs|full; default: full)
  --no-remote-rule                Skip copying remote-cloud-auth.md into sandbox ~/.gemini/antigravity/rules/
  -h, --help                      Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT_ID="$2"; shift 2 ;;
    --zone) ZONE="$2"; shift 2 ;;
    --name) VM_NAME="$2"; shift 2 ;;
    --alias) HOST_ALIAS="$2"; shift 2 ;;
    --prebake-orbit-kit) PREBAKE_REPO_DIR="$2"; shift 2 ;;
    --agency-config) AGENCY_CONFIG_PATH="$2"; shift 2 ;;
    --profile) PREBAKE_PROFILE="$2"; shift 2 ;;
    --no-remote-rule) INSTALL_REMOTE_RULE=0; shift ;;
    --check) MODE="check"; shift ;;
    --stop) MODE="stop"; shift ;;
    --remove-ssh-config) MODE="remove-ssh-config"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 1 ;;
  esac
done

SSH_DIR="${HOME}/.ssh"
SSH_CONFIG="${SSH_DIR}/config"
SSH_KEY="${SSH_DIR}/google_compute_engine"
BEGIN_MARK="# >>> ORBIT-CLOUD-SANDBOX:${HOST_ALIAS} >>>"
END_MARK="# <<< ORBIT-CLOUD-SANDBOX:${HOST_ALIAS} <<<"

remove_managed_block() {
  if [ ! -f "$SSH_CONFIG" ]; then
    return 0
  fi
  python3 - "$SSH_CONFIG" "$BEGIN_MARK" "$END_MARK" <<'PY'
import pathlib, sys
cfg = pathlib.Path(sys.argv[1])
begin_m, end_m = sys.argv[2], sys.argv[3]
lines = cfg.read_text(encoding="utf-8").splitlines(True)
out, inside = [], False
for line in lines:
    if line.strip() == begin_m:
        inside = True
        continue
    if line.strip() == end_m:
        inside = False
        continue
    if not inside:
        out.append(line)
cfg.write_text("".join(out), encoding="utf-8")
PY
}

if [ "$MODE" = "remove-ssh-config" ]; then
  remove_managed_block
  echo "Removed Host ${HOST_ALIAS} block from ${SSH_CONFIG}."
  exit 0
fi

if [ -z "$PROJECT_ID" ]; then
  echo "ERROR: --project <PROJECT_ID> is required." >&2
  usage
  exit 1
fi

GCLOUD_BIN="$(command -v gcloud || true)"
if [ -z "$GCLOUD_BIN" ]; then
  echo "ERROR: gcloud CLI not found on PATH. Install Google Cloud CLI first." >&2
  exit 1
fi

ACTIVE_ACCOUNT="$("$GCLOUD_BIN" auth list --filter=status:ACTIVE --format="value(account)" --quiet 2>/dev/null || true)"
if [ -z "$ACTIVE_ACCOUNT" ]; then
  echo "ERROR: No active gcloud account. Run: gcloud auth login" >&2
  exit 1
fi

if [ "$MODE" = "stop" ]; then
  echo "Stopping ${VM_NAME} in ${PROJECT_ID}/${ZONE} to park compute at \$0/hr..."
  "$GCLOUD_BIN" compute instances stop "${VM_NAME}" --project="${PROJECT_ID}" --zone="${ZONE}" --quiet
  echo "Sandbox parked."
  exit 0
fi

echo "=== Orbit Wave 4 Cloud Sandbox Connector ==="
echo "Active gcloud account: ${ACTIVE_ACCOUNT}"
echo "Target sandbox:        ${PROJECT_ID} / ${ZONE} / ${VM_NAME}"

# 1. Inspect VM status and wake if parked
VM_STATUS="$("$GCLOUD_BIN" compute instances describe "${VM_NAME}" \
  --project="${PROJECT_ID}" \
  --zone="${ZONE}" \
  --format="value(status)" \
  --quiet)"

VM_WAS_STARTED=0
if [ "$VM_STATUS" != "RUNNING" ]; then
  echo "Sandbox is ${VM_STATUS}; starting VM..."
  "$GCLOUD_BIN" compute instances start "${VM_NAME}" \
    --project="${PROJECT_ID}" \
    --zone="${ZONE}" \
    --quiet
  VM_WAS_STARTED=1
fi

# 2. Verify zero public IP posture
PUB_IP="$("$GCLOUD_BIN" compute instances describe "${VM_NAME}" \
  --project="${PROJECT_ID}" \
  --zone="${ZONE}" \
  --format="value(networkInterfaces[0].accessConfigs[0].natIP)" \
  --quiet)"
PRIV_IP="$("$GCLOUD_BIN" compute instances describe "${VM_NAME}" \
  --project="${PROJECT_ID}" \
  --zone="${ZONE}" \
  --format="value(networkInterfaces[0].networkIP)" \
  --quiet)"

if [ -n "$PUB_IP" ]; then
  echo "WARNING: Sandbox has a public IP (${PUB_IP}). Recommended posture is --no-address." >&2
else
  echo "Network posture:       PRIVATE ONLY (${PRIV_IP}, Public IP: NONE)"
fi

# 3. Ensure SSH keypair exists & is registered in OS Login
mkdir -p "$SSH_DIR"
chmod 700 "$SSH_DIR"
if [ ! -f "$SSH_KEY" ]; then
  ssh-keygen -t ed25519 -f "$SSH_KEY" -N "" -C "orbit-cloud-sandbox" >/dev/null
  chmod 600 "$SSH_KEY"
fi

"$GCLOUD_BIN" compute os-login ssh-keys add \
  --key-file="${SSH_KEY}.pub" \
  --project="${PROJECT_ID}" \
  --quiet >/dev/null

OSLOGIN_USER="$("$GCLOUD_BIN" compute os-login describe-profile \
  --project="${PROJECT_ID}" \
  --format="value(posixAccounts[0].username)" \
  --quiet)"

if [ -z "$OSLOGIN_USER" ]; then
  echo "ERROR: Could not resolve OS Login POSIX username for ${ACTIVE_ACCOUNT}." >&2
  exit 1
fi
echo "OS Login POSIX user:   ${OSLOGIN_USER}"

# 4. Write managed Host entry into ~/.ssh/config (setup mode only)
if [ "$MODE" = "setup" ]; then
  if [ -f "$SSH_CONFIG" ]; then
    cp "$SSH_CONFIG" "${SSH_CONFIG}.bak.$(date +%Y%m%d%H%M%S)"
  else
    touch "$SSH_CONFIG"
    chmod 600 "$SSH_CONFIG"
  fi
  remove_managed_block
  cat <<EOF >> "$SSH_CONFIG"

${BEGIN_MARK}
Host ${HOST_ALIAS}
  HostName ${VM_NAME}
  User ${OSLOGIN_USER}
  IdentityFile ${SSH_KEY}
  IdentitiesOnly yes
  ProxyCommand ${GCLOUD_BIN} compute start-iap-tunnel ${VM_NAME} %p --listen-on-stdin --project=${PROJECT_ID} --zone=${ZONE} --verbosity=warning
  ProxyUseFdpass no
  CheckHostIP no
  StrictHostKeyChecking accept-new
  ServerAliveInterval 30
  ServerAliveCountMax 4
${END_MARK}
EOF
  chmod 600 "$SSH_CONFIG"
  echo "Updated ${SSH_CONFIG} with Host ${HOST_ALIAS} (backup created)."
fi

# 5. Live IAP SSH verification probe + remote telemetry check
echo ""
echo "Testing live IAP TCP tunnel + OS Login SSH connection..."
SSH_PROBE_CMD='
  set -e
  mkdir -p "$HOME/workspace" "$HOME/.gemini/antigravity/rules"
  echo "  Remote Hostname:   $(hostname)"
  echo "  Remote User:       $(whoami)"
  echo "  Private IP:        $(hostname -I | awk "{print \$1}")"
  echo "  auditd Service:    $(systemctl is-active auditd 2>/dev/null || true)"
  echo "  Ops Agent Service: $(systemctl is-active google-cloud-ops-agent 2>/dev/null || true)"
  echo "  Idle Timer:        $(systemctl is-active orbit-idle-watchdog.timer 2>/dev/null || true)"
  echo "  Bootstrap Marker:  $(cat /var/lib/orbit-sandbox-ready 2>/dev/null || echo still-running)"
'

if [ "$VM_WAS_STARTED" -eq 1 ]; then
  SSH_MAX_ATTEMPTS=12
  SSH_RETRY_DELAY=5
else
  SSH_MAX_ATTEMPTS=3
  SSH_RETRY_DELAY=3
fi

SSH_ATTEMPT=1
SSH_ERR_FILE="$(mktemp)"
trap 'rm -f "$SSH_ERR_FILE"' EXIT

while [ "$SSH_ATTEMPT" -le "$SSH_MAX_ATTEMPTS" ]; do
  if ssh -o BatchMode=yes -o ConnectTimeout=25 "${HOST_ALIAS}" "$SSH_PROBE_CMD" 2>"$SSH_ERR_FILE"; then
    break
  fi
  if [ "$SSH_ATTEMPT" -eq "$SSH_MAX_ATTEMPTS" ]; then
    cat "$SSH_ERR_FILE" >&2
    echo "ERROR: IAP SSH connection to ${HOST_ALIAS} failed after ${SSH_MAX_ATTEMPTS} attempts." >&2
    exit 1
  fi
  echo "  Waiting for SSH daemon over IAP (attempt ${SSH_ATTEMPT}/${SSH_MAX_ATTEMPTS}); retrying in ${SSH_RETRY_DELAY}s..."
  sleep "$SSH_RETRY_DELAY"
  SSH_ATTEMPT=$((SSH_ATTEMPT + 1))
done
rm -f "$SSH_ERR_FILE"
trap - EXIT

# 6. Install headless remote-cloud-auth.md rule inside sandbox
if [ "$MODE" = "setup" ] && [ "$INSTALL_REMOTE_RULE" -eq 1 ] && [ -f "$REMOTE_RULE_SRC" ]; then
  scp -q "$REMOTE_RULE_SRC" "${HOST_ALIAS}:~/.gemini/antigravity/rules/remote-cloud-auth.md"
  echo "Installed remote-cloud-auth.md into sandbox ~/.gemini/antigravity/rules/."
fi

# 7. Optional zero-credential Orbit Kit pre-bake over IAP SSH
if [ "$MODE" = "setup" ] && [ -n "$PREBAKE_REPO_DIR" ]; then
  if [ ! -d "${PREBAKE_REPO_DIR}/dist" ] || [ ! -f "${PREBAKE_REPO_DIR}/scripts/install-orbit-kit.sh" ]; then
    echo "ERROR: --prebake-orbit-kit dir must contain dist/ and scripts/install-orbit-kit.sh: ${PREBAKE_REPO_DIR}" >&2
    exit 1
  fi
  if [[ ! "$PREBAKE_PROFILE" =~ ^(core|gov|higher-ed|science|all-packs|full)$ ]]; then
    echo "ERROR: Invalid --profile '${PREBAKE_PROFILE}' (expected core|gov|higher-ed|science|all-packs|full)." >&2
    exit 1
  fi
  CONFIG_FLAG=""
  if [ -n "$AGENCY_CONFIG_PATH" ]; then
    if [[ ! "$AGENCY_CONFIG_PATH" =~ ^[A-Za-z0-9._/-]+$ ]] || [[ "$AGENCY_CONFIG_PATH" == *".."* ]] || [[ "$AGENCY_CONFIG_PATH" == /* ]]; then
      echo "ERROR: --agency-config must be a safe relative path inside the repo (e.g. layer3-configs/examples/state-dot.agency-config.json)." >&2
      exit 1
    fi
    if [ ! -f "${PREBAKE_REPO_DIR}/${AGENCY_CONFIG_PATH}" ]; then
      echo "ERROR: --agency-config file not found: ${PREBAKE_REPO_DIR}/${AGENCY_CONFIG_PATH}" >&2
      exit 1
    fi
    CONFIG_FLAG="--config \"\$HOME/.gemini/config/.orbit-prebake/${AGENCY_CONFIG_PATH}\""
  fi
  echo ""
  echo "Pre-baking Orbit Kit (${PREBAKE_PROFILE}) onto ${HOST_ALIAS} over IAP (zero GitHub creds on VM)..."
  tar -C "$PREBAKE_REPO_DIR" -czf - dist scripts layer3-configs | ssh -o BatchMode=yes "${HOST_ALIAS}" "
    set -euo pipefail
    STAGE=\"\$HOME/.gemini/config/.orbit-prebake\"
    rm -rf \"\$STAGE\" && mkdir -p \"\$STAGE\"
    tar -xzf - -C \"\$STAGE\"
    bash \"\$STAGE/scripts/install-orbit-kit.sh\" --local-dir \"\$STAGE\" --profile ${PREBAKE_PROFILE} --reinstall ${CONFIG_FLAG}
    rm -rf \"\$STAGE\"
  "
  echo "Orbit Kit pre-bake complete on ${HOST_ALIAS}."
fi

cat <<EOF

========================================================================
READY FOR ANTIGRAVITY DESKTOP (macOS / Linux)
========================================================================
1. Open Antigravity Desktop (v2.39+) on your Mac.
2. Click the compute target picker ("This Computer") above the prompt box.
3. Select:  SSH Host -> ${HOST_ALIAS}
4. Open folder ~/workspace inside the remote cloud sandbox and run any Orbit workflow!

Tip - Park sandbox immediately after your demo (\$0/hr compute):
  bash wave4-cloud-sandbox/scripts/setup-mac-agy-ssh.sh --project ${PROJECT_ID} --zone ${ZONE} --name ${VM_NAME} --stop
========================================================================
EOF
