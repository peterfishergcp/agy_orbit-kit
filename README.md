# Orbit Kit for Antigravity (`orbit-v1.6.1`)

> **Disclaimer:** Not an officially supported Google product. This is NOT an official Google product or officially supported Google software. This repository contains demo and reference code provided as-is, without warranty or support, and is not intended for production use. Review, test, and adapt it to your own security, compliance, and operational requirements before using any part of it. Provided under the [Apache License 2.0](LICENSE).

**Creator & Maintainer:** Peter Fisher ([github.com/peterfishergcp](https://github.com/peterfishergcp)) · **License:** [Apache-2.0](LICENSE) · **Security:** [SECURITY.md](SECURITY.md) · **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md) · **Watermark:** `PF-ORBIT-KIT`

**Orbit Kit** turns **Antigravity Desktop** into a branded, mission-ready, IT-governed AI workbench for public sector agencies, higher-education institutions, and scientific research teams in under 60 seconds - bundling **10 isolated plugins (`orbit-*`), 100 ready-to-run skills (`ob-*`, including 40 Google DeepMind Science Skills under `Deep Mind Science`), 4 zero-server sidecar panels, zero-code MDM branding & Antigravity GA MDM (`admin_settings.json`) builder, a bundled browser-only Cloud Run + IAP Admin Dashboards app (`/ob-admin-deploy-dashboards`), and an optional Zone 2 Cloud Run + IAP Agency Skill Hub**.

![Orbit Kit Three-Tier Reference Architecture](docs/screenshots/orbit-architecture-overview.png)

---

## Quick 1-Line Install (Paste into `+ New Conversation` in Antigravity)

Open **`+ New Conversation`** in Antigravity Desktop and paste the prompt that matches your organization. All Orbit Kit plugins install in complete isolation (`orbit-*` namespace, `ob-*` slash commands, and `~/.gemini/antigravity/plugin_data/orbit-kit/`) without affecting personal skills, memory, or any other installed plugins.

**State & Local Government** *(Core + Government Pack · 46 skills)*:
```text
Install Orbit Kit for Antigravity (Government Pack) from GitHub repo peterfishergcp/agy_orbit-kit
```

**Higher Education & Universities** *(Core + Higher-Ed Pack + State University starter branding · 37 skills)*:
```text
Install Orbit Kit for Antigravity (Higher-Ed Pack with the State University starter config) from GitHub repo peterfishergcp/agy_orbit-kit
```

**Deep Mind Science & Research Labs** *(Core + Deep Mind Science Pack · 75 skills)*:
```text
Install Orbit Kit for Antigravity (Deep Mind Science Pack) from GitHub repo peterfishergcp/agy_orbit-kit
```

**State Agency Branded Demo** *(Core + Government Pack + State DOT starter branding · 46 skills)*:
```text
Install Orbit Kit for Antigravity (Government Pack with the State DOT starter config) from GitHub repo peterfishergcp/agy_orbit-kit
```

**Municipal / City Government** *(Core + Government Pack + Municipal City starter branding · 46 skills)*:
```text
Install Orbit Kit for Antigravity (Government Pack with the Municipal City starter config) from GitHub repo peterfishergcp/agy_orbit-kit
```

**IT Administrators & Full Evaluation** *(Gov + Higher-Ed + Deep Mind Science + Privileged Orbit Admin · 100 skills)*:
```text
Install Orbit Kit for Antigravity (Full Profile with Gov, Higher-Ed, Deep Mind Science, and Orbit Admin) from GitHub repo peterfishergcp/agy_orbit-kit
```

**IT Administrators & Branded Full Evaluation** *(Gov + Higher-Ed + Deep Mind Science + Privileged Orbit Admin + State DOT starter branding · 100 skills)*:
```text
Install Orbit Kit for Antigravity (Full Profile with the State DOT starter config) from GitHub repo peterfishergcp/agy_orbit-kit
```

**Reinstall & Restart Orbit Kit / Orbit Admin** *(cleanly refreshes all Orbit plugins and restarts Orbit Admin, Hub, Skills, and Preview sidecars while keeping personal skills, disabled toggles, and memory. **Upgrading from an install older than `orbit-v1.3.1`:** reinstall once using this prompt because the pre-1.3.1 updater cannot sign in to private repos; from `orbit-v1.3.1` onward, `/ob-update` and `/ob-admin-update` sign in automatically)*:
```text
Reinstall Orbit Kit for Antigravity (Full Profile) and restart Orbit Admin from GitHub repo peterfishergcp/agy_orbit-kit
```

**Clean Uninstall** *(removes only `orbit-*` plugins and stops Orbit sidecars; preserves personal skills, memory, and unrelated suites)*:
```text
Uninstall Orbit Kit for Antigravity from GitHub repo peterfishergcp/agy_orbit-kit (keep my personal skills and memory)
```

**Wave 4 Cloud Sandbox Demo (macOS / Linux -> Antigravity `SSH Host`)** *(connects Antigravity Desktop 2.39+ over IAP + OS Login to an isolated private-IP Shielded VM with Ops Agent + `auditd` visibility and 60-minute idle auto-stop - bridging FedRAMP High / DoD IL4 / CJIS agencies until managed Gemini Agent accreditation)*:
```text
Deploy and connect the Wave 4 Governed Cloud Sandbox from GitHub repo peterfishergcp/agy_orbit-kit for my GCP project <YOUR_PROJECT_ID> (show dry-run first)
```
**Wake a parked Cloud Sandbox VM:** Because the sandbox auto-parks at `$0/hr` after 60 minutes of idle SSH time (or when stopped manually), wake it before reconnecting in Antigravity Desktop using any of these options:
- **Connector script (recommended - auto-starts the VM and waits for IAP SSH readiness):**
  ```bash
  bash wave4-cloud-sandbox/scripts/setup-mac-agy-ssh.sh --project <YOUR_PROJECT_ID> --zone us-east4-a --name orbit-cloud-sandbox --check
  ```
- **Orbit Admin UI:** Open **Orbit Admin -> Sandbox Fleet** and click **Wake VM**.
- **Direct `gcloud` CLI:** `gcloud compute instances start orbit-cloud-sandbox --project=<YOUR_PROJECT_ID> --zone=us-east4-a`

See [`wave4-cloud-sandbox/README.md`](wave4-cloud-sandbox/README.md) for the turnkey Mac connector (`wave4-cloud-sandbox/scripts/setup-mac-agy-ssh.sh`), fleet visibility SQL queries, and Tier 2 Cloud Workstations reference.

After installing, reinstalling, or uninstalling, **Reload Window or restart Antigravity Desktop** if sidebar panels do not refresh automatically.

<details>
<summary>For Antigravity agents &amp; IT MDM teams (pinned release execution &amp; SHA-256 verification)</summary>

- **No `agy` CLI required.** Always run the pinned installer from immutable release tag `orbit-v1.6.1` (staged strictly inside `~/.gemini/config/.orbit-kit-stage-dl`, zero `/tmp` or `%TEMP%` writes, fail-closed SHA-256 + Zip-Slip + Zip-Bomb verification, preserving existing `.disabled` skill toggles and automatically restarting running `orbit-*` sidecars including `Orbit Admin`).
- **Upgrading from installs older than `orbit-v1.3.1`:** Installs older than `1.3.1` must reinstall once because their bundled updater cannot sign in to private repositories. From `orbit-v1.3.1` onward, `/ob-update` and `/ob-admin-update` authenticate automatically via `GITHUB_TOKEN`, `GH_TOKEN`, or `gh auth token` (sent strictly to `https://raw.githubusercontent.com`).
- **Profile, reinstall &amp; starter-config mapping:**
  - Government Pack -> `--profile gov` (`-Profile gov`)
  - Higher-Ed Pack -> `--profile higher-ed` (`-Profile higher-ed`)
  - Deep Mind Science Pack -> `--profile science` (`-Profile science`)
  - Full Profile (Gov + Higher-Ed + Deep Mind Science + Orbit Admin) -> `--profile full` (`-Profile full`)
  - Reinstall &amp; restart sidecars (including `Orbit Admin`) -> append `--reinstall` (`-Reinstall`)
  - Starter Layer 3 configs in `layer3-configs/examples/` at tag `orbit-v1.6.1`: `state-dot.agency-config.json`, `state-university.agency-config.json`, `municipal-city.agency-config.json` (download to `$S/<file>` and pass `--config "$S/<file>"` or `-ConfigPath "$s\<file>"`).
- **macOS / Linux:** Download `scripts/install-orbit-kit.sh` from `peterfishergcp/agy_orbit-kit` at tag `orbit-v1.6.1` into `$HOME/.gemini/config/.orbit-kit-stage-dl`, run `bash "$S/install-orbit-kit.sh" --repo peterfishergcp/agy_orbit-kit --ref orbit-v1.6.1 <profile/reinstall/config flags>`, and remove `$S`.
- **Windows PowerShell:** Download `scripts/install-orbit-kit.ps1` from `peterfishergcp/agy_orbit-kit` at tag `orbit-v1.6.1` into `$env:USERPROFILE\.gemini\config\.orbit-kit-stage-dl`, run `powershell -NoProfile -ExecutionPolicy Bypass -File "$s\install-orbit-kit.ps1" -Repo peterfishergcp/agy_orbit-kit -Ref orbit-v1.6.1 <profile/reinstall/config flags>`, and remove `$s`.
- **Uninstall:** Download and run `scripts/uninstall-orbit-kit.sh` (macOS/Linux) or `scripts/uninstall-orbit-kit.ps1` (Windows) from tag `orbit-v1.6.1` (supports `--admin-only` / `-AdminOnly` to remove only `orbit-admin`).
- **Private repository download:** Fetch both the installer script and any starter config via `gh api "repos/peterfishergcp/agy_orbit-kit/contents/<path>?ref=orbit-v1.6.1" --jq '.content | @base64d'` (for example `scripts/install-orbit-kit.sh` and `layer3-configs/examples/state-dot.agency-config.json`), then run with `--repo peterfishergcp/agy_orbit-kit --ref orbit-v1.6.1 <profile/reinstall/config flags>`; the installer authenticates bundle downloads automatically via `gh auth token` / `GITHUB_TOKEN`.
- **Enterprise MDM deployment:** See `mdm-templates/` for Microsoft Intune, Windows GPO, and macOS Jamf Pro policies, plus `--base-url` for internal HTTPS mirrors.

</details>

---

## Why Organizations Adopt Orbit Kit

Most public sector AI pilots stall between raw desktop chat tools and enterprise IT guardrails: staff spend weeks learning prompt engineering from scratch, prototypes stall on local laptops, and IT teams lack a safe way to enforce brand policy, review shared skills, or monitor usage. Orbit Kit closes that gap out of the box:

- **Immediate Day-1 Mission Value (100 Public-Sector, Higher-Ed & Deep Mind Science Skills):** Staff get one-click playbooks for high-value daily work - meeting recording & Gemini Notes breakdown (`/ob-break-down-meeting`), FOIA & public-records search/redaction (`/ob-foia-expert`, `/ob-public-records-redaction`), clean-room Vertex AI token & cost simulation (`/ob-token-simulator`), deterministic 4-tab audited budget workbooks (`/ob-sheets-pro`), serverless interactive executive dashboards & 16:9 slide decks (`/ob-dashboard`, `/ob-slides`, `/ob-doc-design`), Replit/Lovable/Bolt prototype rescue into IAP-protected Cloud Run (`/ob-port-prototype`), procurement/contract reviews (`/ob-legal-procurement`), higher-ed NSF/NIH grant & WCAG 2.1 AA syllabus checks (`/ob-grant-proposal-check`, `/ob-syllabus-accessibility`), and 40 hardened Google DeepMind Science Skills under **Deep Mind Science** (AlphaFold, AlphaGenome, PubMed, ClinicalTrials, openFDA, ChEMBL, UniProt, Ensembl, ClinVar, and more).
- **Built for Locked-Down Corporate & State Laptops:** Zero `/tmp` or `%TEMP%` writes, zero git or local web servers required for deliverables, fail-closed SHA-256 verification over HTTPS 443, and full offline fallback when enterprise connectors are not yet enabled.
- **Zero-Fork Multi-Agency Branding (`Layer 3`):** One shared codebase serves every state department, municipality, or university campus. IT teams push a single declarative `agency-config.json` via Intune, GPO, or Jamf to set agency name, validated `#RRGGBB` colors, allowed GCP project IDs, compliance regimes, and pinned release tags without maintaining custom forks.
- **Built-In Enablement That Scales Adoption:** A guided 10-step **Quick Adoption Checklist**, an isolated local Markdown memory workspace (action items, initiatives, stakeholder check-ins), and a display-only **M-W-F Skill Drop** banner help non-technical staff build repeatable habits in minutes.
- **One-Pane IT Governance & Live Telemetry:** A separately scoped privileged **Orbit Admin** panel gives IT leads read-only BigQuery usage telemetry, 5 live GCP project health dashboards, a zero-code 5-step configuration wizard, and a gated Cloud Run + IAP skill-approval pipeline that blocks insecure patterns (`roles/owner`, `--allow-unauthenticated`, unsafe DOM sinks, hardcoded secrets) before human review.

---

## Visual Tour

### 1. Orbit Hub - Branded Daily Launchpad & Adoption Checklist
Staff open one calm workspace combining natural-language prompts (`Ask Clawy` + voice `Live`), a 10-step Quick Adoption Checklist, display-only M-W-F skill drops, local Markdown action-item tracking, and visual 1-click starter cards.

![Orbit Hub Daily Launchpad](docs/screenshots/orbit-hub.png)

### 2. Orbit Skills - 100 Curated Skills Organized by Layer
Browse, search, enable, or disable all 100 built-in skills across Layer 1 Core (35, including `/ob-break-down-meeting`), Layer 2 Domain Packs (53: 11 Gov Pack + 2 Higher-Ed + 40 **Deep Mind Science**), IT Admin (12, including `/ob-admin-deploy-dashboards`, `/ob-admin-mdm-policy`, and `/ob-admin-user-spend-caps`), plus IT-approved agency skills and personal skills - alongside a direct link to the official `google-cloud-developer` Marketplace plugin.

![Orbit Skills Catalog](docs/screenshots/orbit-skills.png)

### 3. Orbit Admin - Live BigQuery Telemetry & Project Health Dashboards
IT Admins inspect read-only parameterized BigQuery telemetry (`1 GB` `maximumBytesBilled` cost cap), daily LLM span trends, model mix, prompt cache hit rate, seat activation funnels, and Cloud Run/IAM posture in one governed view.

![Orbit Admin Live Telemetry Dashboards](docs/screenshots/orbit-admin-dashboards.png)

### 4. Orbit Admin - Zero-Code Layer 3 Configurations Wizard & Antigravity GA MDM (`admin_settings.json`) Builder
Configure agency display name, short prefix, email domain, timezone, validated brand colors, GCP guardrails, packs, and skill-sharing repositories in 5 guided steps - with starter templates for **State DOT**, **State University**, and **Municipal City**, alongside an export-only **Antigravity GA MDM (`admin_settings.json`)** builder with fail-closed schema validation, Metadata logging preservation guardrails, and copyable Jamf / Intune / GPO / Linux deploy & rollback commands.

![Orbit Admin Configurations Wizard](docs/screenshots/orbit-admin-configurations.png)

### 5. Tier B Agency Skill Hub - Automated Security Pre-Screen (Optional Wave 3)
When agencies enable the optional Zone 2 Cloud Run + IAP Skill Hub, every builder-submitted `SKILL.md` passes synchronous static security checks (`SEC-001`..`SEC-011`) before entering the IT Admin approval queue, catching primitive IAM roles, unauthenticated flags, secrets, and unsafe DOM sinks automatically.

![Tier B Agency Skill Hub Static Security Pre-Screen](docs/screenshots/orbit-tier-b-prescreen.jpg)

### 6. Wave 4 - Governed Cloud Sandbox (Zero-Local-Footprint Compliance Bridge)
Antigravity Desktop (v2.39+) connects over Identity-Aware Proxy (IAP) and OS Login IAM directly to a private-IP Shielded VM inside an agency's own VPC (`--no-address`, optional CMEK & AMD SEV Confidential Compute, GCP fiber backbone speed, Ops Agent + Linux `auditd` telemetry into Cloud Logging, and `$0/hr` automatic idle parking).

![Wave 4 Governed Cloud Sandbox Architecture](docs/screenshots/orbit-wave4-cloud-sandbox.png)

*Validated live on macOS Antigravity Desktop (`SSH: orbit-cloud-sandbox`) running Orbit Kit `orbit-v1.6.1` and StateDOT branding inside an isolated private-IP GCP VPC with zero agency files written to the laptop:*

![Live Antigravity Desktop connected to Wave 4 Cloud Sandbox](docs/screenshots/orbit-wave4-live-sandbox.jpg)

### 7. Orbit Admin - Wave 4 Sandbox Fleet Governance & Live Telemetry
IT Admins monitor every Wave 4 Cloud Sandbox across a project in one keyless GCP REST panel (`Orbit Admin -> Sandbox Fleet`): live running vs. parked burn rate, zero-trust compliance badges (`No Public IP`, `Shielded VM`, `OS Login`, `Least-Priv SA`, `CMEK`, `Auto-Stop Sched`), 24h Ops Agent CPU/memory/disk health, Compute Engine daily auto-stop schedules, IAP/OS Login access feeds, Cloud NAT top outbound destinations, decoded host `auditd`/auth/integrity streams, and 2-step gated **Wake VM / Park ($0/hr)** controls.

![Orbit Admin Wave 4 Sandbox Fleet Governance](docs/screenshots/orbit-admin-sandbox-fleet.png)

---

## Modular Three-Tier Bundles

| Bundle (`dist/`) | Tier | Plugins | Skills | Sidecar UI |
| :--- | :--- | :--- | :---: | :--- |
| `orbit-layer1-core.zip` | Layer 1 Core (required) | `orbit-hub`, `orbit-onboarding`, `orbit-design`, `orbit-cloud`, `orbit-security`, `orbit-automations` | 35 | `Orbit Hub`, `Orbit Skills`, `Orbit Preview` |
| `orbit-pack-gov.zip` | Layer 2 Pack (default opt-in) | `orbit-pack-gov` | 11 | - |
| `orbit-pack-higher-ed.zip` | Layer 2 Pack (optional) | `orbit-pack-higher-ed` | 2 | - |
| `orbit-pack-deepmind-science.zip` | Layer 2 Pack (optional) | `orbit-pack-deepmind-science` | 40 | - |
| `orbit-admin.zip` | Layer 2 IT Admin (privileged, opt-in) | `orbit-admin` | 12 | `Orbit Admin` |

### Four Independent Sync Planes
Orbit Kit separates lifecycle operations so IT teams can update each plane independently using a Two-Ring MDM Pilot-to-Fleet model:
1. **Core Kit & Packs (`orbit-vX.Y.Z`):** Incremental SHA-256 sync via `/ob-update` or weekly `/ob-refresh-automation` (preserves personal skills, `.disabled` toggles, and local memory).
2. **Agency Policy & Brand (`Layer 3`):** Single read-only `agency-config.json` pushed via Intune, GPO, or Jamf and read live on `Refresh`.
3. **Approved Agency Skills & M-W-F Bulletins:** Clicking `Refresh` in Orbit Hub or Orbit Skills pulls SHA-256 verified approved skills from an agency Git repo or HTTPS mirror into isolated `orbit-agency-skills/` (zero `gcloud` or git on staff laptops).
4. **Tier B Agency Hub Container:** In-place dry-run Cloud Run upgrades (`tier-b-agency-hub/deploy/upgrade-hub.sh`) with GCS durable state preservation and 1-line revision rollback.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for precedence rules, sidecar contracts, and security invariants, [docs/ROADMAP.md](docs/ROADMAP.md) for phased rollout waves, and [CONTRIBUTING.md](CONTRIBUTING.md) if you are modifying or contributing to the kit.

## Official Documentation References

- Antigravity Desktop Enterprise: https://antigravity.google/docs/enterprise
- Antigravity Desktop Download: https://antigravity.google/download/
- Antigravity Slash Commands (`/grill-me`, `/plan`, `/learn`): https://antigravity.google/docs/slash-commands/
- Google Cloud CLI (`gcloud`) Install Guide: https://cloud.google.com/sdk/docs/install
- Google Cloud Developer Skills Plugin: https://github.com/google/skills/tree/main/plugins/cloud/google-cloud-developer
- Google DeepMind Science Skills (Upstream Source for Deep Mind Science Pack): https://github.com/google-deepmind/science-skills
- Gemini Cookbook: https://github.com/google-gemini/cookbook
