---
name: ob-admin-update
description: Incrementally checks and updates installed Orbit Kit for Antigravity Admin Pack (Orbit Admin) skills and sidecar UI in under 1 second from pinned release tag orbit-v1.3.1 via path-confined SHA-256 diffing over HTTPS 443 (zero git required) while preserving local admin_audit_log.md, agency-config.json, snapshots, toggles, and personal skills. Trigger on /ob-admin-update, "update admin plugin", "sync Orbit Admin", or "check for admin playbook updates". Don't use for modifying end-user Orbit Kit for Antigravity plugins (use /ob-update).
---

# Incremental Admin Suite Updater (`/ob-admin-update`)

**Category:** Configurations & Governance | **Risk Level:** Local Config Update Only (`~/.gemini/config/plugins/orbit-admin/`) | **Origin:** `PF-ORBIT-ADMIN`

## How to Run
Execute the hardened, path-confined incremental SHA-256 updater scoped strictly to `orbit-admin` (reads `packs.upstreamRepo`, `packs.releaseTag`, and optional `packs.releaseBaseUrl` from `agency-config.json`, verifies `catalog-manifest.json` SHA-256 digests fail-closed, prunes retired managed files safely, and preserves `~/.gemini/antigravity/plugin_data/orbit-kit/admin/`):

- **macOS / Linux / Cloud Shell (pinned release tag `orbit-v1.3.1`):**
  ```bash
  node ~/.gemini/config/plugins/orbit-admin/skills/ob-admin-update/scripts/incremental-sync.mjs --plugins orbit-admin --ref orbit-v1.3.1
  ```
- **Windows PowerShell:**
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\orbit-admin\skills\ob-admin-update\scripts\incremental-sync.mjs" --plugins orbit-admin --ref orbit-v1.3.1
  ```
- **Override upstream repo explicitly (if `packs.upstreamRepo` is not yet set in `agency-config.json`):** append `--repo <ORG/REPO>` (or `--release-base-url https://mirror.agency.gov/orbit`).
- **Dry-run preview (no files modified):** append `--dry-run`.
- **Single-playbook refresh:** append `--skill <playbook-slug>`.

## Private Repository Sign-In (`orbit-v1.3.1`+)
- For private GitHub repositories, `incremental-sync.mjs` automatically reads `GITHUB_TOKEN`, `GH_TOKEN`, or `gh auth token` (via `execFile` with no shell) and sends `Authorization: Bearer` **only** to `https://raw.githubusercontent.com` (never to `--release-base-url` mirror hosts, any other host, or cross-host redirects). Tokens are never printed, logged, or persisted.
- Installs older than `orbit-v1.3.1` must reinstall once using the 1-line reinstall prompt because pre-1.3.1 updaters cannot sign in to private repos.

## Corporate TLS Proxy CA Support (Zero Weakened TLS)
`incremental-sync.mjs` enforces TLS 1.2+ (`rejectUnauthorized: true`) and trusts only standard environment CA variables (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `CURL_CA_BUNDLE`) plus read-only OS/MDM CA bundle paths (`/etc/ssl/certs/ca-certificates.crt`, `/etc/pki/tls/certs/ca-bundle.crt`, `/etc/antigravity/ca-bundle.pem`, `/Library/Application Support/Google/Antigravity/ca-bundle.pem`, `C:\ProgramData\Google\Antigravity\ca-bundle.pem`). It never loads certificates from agent-writable user directories.

## Upgrading the Tier B Agency Hub Container (Zone 2 Cloud Run)
Updating `orbit-admin` on your laptop updates the local control plane only. Whenever **Orbit Admin -> Approvals** reports a version mismatch between the local `suiteVersion` and the live Cloud Run Hub's `/api/me` `hubVersion`, upgrade the Cloud Run service in place (dry-run by default; preserves `STORAGE_BACKEND`, `GCS_SKILL_BUCKET`, `IAP_EXPECTED_AUDIENCE`, `ADMIN_EMAILS`, and `ALLOWED_PROJECTS`):
```bash
bash tier-b-agency-hub/deploy/upgrade-hub.sh --project <YOUR_PROJECT_ID> --region <YOUR_REGION>
```
Review the printed command and rollback traffic command, then append `--execute` after IT Admin approval.

## Rollback Procedure
- **Local Orbit Admin plugin:** Re-run `incremental-sync.mjs --plugins orbit-admin --ref <prior-orbit-vX.Y.Z>` (for example, `--ref orbit-v1.3.0`); local change-control audit logs in `~/.gemini/antigravity/plugin_data/orbit-kit/admin/admin_audit_log.md` are never deleted.
- **Tier B Cloud Run Hub:** Shift 100% traffic immediately back to the previous revision printed by `upgrade-hub.sh`:
  `gcloud run services update-traffic orbit-agency-hub --project <YOUR_PROJECT_ID> --region <YOUR_REGION> --to-revisions <PREVIOUS_REVISION>=100 --quiet`
