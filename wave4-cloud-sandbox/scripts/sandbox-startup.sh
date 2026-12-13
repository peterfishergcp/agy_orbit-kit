#!/usr/bin/env bash
# Copyright 2026 Google LLC
# SPDX-License-Identifier: Apache-2.0
#
# Wave 4 Cloud Sandbox startup script (Debian 12 Shielded VM).
# Configures:
#   1. Baseline developer tools (git, curl, jq, python3, nodejs, ripgrep) from signed OS repos
#   2. Linux auditd telemetry (execve + identity/SSH config watch)
#   3. Google Cloud Ops Agent (signed Google APT repo; zero pipe-to-shell)
#   4. 60-minute idle auto-stop systemd timer ($0/hr compute when parked)

set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
READY_MARKER="/var/lib/orbit-sandbox-ready"
LOG_FILE="/var/log/orbit-sandbox-bootstrap.log"
exec > >(tee -a "$LOG_FILE") 2>&1

echo "[orbit-sandbox] Bootstrap started at $(date -u +%Y-%m-%dT%H:%M:%SZ)"

# 1. Baseline packages from official Debian repositories
apt-get update -qq
apt-get install -y -qq \
  auditd \
  audispd-plugins \
  ca-certificates \
  curl \
  git \
  gnupg \
  jq \
  nodejs \
  npm \
  python3 \
  python3-pip \
  python3-venv \
  ripgrep \
  unzip

# 2. Configure Linux auditd rules for command and config visibility
cat <<'EOF' > /etc/audit/rules.d/99-orbit-sandbox.rules
# Orbit Kit Wave 4 Cloud Sandbox audit rules
# Exclude high-frequency Antigravity remote heartbeat polling (/usr/bin/sleep) to keep Cloud Logging lean
-a never,exit -F arch=b64 -S execve -S execveat -F exe=/usr/bin/sleep
-a always,exit -F arch=b64 -S execve -S execveat -F auid>=1000 -F auid!=4294967295 -k orbit_exec
-w /etc/sudoers -p wa -k orbit_identity_config
-w /etc/sudoers.d/ -p wa -k orbit_identity_config
-w /etc/ssh/sshd_config -p wa -k orbit_identity_config
-w /etc/passwd -p wa -k orbit_identity_config
-w /etc/group -p wa -k orbit_identity_config
EOF

systemctl enable auditd >/dev/null 2>&1 || true
augenrules --load >/dev/null 2>&1 || true
systemctl restart auditd >/dev/null 2>&1 || true

# 3. Install Google Cloud Ops Agent via signed APT repository (zero pipe-to-shell)
if ! dpkg -s google-cloud-ops-agent >/dev/null 2>&1; then
  install -d -m 0755 /usr/share/keyrings
  curl -fsSL "https://packages.cloud.google.com/apt/doc/apt-key.gpg" -o /tmp/gcp-ops-agent.gpg
  gpg --dearmor --yes -o /usr/share/keyrings/google-cloud-ops-agent.gpg /tmp/gcp-ops-agent.gpg
  rm -f /tmp/gcp-ops-agent.gpg
  chmod 0644 /usr/share/keyrings/google-cloud-ops-agent.gpg
  cat <<'EOF' > /etc/apt/sources.list.d/google-cloud-ops-agent.list
deb [signed-by=/usr/share/keyrings/google-cloud-ops-agent.gpg] https://packages.cloud.google.com/apt google-cloud-ops-agent-bookworm-all main
EOF
  apt-get update -qq
  apt-get install -y -qq google-cloud-ops-agent
fi

# Configure Ops Agent to stream auditd, auth, bootstrap, and idle-watchdog logs + host metrics
cat <<'EOF' > /etc/google-cloud-ops-agent/config.yaml
logging:
  receivers:
    orbit_auditd:
      type: files
      include_paths:
        - /var/log/audit/audit.log
    orbit_auth:
      type: files
      include_paths:
        - /var/log/auth.log
    orbit_lifecycle:
      type: files
      include_paths:
        - /var/log/orbit-sandbox-bootstrap.log
        - /var/log/orbit-idle-watchdog.log
  service:
    pipelines:
      orbit_sandbox_pipeline:
        receivers:
          - orbit_auditd
          - orbit_auth
          - orbit_lifecycle
metrics:
  receivers:
    hostmetrics:
      type: hostmetrics
      collection_interval: 60s
  service:
    pipelines:
      default_pipeline:
        receivers:
          - hostmetrics
EOF

systemctl enable google-cloud-ops-agent >/dev/null 2>&1 || true
systemctl restart google-cloud-ops-agent

# 4. Install 60-minute idle auto-stop watchdog (parks VM to $0/hr compute when unused)
cat <<'EOF' > /usr/local/sbin/orbit-idle-watchdog.sh
#!/usr/bin/env bash
set -euo pipefail

STATE_FILE="/run/orbit-sandbox-last-active"
LOG_FILE="/var/log/orbit-idle-watchdog.log"
BOOT_GRACE_SEC=900

# Read optional idle timeout override from GCE instance metadata (minutes; default 60, 0 disables)
IDLE_MIN="$(curl -fsS -H "Metadata-Flavor: Google" \
  "http://metadata.google.internal/computeMetadata/v1/instance/attributes/orbit-idle-minutes" 2>/dev/null || echo "60")"
if ! [[ "$IDLE_MIN" =~ ^[0-9]+$ ]]; then
  IDLE_MIN=60
fi
if [ "$IDLE_MIN" -eq 0 ]; then
  exit 0
fi

NOW="$(date +%s)"
UPTIME_SEC="$(awk '{print int($1)}' /proc/uptime)"
if [ "$UPTIME_SEC" -lt "$BOOT_GRACE_SEC" ]; then
  echo "$NOW" > "$STATE_FILE"
  exit 0
fi

ACTIVE_SSH="$(ss -Htn state established '( sport = :22 )' 2>/dev/null | wc -l | tr -d ' ')"
ACTIVE_USERS="$(who 2>/dev/null | wc -l | tr -d ' ')"

# Key strictly on live SSH TCP tunnels and interactive login shells so idle lingering
# background language_server daemons cannot block automatic $0/hr parking after disconnect.
if [ "$ACTIVE_SSH" -gt 0 ] || [ "$ACTIVE_USERS" -gt 0 ]; then
  echo "$NOW" > "$STATE_FILE"
  exit 0
fi

if [ ! -f "$STATE_FILE" ]; then
  echo "$NOW" > "$STATE_FILE"
  exit 0
fi

LAST_ACTIVE="$(cat "$STATE_FILE" 2>/dev/null || echo "$NOW")"
IDLE_SEC=$((NOW - LAST_ACTIVE))
THRESHOLD_SEC=$((IDLE_MIN * 60))

if [ "$IDLE_SEC" -ge "$THRESHOLD_SEC" ]; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) [orbit-idle-watchdog] Idle for ${IDLE_SEC}s (threshold ${THRESHOLD_SEC}s, ssh=0, users=0); powering off to park compute at \$0/hr." >> "$LOG_FILE"
  logger -t orbit-idle-watchdog "Idle threshold (${IDLE_MIN}m) reached with zero active SSH tunnels; powering off sandbox VM."
  systemctl poweroff
elif [ "$IDLE_SEC" -ge 300 ] && [ "$((IDLE_SEC % 900))" -lt 300 ]; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) [orbit-idle-watchdog] Idle countdown ${IDLE_SEC}s/${THRESHOLD_SEC}s (ssh=0, users=0)." >> "$LOG_FILE"
fi
EOF
chmod 0755 /usr/local/sbin/orbit-idle-watchdog.sh

cat <<'EOF' > /etc/systemd/system/orbit-idle-watchdog.service
[Unit]
Description=Orbit Cloud Sandbox Idle Auto-Stop Check

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/orbit-idle-watchdog.sh
EOF

cat <<'EOF' > /etc/systemd/system/orbit-idle-watchdog.timer
[Unit]
Description=Run Orbit Cloud Sandbox Idle Auto-Stop Check every 5 minutes

[Timer]
OnBootSec=10min
OnUnitActiveSec=5min
Unit=orbit-idle-watchdog.service

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now orbit-idle-watchdog.timer

# 5. Optional Antigravity GA MDM admin_settings.json (installed ONLY when orbit-admin-settings metadata is supplied)
MDM_JSON="$(curl -fsS -H "Metadata-Flavor: Google" \
  "http://metadata.google.internal/computeMetadata/v1/instance/attributes/orbit-admin-settings" 2>/dev/null || true)"
if [ -n "$MDM_JSON" ]; then
  MDM_DIR="/etc/antigravity"
  MDM_FILE="${MDM_DIR}/admin_settings.json"
  if [ -L "$MDM_DIR" ] || [ -L "$MDM_FILE" ]; then
    echo "[orbit-sandbox] ERROR: Refusing symlink at ${MDM_FILE}" >&2
    exit 1
  fi
  if printf '%s' "$MDM_JSON" | jq -e 'type == "object"' >/dev/null 2>&1; then
    install -d -m 0755 -o root -g root "$MDM_DIR"
    MDM_TMP="${MDM_FILE}.tmp.$$"
    printf '%s\n' "$MDM_JSON" > "$MDM_TMP"
    chown root:root "$MDM_TMP"
    chmod 0644 "$MDM_TMP"
    mv -f "$MDM_TMP" "$MDM_FILE"
    echo "[orbit-sandbox] Installed validated root-owned 0644 ${MDM_FILE}"
  else
    echo "[orbit-sandbox] WARNING: Ignoring invalid JSON in orbit-admin-settings metadata (fail-closed protection)." >&2
  fi
fi

date -u +%Y-%m-%dT%H:%M:%SZ > "$READY_MARKER"
chmod 0644 "$READY_MARKER"
echo "[orbit-sandbox] Bootstrap complete at $(cat "$READY_MARKER")"
