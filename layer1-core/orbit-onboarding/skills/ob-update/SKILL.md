---
name: ob-update
description: Incrementally checks and updates installed Orbit Kit skills, sidecars, and approved agency skills in under 1 second using SHA-256 file diffing over HTTPS 443 (zero git required, no full plugin re-install needed) while preserving personal skills, .disabled toggles, and workspace memory. Use when a user says /ob-update, "/ob-update <skill-name>", "update my Orbit skills", "sync agency approved skills", or "install the latest skill update".
---

# Orbit Kit Incremental Skill & Agency Catalog Updater (`/ob-update`)

Update **only new or modified files in under 1 second** with **zero `git` required** on corporate laptops. All release downloads pin to an explicit release tag (`orbit-vX.Y.Z`, defaulting to `packs.releaseTag` in `agency-config.json`) and verify SHA-256 digests fail-closed against `catalog-manifest.json`.

## Step 1: Run the Zero-Git Incremental SHA-256 Sync Engine

Run the bundled `incremental-sync.mjs` script using Node.js:

- **Update installed Orbit plugins AND pull approved agency skills + bulletins** (reads `packs.upstreamRepo`, `packs.releaseTag`, `packs.releaseBaseUrl`, and `enterpriseHub.catalogMirrorUrl` / `skillSharing.gitRepo` automatically from `agency-config.json`):
  ```bash
  node ~/.gemini/config/plugins/orbit-onboarding/skills/ob-update/scripts/incremental-sync.mjs
  ```
- **Pull ONLY approved agency skills & M-W-F bulletins from your agency's read-only mirror / Git repo** (installs into isolated `orbit-agency-skills` namespace):
  ```bash
  node ~/.gemini/config/plugins/orbit-onboarding/skills/ob-update/scripts/incremental-sync.mjs --sync-agency
  ```
- **Update or repair ONE specific skill** (for example `/ob-update ob-dashboard`):
  ```bash
  node ~/.gemini/config/plugins/orbit-onboarding/skills/ob-update/scripts/incremental-sync.mjs --skill <skill-slug>
  ```
- **Preview available changes without writing to disk (`--dry-run` / `--check`):**
  ```bash
  node ~/.gemini/config/plugins/orbit-onboarding/skills/ob-update/scripts/incremental-sync.mjs --dry-run
  ```
- **Explicit upstream repo and release tag override (when `agency-config.json` does not set `packs.upstreamRepo`):**
  ```bash
  node ~/.gemini/config/plugins/orbit-onboarding/skills/ob-update/scripts/incremental-sync.mjs --repo <ORG/REPO> --ref orbit-v1.3.1
  ```

### Private Repository Sign-In (`orbit-v1.3.1`+)
- For private GitHub repositories, `incremental-sync.mjs` automatically reads `GITHUB_TOKEN`, `GH_TOKEN`, or `gh auth token` (via `execFile` with no shell) and sends `Authorization: Bearer` **only** to `https://raw.githubusercontent.com` (never to `--release-base-url` mirror hosts, any other host, or cross-host redirects). Tokens are never printed, logged, or persisted.
- If no token is available on a private repo, the updater exits cleanly with a hint to run `gh auth login` or set `GITHUB_TOKEN`.
- **Upgrading from installs older than `orbit-v1.3.1`:** Reinstall once using Step 2 (or the 1-line reinstall prompt) because pre-1.3.1 updaters cannot sign in to private repos.

### What `incremental-sync.mjs` Does Automatically:
1. Pulls SHA-256-verified approved agency skills + display-only `mwf-bulletin.json` from `enterpriseHub.catalogMirrorUrl` (or `skillSharing.gitRepo`) into `~/.gemini/config/plugins/orbit-agency-skills/` when configured.
2. Fetches `catalog-manifest.json` from the pinned `orbit-vX.Y.Z` tag over HTTPS TLS 1.2+ (using `packs.releaseBaseUrl` internal HTTPS mirror if set, otherwise `raw.githubusercontent.com/<packs.upstreamRepo>/<packs.releaseTag>`).
3. Downloads **only** files whose SHA-256 digest changed, safely prunes retired files tracked in each plugin's `.orbit-manifest-files.json` ledger, and **preserves**:
   - Your per-skill enable/disable toggles (`SKILL.md.disabled`),
   - Your personal skills (`~/.gemini/config/skills/`),
   - Your Layer 3 config (`agency-config.json`), and
   - Your Personal Memory (`~/.gemini/antigravity/plugin_data/orbit-kit/memory/`).

> **1-Click Refresh in the UI:** Clicking **`Refresh`** inside **Orbit Hub** or **Orbit Skills** automatically pulls newly approved agency skills + display-only M-W-F bulletins from your configured read-only mirror and reloads the UI cleanly if a newer `suiteVersion` was installed.

---

## Step 2: Optional Full Suite Re-Install (When Adding a New Layer 2 Pack or Major Release)

To install a brand-new plugin pack or re-run the modular bundle installer from a pinned release tag (`orbit-v1.3.1`, verifying `dist/*.zip.sha256` fail-closed with zero `/tmp` writes):
```bash
bash ~/.gemini/config/plugins/orbit-onboarding/skills/ob-update/scripts/install-orbit-kit.sh --repo <ORG/REPO> --ref orbit-v1.3.1
```
On Windows PowerShell:
```powershell
& "$env:USERPROFILE\.gemini\config\plugins\orbit-onboarding\skills\ob-update\scripts\install-orbit-kit.ps1" -Repo "<ORG/REPO>" -Ref "orbit-v1.3.1"
```
