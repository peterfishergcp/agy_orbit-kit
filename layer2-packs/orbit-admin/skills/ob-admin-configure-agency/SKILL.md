---
name: ob-admin-configure-agency
description: Interactive step-by-step IT Admin interview wizard that walks through every Layer 3 agency-config.json field one plain-English question at a time (organization identity, brand hex colors, Google Cloud project/region/least-privilege deployer group, vertical packs, admin-approved skill sharing Git repo or Tier B Hub, M-W-F bulletin feed, and spend/model guardrails), validates all inputs, outputs a clean agency-config.json, and generates exact Intune, GPO, or Jamf rollout instructions. Trigger on /ob-admin-configure-agency, "configure agency-config.json", "set up orbit config", "set up skill sharing git repo", or "walk me through orbit admin configuration". Don't use for pasting raw secrets, API keys, or service-account private keys into chat.
---

# Guided Layer 3 `agency-config.json` Setup Wizard (`/ob-admin-configure-agency`)

Walk an agency IT Admin through defining their single declarative **Layer 3** policy file (`agency-config.json`) in plain English - zero manual JSON guesswork required.

## Interview Flow (Ask 1-2 Focused Questions at a Time)
1. **Organization & Identity (`org`):**
   - Agency display name (shown in the subtitle of **Orbit Hub**, **Orbit Skills**, and **Orbit Preview** - e.g. `State Department of Transportation`).
   - Short sidebar/header prefix, 2-16 characters (e.g. `StateDOT`, `StateU`, `Orbit`).
   - Primary email domain, IANA timezone (e.g. `America/New_York`), and internal AI helpdesk email.
2. **Agency Brand Palette (`brand`):**
   - Primary, gold/highlight, rust/alert, and neutral surface `#RRGGBB` hex colors (or offer Civic defaults: `#053254`, `#D5A245`, `#C1452C`, `#F4F6F8`).
3. **Google Cloud & Least-Privilege Defaults (`gcp`):**
   - Default GCP project ID (optional during Tier A pilots) and any additional `allowedProjects` (must match `^[a-z][a-z0-9-]{4,28}[a-z0-9]$`).
   - Preferred region (e.g. `us-east4`), access mode (`iap` recommended or `internal-only`).
   - Authorized deployer Google/Entra-synced group email (`group:antigravity-deployers@agency.example.gov` - never individual owner grants).
   - Pre-provisioned dedicated runtime service account (`orbitapp-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com` - never the default compute SA; `createServiceAccountIfMissing` is always locked to `false`).
   - Applicable compliance frameworks (`FedRAMP-Moderate`, `FedRAMP-High`, `CJIS`, `HIPAA`, `FERPA`, `IRS-1075`, `StateRAMP`, `SOC2`).
4. **Packs & Pinned Release (`packs`):**
   - Optional Layer 2 packs to include: `orbit-pack-gov` (government services), `orbit-pack-higher-ed` (grants & syllabus accessibility), `orbit-pack-deepmind-science` (Deep Mind Science: 40 genomics, structural biology, clinical/regulatory, literature, and epigraphy skills).
   - Confirm privileged `orbit-admin` stays limited to IT Admin workstations only (`adminEnabled: false` in the end-user policy).
   - Pinned release tag (default `orbit-v1.6.0`).
5. **Admin-Approved Skill Sharing (`skillSharing` & `enterpriseHub`):**
   - `local-export`: export scrubbed `SKILL.md` files locally to `~/.gemini/antigravity/plugin_data/orbit-kit/exports/` for ticket or peer review.
   - `git-repo` (Tier A central repo): specify target GitHub repository (`owner/repo`), default branch (e.g. `main`), directory path (e.g. `approved-skills`), and optional HTTPS submission/PR URL. Remind the admin to enable branch protection requiring IT Admin review on PR merges.
   - `tier-b-hub` (Wave 3 Cloud Run + IAP): specify `enterpriseHub.hubBaseUrl` (HTTPS only) so non-GitHub staff submit through the authenticated web app with automated pre-screening and approval queue.
   - Confirm `requireAdminApproval` stays locked to `true`.
6. **Bulletins & Guardrails (`bulletins` & `guardrails`):**
   - Keep display-only M-W-F enablement bulletins bundled offline, or supply a read-only agency HTTPS `feedUrl` (zero executable prompt fields allowed).
   - Confirm `allow3pModels` (defaults `false`), monthly cloud baseline floor (`monthlyCloudFloorUsd`), per-user soft cap (`perUserSoftCapUsd`), and `requireDryRunConfirm: true`.

## Output & Delivery
1. Print the complete, validated `schemaVersion: "1.0"` `agency-config.json` block with zero secrets or unknown keys.
2. Offer either:
   - Saving locally to `~/.gemini/config/agency-config.json` (only after explicit admin confirmation), or
   - Distributing read-only to all laptops via the bundled MDM templates (`mdm-templates/windows-intune/Deploy-AgencyConfig.ps1`, `mdm-templates/windows-gpo/README.md`, or `mdm-templates/macos-jamf/deploy-agency-config.sh`), citing the exact target path:
     - **Windows:** `C:\ProgramData\Google\Antigravity\agency-config.json`
     - **macOS:** `/Library/Application Support/Google/Antigravity/agency-config.json`
     - **Linux:** `/etc/antigravity/agency-config.json`
