# Architecture - Three-Tier Deployable Plugin Kit

## 1. Separation of Concerns

1. **Layer 1 - Universal Builder Core (`layer1-core/`):** Six foundational plugins (`orbit-hub`, `orbit-onboarding`, `orbit-design`, `orbit-cloud`, `orbit-security`, `orbit-automations`) shared across all departments, agencies, and campuses without state-specific or agency-specific strings.
2. **Layer 2 - Selectable Vertical & Admin Packs (`layer2-packs/`):** Opt-in domain packs (`orbit-pack-gov`, `orbit-pack-higher-ed`, `orbit-pack-deepmind-science`) plus the separately scoped privileged `orbit-admin` bundle reserved for IT Admins and GCP project owners.
3. **Layer 3 - Declarative Zero-Code Agency Config (`layer3-configs/`):** Single JSON policy file (`agency-config.json`) validated at runtime by `layer1-core/shared/agency_config_loader.mjs`.

## 2. Layer 3 Configuration Precedence

Highest precedence wins:
1. `ORBIT_AGENCY_CONFIG_PATH` environment variable (non-symlink regular file, `<= 64 KB`)
2. OS MDM-managed read-only path:
   - Windows: `C:\ProgramData\Google\Antigravity\agency-config.json`
   - macOS: `/Library/Application Support/Google/Antigravity/agency-config.json`
   - Linux: `/etc/antigravity/agency-config.json`
3. User config: `~/.gemini/config/agency-config.json`
4. Built-in neutral defaults (Civic Navy `#053254`, Civic Gold `#D5A245`, Civic Rust `#C1452C`)

Unknown keys are stripped. Project IDs, `#RRGGBB` colors, HTTPS URLs, and release tags are regex-validated. `gcp.createServiceAccountIfMissing` is hardcoded to `false`.

## 3. Sidecar Runtime Contract

All four sidecars (`Orbit Hub`, `Orbit Skills`, `Orbit Preview`, `Orbit Admin`) share canonical modules copied from `layer1-core/shared/` during `node scripts/build-release.mjs`:
- `sidecar_html_inliner.mjs` - inlines CSS, `sidecar_sdk/preload.js`, memory-only `?token=` / `X-Sidecar-Token` header propagation, and light/dark theme bridging on `GET /`.
- `sidecar_helpers.mjs` - path-confined reads/writes under `~/.gemini/antigravity/plugin_data/orbit-kit/`, symlink refusal, skill catalog scanning, and toggle persistence (`SKILL.md` <-> `SKILL.md.disabled`).
- `sidecar_common.js` / `sidecar_common.css` - pure-DOM UI primitives, dynamic Layer 3 CSS variable injection, `?entrypoint=sidebar` toast guard (never calls `toggleAuxPane()` silently from full-page sidebar mode), display-only M-W-F bulletin banner (local starter prompt lookup only), and version-aware `Refresh` reloading whenever `/api/state` reports a `suiteVersion` differing from `<html data-version>`.
- `tls_ca.mjs` - pure-Node TLS 1.2+ HTTPS reader trusting only standard environment variables and read-only OS/MDM CA paths (never agent-writable `~/.gemini/config/` certificates).

## 4. Optional Wave 3 - Tier B Agency Hub (`tier-b-agency-hub/`)

Agencies operating a Zone 2 Google Cloud environment can optionally deploy `tier-b-agency-hub/` behind Identity-Aware Proxy (IAP) for:
- Authenticated builder `SKILL.md` submissions with synchronous static security pre-screening (`SEC-001`..`SEC-011`, `VAL-001`..`VAL-008`).
- Admin-only approval/rejection queue with SHA-256 digests, keyless GCS durable state (`state/hub-state.json` with `ifGenerationMatch` optimistic concurrency) + immutable `approved/<slug>/<version>/<sha256>/SKILL.md` archival, and an append-only audit log.
- Admin-published display-only M-W-F bulletin JSON feeds.
- Project-scoped, read-only, parameterized BigQuery telemetry views guarded by `ALLOWED_PROJECTS` and `maximumBytesBilled`.
- Version/capability handshake on `GET /api/me` (`hubVersion`, `apiSchemaVersion`, `storageBackend`, `capabilities`) plus read-only mirror bundle export (`GET /api/catalog/mirror-manifest` and `GET /api/admin/mirror/export`) and optional auto-publishing to `GCS_MIRROR_BUCKET`.

## 5. Four Sync Planes & Two-Ring MDM Rollout

Orbit Kit separates software updates, agency policy, approved custom skills, and cloud infrastructure into four independent sync planes so teams can update each plane cleanly without forking core plugins:

| Plane | What Changes | Distribution Mechanism | Laptop Pull / Upgrade Trigger |
| :--- | :--- | :--- | :--- |
| **1. Upstream Orbit Kit Core & Packs** | Layer 1 + Layer 2 skills, sidecars, shared helpers | Tagged `orbit-vX.Y.Z` release on `packs.upstreamRepo` (or internal HTTPS `packs.releaseBaseUrl`) with SHA-256 `catalog-manifest.json` | `/ob-update` (or `/ob-admin-update`), weekly `/ob-refresh-automation`, or MDM bundle rollouts; safely prunes retired files via `.orbit-manifest-files.json` while preserving `.disabled` toggles |
| **2. Agency Policy & Brand (`Layer 3`)** | Branding hex colors, GCP defaults, allowed projects, `packs.releaseTag`, mirror URLs | Single read-only `agency-config.json` pushed via Intune / Jamf / Linux MDM | Read live on every sidecar `GET /api/state` and `Refresh` |
| **3. Approved Agency Skills & Bulletins** | IT Admin-approved custom `SKILL.md` files + display-only `mwf-bulletin.json` | Read-only agency Git repo (`skillSharing.gitRepo`) or internal HTTPS mirror (`enterpriseHub.catalogMirrorUrl`) containing `catalog.json`, `skills/<slug>/SKILL.md`, and `mwf-bulletin.json` (published from Tier B Hub via `GCS_MIRROR_BUCKET` or exported from **Orbit Admin -> Approvals -> Export Mirror Pack JSON**) | Clicking **`Refresh`** in **Orbit Hub** or **Orbit Skills** (or running `incremental-sync.mjs --sync-agency`) verifies SHA-256 digests fail-closed and installs strictly into isolated `~/.gemini/config/plugins/orbit-agency-skills/` + `bulletins/mwf-bulletin.json` (zero `gcloud`, zero git). Admins can also click **`Sync Approved Skills Locally`** inside **Orbit Admin -> Approvals** to pull directly over IAP. |
| **4. Tier B Agency Hub Container** | Cloud Run Node service (`tier-b-agency-hub/`) | In-place dry-run-by-default `tier-b-agency-hub/deploy/upgrade-hub.sh` (preserves GCS state bucket and all env vars, prints 1-line traffic rollback) | **Orbit Admin -> Approvals** checks `/api/me` `hubVersion` against local `suiteVersion` and flags version skew |

### Recommended Two-Ring MDM Upgrade Flow
1. **Ring 1 (IT Pilot Group - 5 to 20 users):** Push `packs.releaseTag: "orbit-v1.6.2"` via MDM `agency-config.json` to pilot devices. Pilot laptops pull the tagged release via `/ob-update` (or weekly automation), verify sidecar reload and approved skills sync, and validate against the upgraded Tier B Hub container.
2. **Ring 2 (Agency Fleet):** After 48-72 hours with clean telemetry and zero blockers, update the fleet MDM `agency-config.json` to `packs.releaseTag: "orbit-v1.6.2"`. Fleet laptops converge automatically on their next scheduled refresh without reinstalling plugins or touching personal skills/memory.
3. **Instant Rollback:** Pin `packs.releaseTag` back to the prior `orbit-vX.Y.Z` tag for laptops, and shift Cloud Run traffic back to the prior revision (`gcloud run services update-traffic ... --to-revisions <PREV>=100`) for the Tier B Hub.

## 6. Automated Release Gates (`scripts/verify-gates.mjs`)

12 deterministic gates (`G01`-`G12`) enforce repository layout, zero compiled binaries (including inside `dist/*.zip`), schema validation, zero unsafe DOM sinks, strict subprocess confinement in sync/sidecars, zero secrets/internal leaks, zero legacy namespace collisions, 10-plugin / 100-skill manifest integrity, `node --check` syntax across all JS/MJS, Node VM FakeNode DOM + `?entrypoint=sidebar` click-contract verification across all 4 sidecars, Tier B Hub security invariants, `catalog-manifest.json` + archive + `dist/SHA256SUMS.txt` SHA-256 parity, and release tag-bump immutability (`--check-tag-bump`).
