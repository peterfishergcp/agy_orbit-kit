# Rollout Roadmap & Coexistence Notes

## Wave 1 - Standalone Local & Tier A MDM Rollout (`orbit-v1.5.0`)
- Layer 1 Core (`orbit-layer1-core.zip`, 6 plugins, 34 skills) + selectable Layer 2 packs (`gov`, `higher-ed`, `admin`).
- Layer 3 `agency-config.json` deployed read-only via Microsoft Intune, Windows GPO, or macOS Jamf.
- Bundled offline display-only M-W-F enablement schedule with automatic local-date advancement (Monday `/ob-slides`, Wednesday `/learn`, Friday Budget & Audit recipe).
- Local 12-gate deterministic CI workflow (`.github/workflows/verify-release.yml`).

## Wave 2 - Hosted Pinned Releases & Incremental Sync
- Publish tagged releases (`orbit-vX.Y.Z`) with the 4 `dist/*.zip` archives and `.sha256` sidecars to your chosen GitHub repository.
- Point agency `scripts/incremental-sync.mjs --repo <owner/repo> --ref orbit-vX.Y.Z` runs at the pinned tag.
- Optional: host a static display-only `mwf-bulletin.json` HTTPS endpoint and configure `bulletins.feedUrl` in Layer 3 `agency-config.json`.
- Keep existing standalone legacy repositories untouched during transition; teams can opt in side-by-side without removing existing plugins or personal memory.

## Wave 3 - Tier B Zone 2 Agency Skill & Telemetry Hub
- Deploy `tier-b-agency-hub/` to a Zone 2 Cloud Run service behind Google IAP via `tier-b-agency-hub/deploy/deploy-cloudrun.sh`.
- Optionally wire `deploy/bigquery-views.sql` and a versioned GCS bucket for immutable approved skill blobs.
- For multi-replica high availability, swap `hub-state.json` persistence in `tier-b-agency-hub/src/store.mjs` to Firestore transactions (noted in the source file).
- Future Layer 2 pack candidates: Public Health, K-12 District Operations, and Transportation/Infrastructure.

## Wave 4 - Governed Cloud Sandboxes & Fleet Visibility (`orbit-v1.5.0`, `wave4-cloud-sandbox/`)
- **Compliance bridge today:** Pairs Antigravity Desktop 2.39+ (`This Computer -> SSH Host`) with a zero-trust, private-IP Google Cloud sandbox inside an agency-owned VPC, delivering a FedRAMP High / DoD IL4 / CJIS ready zero-local-footprint workbench while managed Gemini Agent completes government accreditation.
- **Tier 1 (Immediate Pilot / $0 Idle Control-Plane Fee):** Isolated custom VPC (`orbit-sandbox-vpc`), private subnet (`--no-address`) + Private Google Access + logged Cloud NAT, IAP-only SSH ingress (`35.235.240.0/20`), OS Login IAM SSH, Shielded VM (Secure Boot + vTPM + Integrity Monitoring), least-privilege `orbit-sandbox-sa`, Google Cloud Ops Agent + Linux `auditd`, tightened SSH-only 60-minute idle auto-stop watchdog, and optional native Compute Engine Instance Schedule backstop (`--stop-schedule "0 19 * * *"`).
- **Orbit Admin Sandbox Fleet Tab (`orbit-v1.5.0`):** Keyless GCP REST visibility directly inside Orbit Admin covering live Running vs. Parked sandboxes, 6-point compliance posture badges, Ops Agent CPU/Mem/Disk health bars, IAP & OS Login access feed, decoded Linux `auditd` & Shielded VM boot integrity stream, Cloud NAT top destinations, attached Instance Schedules, and 2-step confirmed Wake/Park (`$0/hr`) controls logged to `admin_audit_log.md`.
- **Tier 2 (Managed Multi-User Fleet, GA):** Hardened Cloud Workstations (`--disable-public-ip-addresses`, Shielded VM, `--enable-audit-agent`, `--pool-size=0`, optional Confidential Compute / CMEK) via `wave4-cloud-sandbox/deploy/workstations-reference.sh`.
- **Tier 3 (Horizon):** Ephemeral per-task Agent Sandbox on GKE / managed Agent Compute Engine (ACE) for autonomous background workloads.
