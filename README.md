# Orbit Kit for Antigravity (`orbit-v1.0.0`)

> **Disclaimer:** Not an officially supported Google product. This is NOT an official Google product or officially supported Google software. This repository contains demo and reference code provided as-is, without warranty or support, and is not intended for production use. Review, test, and adapt it to your own security, compliance, and operational requirements before using any part of it. Provided under the [Apache License 2.0](LICENSE).

**Creator & Maintainer:** Peter Fisher ([github.com/peterfishergcp](https://github.com/peterfishergcp)) · **License:** [Apache-2.0](LICENSE) · **Security:** [SECURITY.md](SECURITY.md) · **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md) · **Watermark:** `PF-ORBIT-KIT`

**Orbit Kit** turns **Antigravity Desktop** into a branded, mission-ready, IT-governed AI workbench for public sector agencies and higher-education institutions in under 60 seconds - bundling **9 isolated plugins (`orbit-*`), 55 ready-to-run skills (`ob-*`), 4 zero-server sidecar panels, zero-code MDM branding, and an optional Zone 2 Cloud Run + IAP Agency Skill Hub**.

![Orbit Kit Three-Tier Reference Architecture](docs/screenshots/orbit-architecture-overview.png)

---

## Quick 1-Line Install (Paste into `+ New Conversation` in Antigravity)

All Orbit Kit plugins use the isolated `orbit-*` namespace, `ob-*` slash commands, and `~/.gemini/antigravity/plugin_data/orbit-kit/` data root - zero collisions with any existing plugins, personal skills, or workspace memory.

### 1. Recommended - 1-Line Conversation Install

Click **`+ New Conversation`** in Antigravity and paste:

**Standard Staff (Layer 1 Core + Government Pack - 44 skills, zero IT Admin panel):**
```text
Install Orbit Kit for Antigravity by following the README in GitHub repo peterfishergcp/agy_orbit-kit
```

**IT Admins & Full Evaluation (All Packs + Privileged Orbit Admin - 55 skills):**
```text
Install Orbit Kit for Antigravity with the full profile (all packs plus Orbit Admin) by following the README in GitHub repo peterfishergcp/agy_orbit-kit
```

*(Agent execution note - IMPORTANT: **DO NOT install or run the `agy` CLI - it is not required.** Always install or upgrade by downloading and executing the pinned Zero-`/tmp` installer script from immutable release tag `orbit-v1.0.0` - never pipe a remote script into `bash` or `iex` from mutable `main`. On macOS/Linux: `REPO="peterfishergcp/agy_orbit-kit"; TAG="orbit-v1.0.0"; S="$HOME/.gemini/config/.orbit-kit-stage-dl"; mkdir -p "$S" && curl -fsSL "https://raw.githubusercontent.com/${REPO}/${TAG}/scripts/install-orbit-kit.sh" -o "$S/install-orbit-kit.sh" && bash "$S/install-orbit-kit.sh" --repo "$REPO" --ref "$TAG" && rm -rf "$S"` (append `--profile full` only when the user asks for Orbit Admin / all packs, or `--profile higher-ed` for Higher-Ed). On Windows PowerShell: `$Repo="peterfishergcp/agy_orbit-kit"; $Tag="orbit-v1.0.0"; $s="$env:USERPROFILE\.gemini\config\.orbit-kit-stage-dl"; New-Item -ItemType Directory -Force $s | Out-Null; Invoke-WebRequest -UseBasicParsing "https://raw.githubusercontent.com/$Repo/$Tag/scripts/install-orbit-kit.ps1" -OutFile "$s\install-orbit-kit.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$s\install-orbit-kit.ps1" -Repo $Repo -Ref $Tag; Remove-Item -Recurse -Force $s` (append `-Profile full` only when requested). If the repository is private during pre-release testing, fetch the installer script with `gh api "repos/${REPO}/contents/scripts/install-orbit-kit.sh?ref=${TAG}" --jq '.content | @base64d' > "$S/install-orbit-kit.sh"` and let `install-orbit-kit.sh` authenticate automatically via `gh auth token` / `GITHUB_TOKEN`. The installer verifies every bundle's SHA-256 digest fail-closed, blocks Zip-Slip and Zip-Bomb entries, preserves existing `.disabled` skill toggles and personal memory, and extracts strictly into `~/.gemini/config/plugins/orbit-*`. Afterward, remind the user to **Reload Window / Restart Antigravity** to activate `Orbit Hub`, `Orbit Skills`, `Orbit Preview`, and optional `Orbit Admin`.)*

### 2. Zero-Flag Local / Offline Install (Zero `git` Required)

Extract a release bundle or clone the repository and run with **zero flags** (defaults to Layer 1 Core + Government Pack):

**macOS / Linux:**
```bash
bash scripts/install-orbit-kit.sh
```

**Windows PowerShell:**
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-orbit-kit.ps1
```

Optional presets and Layer 3 agency branding:
- Full evaluation (Gov + Higher-Ed + Orbit Admin): `bash scripts/install-orbit-kit.sh --profile full` (or `-Profile full` on Windows)
- Higher-Ed campus: `bash scripts/install-orbit-kit.sh --profile higher-ed`
- Apply an agency brand/policy config: add `--config layer3-configs/examples/state-dot.agency-config.json` (or `-ConfigPath ...` on Windows)
- Internal agency HTTPS mirror: add `--base-url <https-mirror-url>`

### 3. 1-Command Clean Uninstall

Removes **only** `orbit-*` plugins while preserving personal skills, unrelated plugin suites, and workspace memory:

```bash
bash scripts/uninstall-orbit-kit.sh
```
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-orbit-kit.ps1
```

---

## Why Organizations Adopt Orbit Kit

Most public sector AI pilots stall between raw desktop chat tools and enterprise IT guardrails: staff spend weeks learning prompt engineering from scratch, prototypes stall on local laptops, and IT teams lack a safe way to enforce brand policy, review shared skills, or monitor usage. Orbit Kit closes that gap out of the box:

- **Immediate Day-1 Mission Value (55 Public-Sector & Higher-Ed Skills):** Staff get one-click playbooks for high-value daily work - FOIA & public-records search/redaction (`/ob-foia-expert`, `/ob-public-records-redaction`), deterministic 4-tab audited budget workbooks (`/ob-sheets-pro`), serverless interactive executive dashboards & 16:9 slide decks (`/ob-dashboard`, `/ob-slides`, `/ob-doc-design`), Replit/Lovable/Bolt prototype rescue into IAP-protected Cloud Run (`/ob-port-prototype`), procurement/contract reviews (`/ob-legal-procurement`), and higher-ed NSF/NIH grant & WCAG 2.1 AA syllabus checks (`/ob-grant-proposal-check`, `/ob-syllabus-accessibility`).
- **Built for Locked-Down Corporate & State Laptops:** Zero `/tmp` or `%TEMP%` writes, zero git or local web servers required for deliverables, fail-closed SHA-256 verification over HTTPS 443, and full offline fallback when enterprise connectors are not yet enabled.
- **Zero-Fork Multi-Agency Branding (`Layer 3`):** One shared codebase serves every state department, municipality, or university campus. IT teams push a single declarative `agency-config.json` via Intune, GPO, or Jamf to set agency name, validated `#RRGGBB` colors, allowed GCP project IDs, compliance regimes, and pinned release tags without maintaining custom forks.
- **Built-In Enablement That Scales Adoption:** A guided 10-step **Quick Adoption Checklist**, an isolated local Markdown memory workspace (action items, initiatives, stakeholder check-ins), and a display-only **M-W-F Skill Drop** banner help non-technical staff build repeatable habits in minutes.
- **One-Pane IT Governance & Live Telemetry:** A separately scoped privileged **Orbit Admin** panel gives IT leads read-only BigQuery usage telemetry, 5 live GCP project health dashboards, a zero-code 5-step configuration wizard, and a gated Cloud Run + IAP skill-approval pipeline that blocks insecure patterns (`roles/owner`, `--allow-unauthenticated`, unsafe DOM sinks, hardcoded secrets) before human review.

---

## Visual Tour

### 1. Orbit Hub - Branded Daily Launchpad & Adoption Checklist
Staff open one calm workspace combining natural-language prompts (`Ask Clawy` + voice `Live`), a 10-step Quick Adoption Checklist, display-only M-W-F skill drops, local Markdown action-item tracking, and visual 1-click starter cards.

![Orbit Hub Daily Launchpad](docs/screenshots/orbit-hub.png)

### 2. Orbit Skills - 55 Curated Skills Organized by Layer
Browse, search, enable, or disable all 55 built-in skills across Layer 1 Core (34), Layer 2 Domain Packs (12), IT Admin (9), plus IT-approved agency skills and personal skills - alongside a direct link to the official `google-cloud-developer` Marketplace plugin.

![Orbit Skills Catalog](docs/screenshots/orbit-skills.png)

### 3. Orbit Admin - Live BigQuery Telemetry & Project Health Dashboards
IT Admins inspect read-only parameterized BigQuery telemetry (`1 GB` `maximumBytesBilled` cost cap), daily LLM span trends, model mix, prompt cache hit rate, seat activation funnels, and Cloud Run/IAM posture in one governed view.

![Orbit Admin Live Telemetry Dashboards](docs/screenshots/orbit-admin-dashboards.png)

### 4. Orbit Admin - Zero-Code Layer 3 Configurations Wizard
Configure agency display name, short prefix, email domain, timezone, validated brand colors, GCP guardrails, packs, and skill-sharing repositories in 5 guided steps - with starter templates for **State DOT**, **State University**, and **Municipal City**, then export ready for Intune, GPO, or Jamf MDM.

![Orbit Admin Configurations Wizard](docs/screenshots/orbit-admin-configurations.png)

### 5. Tier B Agency Skill Hub - Automated Security Pre-Screen (Optional Wave 3)
When agencies enable the optional Zone 2 Cloud Run + IAP Skill Hub, every builder-submitted `SKILL.md` passes synchronous static security checks (`SEC-001`..`SEC-011`) before entering the IT Admin approval queue, catching primitive IAM roles, unauthenticated flags, secrets, and unsafe DOM sinks automatically.

![Tier B Agency Skill Hub Static Security Pre-Screen](docs/screenshots/orbit-tier-b-prescreen.jpg)

---

## Modular Three-Tier Bundles

| Bundle (`dist/`) | Tier | Plugins | Skills | Sidecar UI |
| :--- | :--- | :--- | :---: | :--- |
| `orbit-layer1-core.zip` | Layer 1 Core (required) | `orbit-hub`, `orbit-onboarding`, `orbit-design`, `orbit-cloud`, `orbit-security`, `orbit-automations` | 34 | `Orbit Hub`, `Orbit Skills`, `Orbit Preview` |
| `orbit-pack-gov.zip` | Layer 2 Pack (default opt-in) | `orbit-pack-gov` | 10 | - |
| `orbit-pack-higher-ed.zip` | Layer 2 Pack (optional) | `orbit-pack-higher-ed` | 2 | - |
| `orbit-admin.zip` | Layer 2 IT Admin (privileged, opt-in) | `orbit-admin` | 9 | `Orbit Admin` |

### Four Independent Sync Planes
Orbit Kit separates lifecycle operations so IT teams can update each plane independently using a Two-Ring MDM Pilot-to-Fleet model:
1. **Core Kit & Packs (`orbit-vX.Y.Z`):** Incremental SHA-256 sync via `/ob-update` or weekly `/ob-refresh-automation` (preserves personal skills, `.disabled` toggles, and local memory).
2. **Agency Policy & Brand (`Layer 3`):** Single read-only `agency-config.json` pushed via Intune, GPO, or Jamf and read live on `Refresh`.
3. **Approved Agency Skills & M-W-F Bulletins:** Clicking `Refresh` in Orbit Hub or Orbit Skills pulls SHA-256 verified approved skills from an agency Git repo or HTTPS mirror into isolated `orbit-agency-skills/` (zero `gcloud` or git on staff laptops).
4. **Tier B Agency Hub Container:** In-place dry-run Cloud Run upgrades (`tier-b-agency-hub/deploy/upgrade-hub.sh`) with GCS durable state preservation and 1-line revision rollback.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for precedence rules, sidecar contracts, and security invariants, and [docs/ROADMAP.md](docs/ROADMAP.md) for phased rollout waves.

---

## Build & Verify Locally

```bash
node scripts/build-release.mjs
node scripts/verify-gates.mjs
node --test tier-b-agency-hub/test/hub.test.mjs
```

No Google Cloud authentication is required to build, verify all 12 automated release gates, or run the local loopback Hub tests.

## Official Documentation References

- Antigravity Desktop Enterprise: https://antigravity.google/docs/enterprise
- Antigravity Desktop Download: https://antigravity.google/download/
- Antigravity Slash Commands (`/grill-me`, `/plan`, `/learn`): https://antigravity.google/docs/slash-commands/
- Google Cloud CLI (`gcloud`) Install Guide: https://cloud.google.com/sdk/docs/install
- Google Cloud Developer Skills Plugin: https://github.com/google/skills/tree/main/plugins/cloud/google-cloud-developer
- Gemini Cookbook: https://github.com/google-gemini/cookbook
