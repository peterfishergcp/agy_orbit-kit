# Rollout Roadmap & Coexistence Notes

## Wave 1 - Standalone Local & Tier A MDM Rollout (`orbit-v1.0.0`)
- Layer 1 Core (`orbit-layer1-core.zip`, 6 plugins, 34 skills) + selectable Layer 2 packs (`gov`, `higher-ed`, `admin`).
- Layer 3 `agency-config.json` deployed read-only via Microsoft Intune, Windows GPO, or macOS Jamf.
- Bundled offline display-only M-W-F enablement schedule (Monday `/ob-sheets-pro`, Wednesday `/grill-me`, Friday `gcloud` CLI install).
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
