/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/* Pure-DOM 5-Step Guided Layer 3 Configuration Wizard for Orbit Admin */
(function () {
  'use strict';

  const UI = window.OrbitUI;
  const { el } = UI;

  const STEPS = [
    { id: 0, label: '1. Organization & Brand' },
    { id: 1, label: '2. Cloud & Guardrails' },
    { id: 2, label: '3. Packs & Bulletins' },
    { id: 3, label: '4. Skill Sharing & Git Repo' },
    { id: 4, label: '5. Review & MDM Export' },
  ];

  const FRAMEWORKS = ['FedRAMP-Moderate', 'FedRAMP-High', 'CJIS', 'HIPAA', 'FERPA', 'IRS-1075', 'StateRAMP', 'SOC2'];
  const PACK_OPTIONS = [
    { id: 'orbit-pack-gov', label: 'Government Services Pack (11 skills)', desc: 'FOIA discovery & redaction, 2 CFR Part 200 expense checks, procurement/RFP review, policy audits, plain-language notices, and clean-room token simulation.' },
    { id: 'orbit-pack-higher-ed', label: 'Higher Education Pack (2 skills)', desc: 'NSF/NIH grant proposal compliance checks and WCAG 2.1 AA / ADA Title II syllabus accessibility audits.' },
  ];

  const PRESETS = {
    default: {
      org: { id: 'public-sector-default', displayName: 'Public Sector Agency', shortPrefix: 'Orbit', domain: 'agency.example.gov', timezone: 'America/New_York', supportContact: 'ai-helpdesk@agency.example.gov' },
      brand: { primaryHex: '#053254', goldHex: '#D5A245', rustHex: '#C1452C', surfaceHex: '#F4F6F8', accentLabel: 'Civic Standard' },
      packs: { verticalPacks: ['orbit-pack-gov'] },
      frameworks: ['FedRAMP-Moderate'],
    },
    dot: {
      org: { id: 'state-dot', displayName: 'State Department of Transportation', shortPrefix: 'StateDOT', domain: 'dot.state.example.gov', timezone: 'America/New_York', supportContact: 'it-ai@dot.state.example.gov' },
      brand: { primaryHex: '#0B3D60', goldHex: '#E0A82E', rustHex: '#B84A27', surfaceHex: '#F4F6F8', accentLabel: 'DOT Standard' },
      packs: { verticalPacks: ['orbit-pack-gov'] },
      frameworks: ['FedRAMP-Moderate', 'StateRAMP'],
    },
    university: {
      org: { id: 'state-university', displayName: 'State University System', shortPrefix: 'StateU', domain: 'stateu.example.edu', timezone: 'America/Chicago', supportContact: 'academic-ai@stateu.example.edu' },
      brand: { primaryHex: '#1F4E3D', goldHex: '#D4A843', rustHex: '#9E3A26', surfaceHex: '#F5F7F6', accentLabel: 'Campus Edition' },
      packs: { verticalPacks: ['orbit-pack-higher-ed'] },
      frameworks: ['FERPA', 'HIPAA'],
    },
    city: {
      org: { id: 'metro-city', displayName: 'City of Metro Services', shortPrefix: 'MetroCity', domain: 'metrocity.example.gov', timezone: 'America/Los_Angeles', supportContact: 'innovation@metrocity.example.gov' },
      brand: { primaryHex: '#1B365D', goldHex: '#C99700', rustHex: '#B03A2E', surfaceHex: '#F4F6F9', accentLabel: 'Municipal Standard' },
      packs: { verticalPacks: ['orbit-pack-gov'] },
      frameworks: ['FedRAMP-Moderate', 'CJIS'],
    },
  };

  let stepIdx = 0;
  let advancedMode = false;
  let draft = null;
  let advancedText = '';
  let lastSourceHash = '';

  function cloneConfig(cfg) {
    const c = cfg || {};
    return {
      schemaVersion: '1.0',
      org: Object.assign({ id: 'public-sector-default', displayName: 'Public Sector Agency', shortPrefix: 'Orbit', domain: 'agency.example.gov', timezone: 'America/New_York', supportContact: 'ai-helpdesk@agency.example.gov' }, c.org || {}),
      brand: Object.assign({ primaryHex: '#053254', goldHex: '#D5A245', rustHex: '#C1452C', surfaceHex: '#F4F6F8', accentLabel: 'Civic Standard' }, c.brand || {}),
      gcp: Object.assign(
        { defaultProjectId: '', allowedProjects: [], region: 'us-east4', accessMode: 'iap', authorizedPrincipal: 'group:antigravity-deployers@agency.example.gov', runtimeServiceAccount: 'orbitapp-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com', createServiceAccountIfMissing: false, complianceFrameworks: ['FedRAMP-Moderate'] },
        c.gcp || {},
        {
          createServiceAccountIfMissing: false,
          allowedProjects: Array.isArray(c.gcp && c.gcp.allowedProjects) ? [...c.gcp.allowedProjects] : [],
          complianceFrameworks: Array.isArray(c.gcp && c.gcp.complianceFrameworks) ? [...c.gcp.complianceFrameworks] : ['FedRAMP-Moderate'],
        }
      ),
      packs: Object.assign(
        { releaseTag: 'orbit-v1.5.2', upstreamRepo: 'peterfishergcp/agy_orbit-kit', releaseBaseUrl: '', verticalPacks: ['orbit-pack-gov'], adminEnabled: false, recommendedCompanionPlugins: ['google-cloud-developer'] },
        c.packs || {},
        {
          verticalPacks: Array.isArray(c.packs && c.packs.verticalPacks) ? [...c.packs.verticalPacks] : ['orbit-pack-gov'],
          recommendedCompanionPlugins: Array.isArray(c.packs && c.packs.recommendedCompanionPlugins) ? [...c.packs.recommendedCompanionPlugins] : ['google-cloud-developer'],
        }
      ),
      bulletins: Object.assign({ enabled: true, cadence: 'MWF', feedUrl: '' }, c.bulletins || {}),
      skillSharing: Object.assign({ mode: 'local-export', requireAdminApproval: true, gitRepo: '', gitBranch: 'main', skillsPath: 'approved-skills', submissionUrl: '' }, c.skillSharing || {}, { requireAdminApproval: true }),
      enterpriseHub: Object.assign({ enabled: false, hubBaseUrl: '', callerServiceAccount: '', catalogMirrorUrl: '', groundingDatastores: [] }, c.enterpriseHub || {}),
      guardrails: Object.assign({ allow3pModels: false, monthlyCloudFloorUsd: 1500, perUserSoftCapUsd: 30, requireDryRunConfirm: true, spendCapStatusUrl: '' }, c.guardrails || {}),
    };
  }

  function ensureDraft(serverCfg) {
    const h = JSON.stringify(serverCfg || {});
    if (!draft || h !== lastSourceHash) {
      draft = cloneConfig(serverCfg);
      advancedText = JSON.stringify(draft, null, 2);
      lastSourceHash = h;
    }
  }

  function field(label, help, control) {
    return el('div', { className: 'wiz-field' }, [
      el('label', { className: 'wiz-label', text: label }),
      control,
      help ? el('span', { className: 'wiz-help', text: help }) : null,
    ]);
  }

  function textInput(val, placeholder, onChange) {
    const inp = el('input', { className: 'input', type: 'text', placeholder: placeholder || '', value: val || '' });
    inp.value = val || '';
    inp.addEventListener('input', (ev) => onChange(ev.target.value));
    return inp;
  }

  function colorField(label, help, hexVal, onChange) {
    const safeHex = /^#[0-9a-fA-F]{6}$/.test(hexVal || '') ? hexVal : '#053254';
    const txt = textInput(safeHex, '#053254', (v) => {
      onChange(v.trim());
      if (/^#[0-9a-fA-F]{6}$/.test(v.trim())) picker.value = v.trim();
    });
    const picker = el('input', { className: 'wiz-color', type: 'color', value: safeHex });
    picker.value = safeHex;
    picker.addEventListener('input', (ev) => {
      txt.value = ev.target.value.toUpperCase();
      onChange(ev.target.value.toUpperCase());
    });
    return field(label, help, el('div', { className: 'wiz-color-row' }, [picker, txt]));
  }

  function downloadConfigJson(obj) {
    try {
      const blob = new Blob([JSON.stringify(obj, null, 2) + '\n'], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: 'agency-config.json' });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      UI.showToast('Downloaded agency-config.json for Intune / GPO / Jamf rollout.');
    } catch {
      UI.showToast('Copy the JSON block below to save agency-config.json.');
    }
  }

  function renderStepBody(rerender, onSave, agencyMeta) {
    if (stepIdx === 0) {
      return el('div', null, [
        el('div', { className: 'wiz-presets' }, [
          el('span', { className: 'muted', text: 'Quick starter template:' }),
          ...Object.entries({ default: 'Neutral Default', dot: 'State DOT', university: 'State University', city: 'Municipal City' }).map(([k, lbl]) =>
            el('button', {
              type: 'button',
              className: 'btn',
              text: lbl,
              onClick: () => {
                const p = PRESETS[k];
                draft.org = Object.assign({}, draft.org, p.org);
                draft.brand = Object.assign({}, draft.brand, p.brand);
                draft.packs.verticalPacks = [...p.packs.verticalPacks];
                draft.gcp.complianceFrameworks = [...p.frameworks];
                UI.showToast('Loaded ' + lbl + ' template - customize any field below.');
                rerender();
              },
            })
          ),
        ]),
        el('div', { className: 'wiz-grid' }, [
          field('Agency Display Name', 'Shown as the subtitle on Orbit Hub, Orbit Skills, and Orbit Preview.', textInput(draft.org.displayName, 'State Department of Transportation', (v) => { draft.org.displayName = v; })),
          field('Short Prefix (2-16 chars)', 'Replaces "Orbit" in panel headers (e.g. StateDOT Hub, StateU Skills).', textInput(draft.org.shortPrefix, 'Orbit', (v) => { draft.org.shortPrefix = v; })),
          field('Organization ID (slug)', 'Lowercase hyphenated identifier used in config audits.', textInput(draft.org.id, 'state-dot', (v) => { draft.org.id = v.toLowerCase(); })),
          field('Primary Email Domain', 'Your staff domain (e.g. dot.state.gov).', textInput(draft.org.domain, 'agency.example.gov', (v) => { draft.org.domain = v.toLowerCase(); })),
          field('IANA Timezone', 'Default timezone for briefs and weekly refresh automations.', textInput(draft.org.timezone, 'America/New_York', (v) => { draft.org.timezone = v; })),
          field('AI Helpdesk / Support Contact', 'Shown to staff when asking for access or approvals.', textInput(draft.org.supportContact, 'ai-helpdesk@agency.example.gov', (v) => { draft.org.supportContact = v; })),
        ]),
        el('div', { className: 'wiz-grid' }, [
          colorField('Primary Brand Hex', 'Top accent border and primary highlights (#RRGGBB).', draft.brand.primaryHex, (v) => { draft.brand.primaryHex = v; }),
          colorField('Gold Accent Hex', 'M-W-F banner accent stripe and NEW/badge highlights.', draft.brand.goldHex, (v) => { draft.brand.goldHex = v; }),
          colorField('Alert / Rust Hex', 'Used for destructive or stale-item badges.', draft.brand.rustHex, (v) => { draft.brand.rustHex = v; }),
        ]),
      ]);
    }

    if (stepIdx === 1) {
      const accessSel = el('select', { className: 'select' }, [
        el('option', { value: 'iap', text: 'iap - Identity-Aware Proxy (Recommended)' }),
        el('option', { value: 'internal-only', text: 'internal-only - Private VPC Ingress Only' }),
      ]);
      accessSel.value = draft.gcp.accessMode || 'iap';
      accessSel.addEventListener('change', (ev) => { draft.gcp.accessMode = ev.target.value; });

      const fwChips = FRAMEWORKS.map((fw) => {
        const on = draft.gcp.complianceFrameworks.includes(fw);
        return el('button', {
          type: 'button',
          className: 'btn' + (on ? ' btn-primary' : ''),
          text: (on ? '\u2713 ' : '') + fw,
          onClick: () => {
            draft.gcp.complianceFrameworks = on
              ? draft.gcp.complianceFrameworks.filter((x) => x !== fw)
              : [...draft.gcp.complianceFrameworks, fw];
            rerender();
          },
        });
      });

      return el('div', null, [
        el('div', { className: 'wiz-grid' }, [
          field('Default GCP Project ID', 'Optional for local-only pilots. Pre-selected in Orbit Admin and Vertex Live.', textInput(draft.gcp.defaultProjectId, 'agency-ai-sandbox-01', (v) => { draft.gcp.defaultProjectId = v.trim(); })),
          field('Allowed Projects (comma-separated)', 'Populates the Orbit Admin project dropdown and read-only telemetry scope.', textInput(draft.gcp.allowedProjects.join(', '), 'agency-ai-sandbox-01, agency-ai-prod-01', (v) => {
            draft.gcp.allowedProjects = v.split(',').map((s) => s.trim()).filter(Boolean);
          })),
          field('Default GCP Region', 'Region for Cloud Run, BigQuery, and Artifact Registry (e.g. us-east4).', textInput(draft.gcp.region, 'us-east4', (v) => { draft.gcp.region = v.trim(); })),
          field('Cloud Run Access Mode', 'Never public unauthenticated; defaults to Google IAP.', accessSel),
          field('Authorized Deployer Principal', 'Entra-synced Google Group (never individual Owner grants).', textInput(draft.gcp.authorizedPrincipal, 'group:antigravity-deployers@agency.example.gov', (v) => { draft.gcp.authorizedPrincipal = v.trim(); })),
          field('Pre-Provisioned Runtime SA', 'Dedicated least-privilege runtime SA (never the default compute SA). createServiceAccountIfMissing stays locked false.', textInput(draft.gcp.runtimeServiceAccount, 'orbitapp-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com', (v) => { draft.gcp.runtimeServiceAccount = v.trim(); })),
          field('OAuth 2.0 Desktop Client ID (Zero-gcloud Sign-In)', 'Optional agency Google Cloud OAuth 2.0 Desktop Client ID for 1-click browser sign-in inside Orbit Admin (zero gcloud / Python SSL issues). Never put client secrets here; use env ORBIT_ADMIN_OAUTH_CLIENT_SECRET or a chmod 600 file at ~/.gemini/config/.orbit-admin-oauth-secret if your client requires one.', textInput(draft.gcp.oauthClientId || '', '123456789012-example.apps.googleusercontent.com', (v) => { draft.gcp.oauthClientId = v.trim(); })),
          field('Workforce Identity Provider (Optional WIF)', 'Optional locations/global/workforcePools/<pool>/providers/<provider> resource for WIF OIDC -> STS authentication.', textInput(draft.gcp.wifProvider || '', 'locations/global/workforcePools/agency-pool/providers/entra-oidc', (v) => { draft.gcp.wifProvider = v.trim(); })),
        ]),
        field('Compliance Frameworks', 'Select every regime that applies to agency playbooks and audits.', el('div', { className: 'chip-row' }, fwChips)),
      ]);
    }

    if (stepIdx === 2) {
      const cadSel = el('select', { className: 'select' }, [
        el('option', { value: 'MWF', text: 'MWF - Monday / Wednesday / Friday drops' }),
        el('option', { value: 'WEEKLY', text: 'WEEKLY - Once per week' }),
        el('option', { value: 'MANUAL', text: 'MANUAL - Check only on demand' }),
      ]);
      cadSel.value = draft.bulletins.cadence || 'MWF';
      cadSel.addEventListener('change', (ev) => { draft.bulletins.cadence = ev.target.value; });

      const packChecks = PACK_OPTIONS.map((pk) => {
        const on = draft.packs.verticalPacks.includes(pk.id);
        return el('label', { className: 'wiz-check-card' }, [
          el('input', {
            type: 'checkbox',
            checked: on,
            onChange: () => {
              draft.packs.verticalPacks = on
                ? draft.packs.verticalPacks.filter((x) => x !== pk.id)
                : [...draft.packs.verticalPacks, pk.id];
              rerender();
            },
          }),
          el('div', null, [
            el('strong', { text: pk.label }),
            el('div', { className: 'wiz-help', text: pk.desc }),
          ]),
        ]);
      });

      return el('div', null, [
        field('Optional Layer 2 Vertical Packs', 'Layer 1 Core (35 builder skills) is always included.', el('div', { className: 'wiz-stack' }, packChecks)),
        el('div', { className: 'wiz-grid' }, [
          field('Pinned Release Tag (Pilot / Fleet Ring)', 'Bump this tag in MDM (e.g. Pilot ring first -> Fleet) to upgrade laptops cleanly.', textInput(draft.packs.releaseTag, 'orbit-v1.5.2', (v) => { draft.packs.releaseTag = v.trim(); })),
          field('Upstream Orbit Kit Repo (owner/repo)', 'Default upstream GitHub repo for /ob-update SHA-256 sync (e.g. peterfishergcp/agy_orbit-kit).', textInput(draft.packs.upstreamRepo, 'peterfishergcp/agy_orbit-kit', (v) => { draft.packs.upstreamRepo = v.trim(); })),
          field('Optional Internal Release Mirror URL (HTTPS)', 'Overrides raw.githubusercontent.com for firewalled agencies mirroring tagged releases internally.', textInput(draft.packs.releaseBaseUrl, 'https://artifacts.agency.example.gov/orbit-kit/orbit-v1.5.2', (v) => { draft.packs.releaseBaseUrl = v.trim(); })),
          field('Bulletin Cadence', 'Display-only tips shown in Orbit Hub (zero executable remote prompts).', cadSel),
          field('Optional Bulletin HTTPS Feed URL', 'Leave blank to use mirror mwf-bulletin.json or bundled offline M-W-F schedule.', textInput(draft.bulletins.feedUrl, 'https://raw.githubusercontent.com/.../mwf-bulletin.json', (v) => { draft.bulletins.feedUrl = v.trim(); })),
          field('Monthly Cloud Floor ($ USD)', 'Used by the Orbit Admin Tokenomics estimator.', textInput(String(draft.guardrails.monthlyCloudFloorUsd), '1500', (v) => { draft.guardrails.monthlyCloudFloorUsd = Math.max(0, Number(v) || 0); })),
          field('Optional Spend-Cap Status URL (HTTPS /me)', 'Read-only IAP endpoint for Orbit Hub Usage & Hygiene amber/red cap banners (leave blank if unused).', textInput(draft.guardrails.spendCapStatusUrl || '', 'https://spend-cap.agency.example.gov/me', (v) => { draft.guardrails.spendCapStatusUrl = v.trim(); })),
        ]),
        el('div', { className: 'wiz-stack' }, [
          el('label', { className: 'wiz-switch-row' }, [
            el('div', null, [
              el('strong', { text: 'Display-only M-W-F Enablement Bulletins' }),
              el('div', { className: 'wiz-help', text: 'Shows the dismissible Monday / Wednesday / Friday drop card inside Orbit Hub (zero executable remote prompts).' }),
            ]),
            el('input', {
              className: 'wiz-switch',
              type: 'checkbox',
              role: 'switch',
              checked: draft.bulletins.enabled !== false,
              onChange: (ev) => { draft.bulletins.enabled = Boolean(ev.target.checked); },
            }),
          ]),
          el('label', { className: 'wiz-switch-row' }, [
            el('div', null, [
              el('strong', { text: 'Allow opt-in third-party models (OFF by default)' }),
              el('div', { className: 'wiz-help', text: 'Mirrors your Feature Management model posture in agency-config.json. Leave OFF unless leadership approves separate PayGo billing outside pooled quota.' }),
            ]),
            el('input', {
              className: 'wiz-switch',
              type: 'checkbox',
              role: 'switch',
              checked: Boolean(draft.guardrails.allow3pModels),
              onChange: (ev) => { draft.guardrails.allow3pModels = Boolean(ev.target.checked); },
            }),
          ]),
          el('label', { className: 'wiz-switch-row' }, [
            el('div', null, [
              el('strong', { text: 'Require dry-run & rollback confirmation on Admin playbooks' }),
              el('div', { className: 'wiz-help', text: 'Prints exact sanitized commands and rollback steps before any mutating gcloud action.' }),
            ]),
            el('input', {
              className: 'wiz-switch',
              type: 'checkbox',
              role: 'switch',
              checked: draft.guardrails.requireDryRunConfirm !== false,
              onChange: (ev) => { draft.guardrails.requireDryRunConfirm = Boolean(ev.target.checked); },
            }),
          ]),
        ]),
      ]);
    }

    if (stepIdx === 3) {
      const modeSel = el('select', { className: 'select' }, [
        el('option', { value: 'local-export', text: 'Local Export (Tier A) - save SKILL.md to exports/ for ticket or peer review' }),
        el('option', { value: 'git-repo', text: 'Central Git Repository (Tier A) - PR workflow with Admin merge approval' }),
        el('option', { value: 'tier-b-hub', text: 'Tier B Agency Hub (Wave 3 Cloud Run + IAP) - web submission & approval queue' }),
      ]);
      modeSel.value = draft.skillSharing.mode || 'local-export';
      modeSel.addEventListener('change', (ev) => {
        draft.skillSharing.mode = ev.target.value;
        draft.enterpriseHub.enabled = ev.target.value === 'tier-b-hub';
        rerender();
      });

      const modeFields = [];
      if (draft.skillSharing.mode === 'git-repo') {
        modeFields.push(
          el('div', { className: 'wiz-grid' }, [
            field('Target GitHub Repository (owner/repo)', 'Central agency repo where staff submit approved skill pull requests (enable branch protection requiring IT review).', textInput(draft.skillSharing.gitRepo, 'your-agency/orbit-shared-skills', (v) => { draft.skillSharing.gitRepo = v.trim(); })),
            field('Target Branch', 'Protected default branch (typically main).', textInput(draft.skillSharing.gitBranch, 'main', (v) => { draft.skillSharing.gitBranch = v.trim(); })),
            field('Approved Skills Folder Path', 'Directory inside the repo holding reviewed SKILL.md bundles.', textInput(draft.skillSharing.skillsPath, 'approved-skills', (v) => { draft.skillSharing.skillsPath = v.trim(); })),
            field('Optional Custom PR / Intake HTTPS URL', 'Override if staff submit through a form, ticket queue, or internal Git host.', textInput(draft.skillSharing.submissionUrl, 'https://github.com/your-agency/orbit-shared-skills/pulls', (v) => { draft.skillSharing.submissionUrl = v.trim(); })),
          ])
        );
      } else if (draft.skillSharing.mode === 'tier-b-hub') {
        modeFields.push(
          el('div', { className: 'wiz-grid' }, [
            field('Tier B Agency Hub Base URL (HTTPS)', 'Cloud Run + IAP URL from tier-b-agency-hub/ deployment. No GitHub accounts needed for staff.', textInput(draft.enterpriseHub.hubBaseUrl, 'https://orbit-hub.agency.example.gov', (v) => { draft.enterpriseHub.hubBaseUrl = v.trim(); draft.enterpriseHub.enabled = Boolean(v.trim()); })),
            field('IAP Caller Service Account (1-Pane Admin)', 'Optional zero-privilege SA for keyless signJwt calls from Orbit Admin (e.g. orbitadmin-caller@YOUR_PROJECT_ID.iam.gserviceaccount.com).', textInput(draft.enterpriseHub.callerServiceAccount, 'orbitadmin-caller@YOUR_PROJECT_ID.iam.gserviceaccount.com', (v) => { draft.enterpriseHub.callerServiceAccount = v.trim().toLowerCase(); })),
            field('Read-Only Catalog & Bulletin Mirror URL (HTTPS)', 'Optional read-only Git raw URL or internal HTTPS mirror holding catalog.json, skills/, and mwf-bulletin.json so staff laptops pull approved skills on Refresh with zero gcloud.', textInput(draft.enterpriseHub.catalogMirrorUrl, 'https://raw.githubusercontent.com/your-agency/orbit-approved-skills/main', (v) => { draft.enterpriseHub.catalogMirrorUrl = v.trim(); })),
          ])
        );
      } else {
        modeFields.push(
          field('Optional Intake / Ticket Form HTTPS URL', 'Optional link shown inside Share Skill after exporting a pre-screened SKILL.md locally.', textInput(draft.skillSharing.submissionUrl, 'https://servicedesk.agency.example.gov/ai-skills', (v) => { draft.skillSharing.submissionUrl = v.trim(); }))
        );
      }

      return el('div', null, [
        el('div', { className: 'card-row', style: { marginBottom: '10px' } }, [
          el('span', { className: 'muted', text: 'Define where Orbit Hub -> Share Skill routes new skills after the local static security pre-screen passes.' }),
          el('span', { className: 'pill pill-ok', text: 'Admin Approval: Required (Locked)' }),
        ]),
        field('Skill Sharing Mode', 'Choose Tier A (no backend server) today and promote to Tier B anytime with zero plugin rewrite.', modeSel),
        ...modeFields,
      ]);
    }

    // Step 4: Review, Save & MDM Export
    return el('div', null, [
      el('p', {
        className: 'muted',
        text: agencyMeta && agencyMeta.managed
          ? 'An OS MDM-managed file currently overrides user-level edits on this workstation. Download agency-config.json below and push it through Intune, GPO, or Jamf.'
          : 'Save locally to ~/.gemini/config/agency-config.json for immediate testing, or download agency-config.json for organization-wide MDM deployment.',
      }),
      el('div', { className: 'header-actions', style: { marginBottom: '10px' } }, [
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          'data-cta': 'wizard-save-config',
          text: 'Validate & Save Local Config',
          onClick: () => onSave(draft),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'wizard-download-config',
          text: 'Download agency-config.json',
          onClick: () => downloadConfigJson(draft),
        }),
      ]),
      el('div', { className: 'wiz-mdm-paths muted' }, [
        el('div', null, [el('strong', { text: 'Windows (Intune / GPO): ' }), 'C:\\ProgramData\\Google\\Antigravity\\agency-config.json']),
        el('div', null, [el('strong', { text: 'macOS (Jamf): ' }), '/Library/Application Support/Google/Antigravity/agency-config.json']),
        el('div', null, [el('strong', { text: 'Linux: ' }), '/etc/antigravity/agency-config.json']),
      ]),
      el('pre', { className: 'code-view', text: JSON.stringify(draft, null, 2) }),
    ]);
  }

  function render({ state, brandInfo, rerender, onSave }) {
    const serverCfg = (state && state.agency && state.agency.config) || {};
    ensureDraft(serverCfg);

    const header = el('div', { className: 'card card-row' }, [
      el('div', null, [
        el('h3', { className: 'card-title', text: 'Layer 3 Agency Configuration (' + brandInfo.sourceLabel + ')' }),
        el('p', { className: 'muted', text: 'Single declarative agency-config.json controlling agency branding, GCP defaults, packs, and the admin-approved skill sharing repository - no plugin forks.' }),
      ]),
      el('div', { className: 'header-actions' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'config-chat-wizard',
          text: 'Guided Chat Interview \u2192',
          onClick: () => UI.dispatchPrompt('/ob-admin-configure-agency Walk me step-by-step through setting up my agency-config.json (branding, GCP project & deployer group, vertical packs, and admin-approved skill sharing Git repo). Ask 1-2 plain-English questions at a time.', 'Configure Agency'),
        }),
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'config-toggle-mode',
          text: advancedMode ? 'Switch to Guided Wizard' : 'Advanced JSON',
          onClick: () => {
            advancedMode = !advancedMode;
            if (advancedMode) advancedText = JSON.stringify(draft, null, 2);
            rerender();
          },
        }),
      ]),
    ]);

    if (advancedMode) {
      const ta = el('textarea', { className: 'textarea', style: { minHeight: '300px' } });
      ta.value = advancedText;
      ta.addEventListener('input', (ev) => { advancedText = ev.target.value; });
      return [
        header,
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: 'Raw agency-config.json Editor' }),
          el('p', { className: 'muted', text: 'Server sanitizes unknown keys, validates #RRGGBB colors and GCP project IDs, and keeps createServiceAccountIfMissing=false and requireAdminApproval=true.' }),
          ta,
          el('div', { className: 'header-actions', style: { marginTop: '10px' } }, [
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              'data-cta': 'save-agency-config',
              text: 'Validate & Save Local Config',
              onClick: () => {
                let parsed;
                try {
                  parsed = JSON.parse(advancedText);
                } catch {
                  UI.showToast('Malformed JSON.');
                  return;
                }
                onSave(parsed);
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn',
              text: 'Download JSON',
              onClick: () => {
                try {
                  downloadConfigJson(JSON.parse(advancedText));
                } catch {
                  UI.showToast('Fix JSON syntax before downloading.');
                }
              },
            }),
          ]),
        ]),
      ];
    }

    const stepper = el(
      'div',
      { className: 'chip-row' },
      STEPS.map((s) =>
        el('button', {
          type: 'button',
          className: 'btn' + (stepIdx === s.id ? ' btn-primary' : ''),
          text: s.label,
          onClick: () => {
            stepIdx = s.id;
            rerender();
          },
        })
      )
    );

    const footerNav = el('div', { className: 'card-row', style: { marginTop: '14px', paddingTop: '10px', borderTop: '1px solid var(--ob-border)' } }, [
      el('button', {
        type: 'button',
        className: 'btn',
        text: '\u2190 Back',
        onClick: () => {
          if (stepIdx > 0) {
            stepIdx--;
            rerender();
          }
        },
      }),
      el('span', { className: 'muted', text: 'Step ' + (stepIdx + 1) + ' of ' + STEPS.length }),
      stepIdx < STEPS.length - 1
        ? el('button', {
            type: 'button',
            className: 'btn btn-primary',
            text: 'Next \u2192',
            onClick: () => {
              stepIdx++;
              rerender();
            },
          })
        : el('button', {
            type: 'button',
            className: 'btn btn-primary',
            text: 'Validate & Save Local Config',
            onClick: () => onSave(draft),
          }),
    ]);

    return [
      header,
      el('div', { className: 'card' }, [
        stepper,
        renderStepBody(rerender, onSave, state.agency),
        footerNav,
      ]),
    ];
  }

  window.OrbitConfigWizard = { render };
})();
