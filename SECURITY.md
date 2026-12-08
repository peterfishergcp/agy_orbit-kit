# Security Policy

## Reporting a Vulnerability
Do not open a public GitHub issue containing exploit details, credentials, internal project identifiers, or agency records. Contact your repository maintainer privately and include the pinned release tag (`orbit-vX.Y.Z`), reproduction steps, and affected component.

## Security Design Summary
- **Zero compiled binaries:** All plugin source directories and modular `dist/*.zip` release bundles contain plain text and static SVG assets only.
- **Namespace isolation:** Uses dedicated `orbit-*` plugin IDs, `ob-*` slash commands, and `~/.gemini/antigravity/plugin_data/orbit-kit/` so it installs side-by-side without overwriting other plugins, personal skills, or user data.
- **Pinned tag & SHA-256 supply chain:** `scripts/install-orbit-kit.sh`, `scripts/install-orbit-kit.ps1`, and `scripts/incremental-sync.mjs` enforce `orbit-vX.Y.Z` tag regex validation, Zip-Slip checks, symlink refusal, and fail-closed SHA-256 verification with zero `/tmp` / `%TEMP%` staging.
- **Zero `child_process` in runtime updater & sidecars:** Pure-Node TLS 1.2+ connections honor only standard environment variables and read-only OS/MDM CA paths (`layer1-core/shared/tls_ca.mjs`).
- **Display-only M-W-F bulletins:** Remote JSON feeds are stripped to a strict display allowlist and cannot carry executable prompt strings (`actionPrompt`, `ctaPrompt`, `prompt`, `command` are rejected).
- **Zero unsafe DOM sinks:** All sidecar and Tier B Hub views build DOM nodes exclusively with `createElement` and `textContent`.
- **Fail-closed Tier B Hub:** Verifies Google Identity-Aware Proxy `ES256` JWT assertions via `node:crypto`, binds `127.0.0.1` by default, blocks `LOCAL_DEV_AUTH` on Cloud Run or non-loopback hosts, screens submitted `SKILL.md` bundles synchronously before admin review, and runs read-only parameterized BigQuery queries with `maximumBytesBilled`.
- **Strict least-privilege admin defaults:** `orbit-admin` follows read-only discovery, parameter confirmation, dry-run plus rollback output, and explicit human stop-and-confirm before any mutation. `createServiceAccountIfMissing` is locked to `false`.
