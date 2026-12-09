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

(function () {
  'use strict';

  const UI = window.OrbitUI;
  const { el, svgEl } = UI;
  const PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
  const VALID_TABS = new Set(['admin', 'playbooks', 'dashboards', 'security', 'tokenomics', 'approvals', 'configurations', 'permissions']);
  const MODEL_COLORS = ['#1a73e8', '#d5a245', '#c1452c', '#10b981', '#8b5cf6', '#64748b'];
  const DASH_SUBTABS = [
    { id: 'adoption', label: 'Adoption & Rollout' },
    { id: 'devtools', label: 'Developer Tools & Metrics' },
    { id: 'spend', label: 'Usage & Spend' },
    { id: 'users', label: 'Managed Users' },
    { id: 'datastores', label: 'Data Stores' },
  ];
  const DRIFT_CONTROLS = [
    { control: 'No primitive roles (roles/owner, roles/editor) on deployer groups', baseline: 'Required' },
    { control: 'Dedicated runtime SA (zero default compute SA on Cloud Run)', baseline: 'Required' },
    { control: 'Zero user-managed service account JSON keys', baseline: 'Required' },
    { control: 'Cloud Run requires --no-allow-unauthenticated + IAP', baseline: 'Required' },
    { control: 'Secrets injected via Secret Manager (--set-secrets)', baseline: 'Required' },
    { control: 'Org Policies: allowedIngress & allowedPolicyMemberDomains', baseline: 'Required' },
  ];

  const HUB_CHECKS_KEY = 'orbit-deploy-hub-checks';
  const DEPLOY_HUB_STEPS = [
    {
      id: 'params',
      title: '1. Confirm project, region, runtime SA & admin emails',
      detail: 'Use a pre-provisioned least-privilege runtime SA (never *-compute@developer.gserviceaccount.com) with zero roles/owner or roles/editor grants.',
      actionLabel: 'Edit in Configurations',
      actionType: 'config',
    },
    {
      id: 'apis',
      title: '2. Verify required GCP APIs (read-only check first)',
      detail: 'Confirm run.googleapis.com, cloudbuild.googleapis.com, artifactregistry.googleapis.com, and iap.googleapis.com are enabled on the target project.',
      cmd: (ctx) =>
        'gcloud services list --enabled --project ' +
        ctx.project +
        ' --filter="config.name:(run|cloudbuild|artifactregistry|iap).googleapis.com"',
    },
    {
      id: 'iap',
      title: '3. Capture the IAP audience & optional keyless caller SA',
      detail: 'Record /projects/<PROJECT_NUMBER>/locations/<REGION>/services/orbit-agency-hub (direct Cloud Run IAP) and optionally create a zero-privilege orbitadmin-caller SA for 1-pane Orbit Admin access.',
    },
    {
      id: 'tests',
      title: '4. Run local security tests & optional loopback rehearsal',
      detail: 'Confirm all hub security unit tests pass; optionally preview the approval UI on 127.0.0.1:8080 before touching Google Cloud.',
      cmd: () => 'node --test tier-b-agency-hub/test/hub.test.mjs',
    },
    {
      id: 'dryrun',
      title: '5. Run deploy-cloudrun.sh in dry-run mode (default)',
      detail: 'Inspect the exact printed gcloud command (--no-allow-unauthenticated, --iap, LOCAL_DEV_AUTH=0) and rollback commands below.',
      actionLabel: 'Copy Dry-Run Command',
      actionType: 'copy-dryrun',
    },
    {
      id: 'wire',
      title: '6. Approve --execute, verify fail-closed auth & wire Layer 3 config',
      detail: 'Verify unauthenticated GET /api/me redirects to IAP, switch skillSharing.mode to tier-b-hub in Configurations, roll out via MDM, and log to admin_audit_log.md.',
      actionLabel: 'Open Guided Playbook',
      actionType: 'playbook',
    },
  ];

  let state = null;
  let activeTab = 'admin';
  let dashSub = 'adoption';
  let selectedDay = null;
  let activeProject = '';
  let hubChecklistOpen = true;
  let drawerPlaybook = null;
  let drawerPrompt = '';
  let drawerSkillMd = '';
  let calcSeats = 100;
  let calcListPrice = 30;
  let calcOverage = 0;
  let brandInfo = { shortPrefix: 'Orbit', displayName: 'Public Sector Agency', sourceLabel: 'Local Default' };

  // Live Tier B Hub 1-Pane state
  let hubSubTab = 'queue';
  let hubOverview = null;
  let hubLoading = false;
  let hubBulletinsDraft = '';
  let inspectedSkill = null;
  let reviewNotes = {};
  let telemetryWindowDays = 30;
  let telemetryState = { loading: false, error: '', data: null, key: '' };
  let projectDashState = { loading: false, error: '', data: null, key: '' };
  let datastoreFilter = '';

  const viewRoot = document.getElementById('view-root');
  const projectSelect = document.getElementById('project-select');

  function fmtCompact(n) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '--';
    const v = Number(n);
    if (Math.abs(v) >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (Math.abs(v) >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return v.toLocaleString();
  }

  function fmtExact(n) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '--';
    return Number(n).toLocaleString();
  }

  function fmtBytes(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0) return '--';
    if (v >= 1024 ** 3) return (v / 1024 ** 3).toFixed(1) + ' GB';
    if (v >= 1024 ** 2) return (v / 1024 ** 2).toFixed(1) + ' MB';
    if (v >= 1024) return (v / 1024).toFixed(1) + ' KB';
    return v + ' B';
  }

  function openConfiguredHubPortal(hubUrl) {
    if (!hubUrl || !/^https:\/\//i.test(hubUrl)) {
      UI.showToast('Configure a valid HTTPS Tier B Hub URL first.');
      return;
    }
    if (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.openExternal === 'function') {
      window.sidecar.ui.openExternal(hubUrl);
      UI.showToast('Opened Tier B Agency Hub in your IAP browser.');
      return;
    }
    if (typeof window.open === 'function') {
      window.open(hubUrl, '_blank', 'noopener,noreferrer');
      UI.showToast('Opened Tier B Agency Hub in browser.');
      return;
    }
    UI.showToast('Tier B Agency Hub: ' + hubUrl);
  }

  function isHubProgrammaticReady() {
    return Boolean(state && state.hubConfig && state.hubConfig.canCallProgrammatic);
  }

  async function refreshHubOverview(silent) {
    if (!isHubProgrammaticReady()) {
      hubOverview = null;
      return;
    }
    hubLoading = true;
    if (!silent) render();
    try {
      const res = await UI.apiGet('/api/hub/overview');
      hubOverview = res && typeof res === 'object' ? res : { ok: false, connected: false, error: 'Empty Hub response' };
      if (hubOverview.connected && hubOverview.bulletins) {
        hubBulletinsDraft = JSON.stringify(hubOverview.bulletins, null, 2);
      }
      if (hubOverview.connected && hubOverview.me && Array.isArray(hubOverview.me.allowedProjects)) {
        syncProjectDropdown();
      }
    } catch {
      hubOverview = { ok: false, connected: false, error: 'Failed to reach local Orbit Admin Hub bridge.' };
    } finally {
      hubLoading = false;
      render();
    }
  }

  async function refreshLiveTelemetry(proj, days, force) {
    const targetProj = String(proj || activeProject || '').trim();
    const targetDays = [7, 30, 90].includes(Number(days)) ? Number(days) : 30;
    const reqKey = targetProj + '|' + targetDays;
    if (!isHubProgrammaticReady() || !PROJECT_RE.test(targetProj)) return;
    if (!force && telemetryState.key === reqKey && telemetryState.data) return;

    telemetryState = { loading: true, error: '', data: telemetryState.data, key: reqKey };
    render();
    try {
      const res = await UI.apiPost('/api/hub/telemetry', { projectId: targetProj, days: targetDays });
      if (res && res.ok && res.telemetry) {
        telemetryState = { loading: false, error: '', data: res.telemetry, key: reqKey };
      } else {
        telemetryState = {
          loading: false,
          error: (res && res.error) || 'Telemetry query did not return live metrics.',
          data: null,
          key: reqKey,
        };
      }
    } catch {
      telemetryState = { loading: false, error: 'Unable to reach /api/hub/telemetry.', data: null, key: reqKey };
    }
    render();
  }

  async function refreshProjectDashboards(proj, days, force) {
    const targetProj = String(proj || activeProject || '').trim();
    const targetDays = [7, 30, 90].includes(Number(days)) ? Number(days) : 30;
    const reqKey = targetProj + '|' + targetDays;
    if (!PROJECT_RE.test(targetProj)) return;
    if (!force && projectDashState.key === reqKey && projectDashState.data) return;

    projectDashState = { loading: true, error: '', data: projectDashState.key === reqKey ? projectDashState.data : null, key: reqKey };
    render();
    try {
      const res = await UI.apiPost('/api/project/dashboards', { projectId: targetProj, days: targetDays });
      if (res && res.ok && res.sections) {
        projectDashState = { loading: false, error: '', data: res, key: reqKey };
      } else {
        projectDashState = {
          loading: false,
          error: (res && res.error) || 'Unable to load live project dashboards.',
          data: null,
          key: reqKey,
        };
      }
    } catch {
      projectDashState = { loading: false, error: 'Unable to reach /api/project/dashboards.', data: null, key: reqKey };
    }
    render();
  }

  function refreshAllDashboards(proj, days, force) {
    if (isHubProgrammaticReady()) refreshLiveTelemetry(proj, days, force);
    refreshProjectDashboards(proj, days, force);
  }

  function syncProjectDropdown() {
    const gcp = (state.agency && state.agency.config && state.agency.config.gcp) || {};
    const merged = new Set();
    if (PROJECT_RE.test(gcp.defaultProjectId || '')) merged.add(gcp.defaultProjectId);
    for (const p of Array.isArray(gcp.allowedProjects) ? gcp.allowedProjects : []) {
      if (PROJECT_RE.test(p)) merged.add(p);
    }
    if (hubOverview && hubOverview.me && Array.isArray(hubOverview.me.allowedProjects)) {
      for (const p of hubOverview.me.allowedProjects) {
        if (PROJECT_RE.test(p)) merged.add(p);
      }
    }
    if (PROJECT_RE.test(state.activeProjectId || '')) merged.add(state.activeProjectId);
    for (const p of Array.isArray(state.localProjects) ? state.localProjects : []) {
      if (PROJECT_RE.test(p)) merged.add(p);
    }
    const list = Array.from(merged);
    projectSelect.replaceChildren();
    if (list.length === 0) {
      projectSelect.appendChild(el('option', { value: '', text: 'Project: Not set' }));
      projectSelect.appendChild(el('option', { value: '__add__', text: '+ Set project in Configurations...' }));
      activeProject = '';
      projectSelect.value = '';
      return;
    }
    for (const p of list) {
      projectSelect.appendChild(el('option', { value: p, text: 'Project: ' + p }));
    }
    projectSelect.appendChild(el('option', { value: '__add__', text: '+ Add / manage projects...' }));
    if (!activeProject || !list.includes(activeProject)) {
      activeProject =
        (gcp.defaultProjectId && list.includes(gcp.defaultProjectId) && gcp.defaultProjectId) ||
        (state.activeProjectId && list.includes(state.activeProjectId) && state.activeProjectId) ||
        list[0];
    }
    projectSelect.value = activeProject;
  }

  async function loadState() {
    const data = await UI.apiGet('/api/state');
    if (data && data.suiteVersion && UI.checkVersionReload(data.suiteVersion)) return;
    state = data;
    brandInfo = UI.applyAgencyBrand(state.agency);
    const guard = (state.agency && state.agency.config && state.agency.config.guardrails) || {};
    if (Number.isFinite(Number(guard.perUserSoftCapUsd))) calcListPrice = Number(guard.perUserSoftCapUsd);
    const t = document.getElementById('header-title');
    const s = document.getElementById('header-sub');
    const m = document.getElementById('brand-badge');
    const h = document.getElementById('btn-open-hub');
    const v = document.getElementById('footer-ver');
    if (t) t.textContent = brandInfo.shortPrefix + ' Admin';
    if (s) s.textContent = brandInfo.displayName + ' · Zone 2 Governance';
    if (m && !m.getAttribute('data-svg-icon')) m.textContent = brandInfo.shortPrefix.slice(0, 3).toUpperCase();
    if (h) h.textContent = brandInfo.shortPrefix + ' Hub';
    if (v) v.textContent = 'PF-ORBIT-ADMIN · v' + (state.suiteVersion || '1.0.1');
    if (isHubProgrammaticReady()) {
      hubChecklistOpen = false;
    }
    syncProjectDropdown();
    render();
    if (isHubProgrammaticReady()) {
      refreshHubOverview(true);
    }
  }

  function renderAdminHome() {
    const gcp = (state.agency && state.agency.config && state.agency.config.gcp) || {};
    const hubCfg = (state && state.hubConfig) || {};
    const askIn = el('input', { type: 'text', placeholder: 'Ask an admin governance question or run a /ob-admin-* playbook...' });
    const runAsk = () => {
      const q = (askIn.value || '').trim();
      const target = activeProject ? ' for GCP project ' + activeProject : '';
      UI.dispatchPrompt(q || '/ob-admin-iam-drift-audit Run a read-only IAM drift audit' + target + '.', brandInfo.shortPrefix + ' Admin');
    };
    const snap = state.snapshot;
    const postureLabel = snap && snap.postureStatus ? String(snap.postureStatus) : 'Pending Audit';

    let hubKpiVal = 'Tier A Local';
    let hubKpiSub = 'Configure Tier B Hub in Step 4';
    if (hubCfg.canCallProgrammatic) {
      if (hubOverview && hubOverview.connected) {
        const pendingCount = Array.isArray(hubOverview.queue) ? hubOverview.queue.length : 0;
        const approvedCount = Array.isArray(hubOverview.catalog) ? hubOverview.catalog.length : 0;
        hubKpiVal = 'IAP Live';
        hubKpiSub = pendingCount + ' pending · ' + approvedCount + ' approved';
      } else if (hubLoading) {
        hubKpiVal = 'Connecting...';
        hubKpiSub = hubCfg.hubBaseUrl;
      } else if (hubOverview && hubOverview.error) {
        hubKpiVal = 'Check Auth';
        hubKpiSub = 'Open Approvals to verify IAM';
      } else {
        hubKpiVal = 'Configured';
        hubKpiSub = 'Click Approvals to sync live Hub';
      }
    } else if (hubCfg.enabled) {
      hubKpiVal = 'Portal Only';
      hubKpiSub = 'Add caller SA for 1-pane sync';
    }

    const nodes = [
      el('div', { className: 'ask-bar' }, [
        askIn,
        el('button', { type: 'button', className: 'btn btn-cta', 'data-cta': 'admin-ask', text: 'Run Dry-Run \u2192', onClick: runAsk }),
      ]),
    ];

    const banner = UI.buildBulletinBanner(
      state.bulletin && state.bulletin.feed,
      selectedDay,
      (d) => {
        selectedDay = d;
        render();
      },
      () => render()
    );
    if (banner) nodes.push(banner);

    nodes.push(
      el('div', { className: 'grid-3' }, [
        el('div', { className: 'card' }, [
          el('div', { className: 'muted', text: 'Active Project' }),
          el('div', { className: 'kpi-val', text: activeProject || 'Unset' }),
          el('div', { className: 'muted', text: 'Region: ' + (gcp.region || 'us-east4') }),
        ]),
        el('div', { className: 'card' }, [
          el('div', { className: 'muted', text: 'Tier B Hub Bridge' }),
          el('div', { className: 'kpi-val', text: hubKpiVal }),
          el('div', { className: 'muted', text: hubKpiSub }),
        ]),
        el('div', { className: 'card' }, [
          el('div', { className: 'muted', text: 'Security Posture' }),
          el('div', { className: 'kpi-val', text: postureLabel }),
          el('div', { className: 'muted', text: String((state.playbooks || []).length) + ' dry-run admin playbooks' }),
        ]),
      ]),
      el('div', { className: 'card card-row' }, [
        el('div', null, [
          el('h3', { className: 'card-title', text: 'Recommended First Checks' }),
          el('p', { className: 'muted', text: 'All admin commands stay read-only until you inspect the dry-run and approve execution.' }),
        ]),
        el('div', { className: 'header-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn btn-cta',
            'data-cta': 'quick-iam-audit',
            text: 'IAM Drift Audit \u2192',
            onClick: () => UI.dispatchPrompt('/ob-admin-iam-drift-audit Run read-only audit on ' + (activeProject || '<YOUR_PROJECT_ID>'), 'IAM Drift Audit'),
          }),
          el('button', {
            type: 'button',
            className: 'btn',
            'data-cta': 'goto-approvals',
            text: 'Approvals & Hub',
            onClick: () => {
              activeTab = 'approvals';
              render();
              if (isHubProgrammaticReady() && !hubOverview && !hubLoading) refreshHubOverview(false);
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn',
            'data-cta': 'goto-dashboards',
            text: 'Live Telemetry',
            onClick: () => {
              activeTab = 'dashboards';
              render();
              if (activeProject) refreshAllDashboards(activeProject, telemetryWindowDays, false);
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn',
            'data-cta': 'goto-playbooks',
            text: 'All Playbooks',
            onClick: () => {
              activeTab = 'playbooks';
              render();
            },
          }),
        ]),
      ]),
      el('div', { className: 'card' }, [
        el('h3', { className: 'card-title', text: 'Local Change-Control Ledger' }),
        el('p', { className: 'muted', text: state.auditLogPath || '~/.gemini/antigravity/plugin_data/orbit-kit/admin/admin_audit_log.md' }),
        state.auditLog
          ? el('pre', { className: 'code-view', text: state.auditLog })
          : el('p', { className: 'muted', text: 'No approved mutating admin runs logged yet.' }),
      ])
    );

    viewRoot.replaceChildren(...nodes);
  }

  function renderPlaybooks() {
    const out = [];
    if (drawerPlaybook) {
      const promptArea = el('textarea', { className: 'textarea', value: drawerPrompt });
      promptArea.value = drawerPrompt;
      promptArea.addEventListener('input', (ev) => {
        drawerPrompt = ev.target.value;
      });
      out.push(
        el('div', { className: 'card drawer-card' }, [
          el('div', { className: 'card-row' }, [
            el('h3', { className: 'card-title', text: 'Review Prompt: ' + drawerPlaybook.command }),
            el('button', {
              type: 'button',
              className: 'btn',
              text: 'Close Drawer',
              onClick: () => {
                drawerPlaybook = null;
                drawerSkillMd = '';
                render();
              },
            }),
          ]),
          promptArea,
          el('div', { className: 'header-actions', style: { marginTop: '8px' } }, [
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              'data-cta': 'drawer-dispatch',
              text: 'Send to Conversation \u2192',
              onClick: () => UI.dispatchPrompt(drawerPrompt, drawerPlaybook.command),
            }),
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'drawer-view-skill',
              text: drawerSkillMd ? 'Hide SKILL.md' : 'Inspect SKILL.md',
              onClick: async () => {
                if (drawerSkillMd) {
                  drawerSkillMd = '';
                  render();
                  return;
                }
                const r = await UI.apiPost('/api/playbook/read', { slug: drawerPlaybook.slug });
                drawerSkillMd = r && r.ok ? r.markdown : 'Unable to load SKILL.md.';
                render();
              },
            }),
          ]),
          drawerSkillMd ? el('pre', { className: 'code-view', text: drawerSkillMd }) : null,
        ])
      );
    }

    const pbAccents = ['blue', 'red', 'green', 'amber'];
    const cards = (state.playbooks || []).map((pb, idx) => {
      const accent =
        pb.slug.includes('iam') || pb.slug.includes('wif')
          ? 'red'
          : pb.slug.includes('adoption') || pb.slug.includes('model')
            ? 'blue'
            : pb.slug.includes('config') || pb.slug.includes('update')
              ? 'green'
              : pb.slug.includes('deploy') || pb.slug.includes('bootstrap')
                ? 'amber'
                : pbAccents[idx % pbAccents.length];
      return el('article', { className: 'ob-cat-card', 'data-accent': accent }, [
        el('div', { className: 'ob-cat-card-main' }, [
          el('div', { className: 'ob-cat-card-copy' }, [
            el('div', { className: 'ob-cat-meta-row' }, [
              el('span', { className: 'ob-num-badge', text: UI.formatCardIndex(idx + 1) }),
              el('span', { className: 'ob-cat-pill' }, [
                el('span', { className: 'ob-cat-dot', 'aria-hidden': 'true' }),
                'dry-run',
              ]),
            ]),
            el('strong', { style: { display: 'block', fontSize: '13.5px', marginBottom: '3px' }, text: pb.command }),
            el('p', { className: 'muted', style: { margin: '0', fontSize: '12px', lineHeight: '1.42' }, text: pb.description }),
          ]),
          UI.buildMiniPreview(UI.pickPreviewKind(pb.slug), accent),
        ]),
        el('div', { className: 'ob-cat-card-foot' }, [
          el('span', { className: 'muted', text: 'Read-only + rollback' }),
          el('button', {
            type: 'button',
            className: 'btn btn-cta',
            'data-cta': 'run-' + pb.slug,
            text: 'Run \u2192',
            onClick: () => {
              drawerPlaybook = pb;
              drawerSkillMd = '';
              drawerPrompt =
                pb.command +
                ' Execute read-only discovery and print exact dry-run + rollback commands for project ' +
                (activeProject || '<YOUR_PROJECT_ID>') +
                '. Pause before any mutating command.';
              render();
            },
          }),
        ]),
      ]);
    });
    out.push(cards.length > 0 ? el('div', { className: 'ob-cat-grid' }, cards) : el('div', { className: 'card muted', text: 'No admin playbooks found.' }));
    viewRoot.replaceChildren(...out);
  }

  // --- Pure-SVG Telemetry Charts (Zero innerHTML, Light + Dark Theme Safe) ---

  function buildDailyTrendSvg(daily) {
    if (!Array.isArray(daily) || daily.length === 0) {
      return el('p', { className: 'muted', text: 'No daily span records found in this time window.' });
    }
    const W = 520;
    const H = 190;
    const padL = 44;
    const padR = 14;
    const padT = 18;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxVal = Math.max(1, ...daily.map((d) => Number(d.spans) || 0));
    const count = daily.length;
    const step = plotW / Math.max(1, count);
    const barW = Math.max(8, Math.min(34, step * 0.62));
    const labelEvery = Math.max(1, Math.ceil(count / 7));

    const children = [];
    for (let i = 0; i <= 3; i++) {
      const frac = i / 3;
      const y = (padT + plotH - frac * plotH).toFixed(1);
      children.push(svgEl('line', { x1: String(padL), y1: y, x2: String(W - padR), y2: y, class: 'svg-grid-line' }));
      children.push(
        svgEl('text', {
          x: String(padL - 6),
          y: String(Number(y) + 3),
          'text-anchor': 'end',
          class: 'svg-axis-label',
          text: fmtCompact(Math.round(maxVal * frac)),
        })
      );
    }

    daily.forEach((d, idx) => {
      const val = Number(d.spans) || 0;
      const h = val > 0 ? Math.max(2, (val / maxVal) * plotH) : 0;
      const cx = padL + idx * step + step / 2;
      const x = cx - barW / 2;
      const y = padT + plotH - h;
      const bar = svgEl('rect', {
        x: x.toFixed(1),
        y: y.toFixed(1),
        width: barW.toFixed(1),
        height: h.toFixed(1),
        rx: '3',
        fill: '#1a73e8',
      });
      bar.appendChild(svgEl('title', null, [String(d.date || '') + ': ' + fmtExact(val) + ' spans']));
      children.push(bar);

      if (count <= 14 || val === maxVal) {
        children.push(
          svgEl('text', {
            x: cx.toFixed(1),
            y: Math.max(11, y - 4).toFixed(1),
            'text-anchor': 'middle',
            class: 'svg-bar-val',
            text: fmtCompact(val),
          })
        );
      }
      if (idx % labelEvery === 0 || idx === count - 1) {
        children.push(
          svgEl('text', {
            x: cx.toFixed(1),
            y: String(H - 10),
            'text-anchor': 'middle',
            class: 'svg-axis-label',
            text: String(d.date || '').slice(5),
          })
        );
      }
    });

    return svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'tele-svg', role: 'img', 'aria-label': 'Daily LLM Span Activity' }, children);
  }

  function buildModelShareSvg(models, totalSpans) {
    if (!Array.isArray(models) || models.length === 0) {
      return el('p', { className: 'muted', text: 'No model spans found in this time window.' });
    }
    const top = models.slice(0, 6);
    const W = 520;
    const rowH = 34;
    const padT = 10;
    const H = padT * 2 + top.length * rowH;
    const labelW = 148;
    const valueW = 102;
    const trackW = W - labelW - valueW - 16;
    const maxSpans = Math.max(1, ...top.map((m) => Number(m.spans) || 0));

    const children = [];
    top.forEach((m, idx) => {
      const spans = Number(m.spans) || 0;
      const pct = totalSpans > 0 ? ((spans / totalSpans) * 100).toFixed(1) : '0.0';
      const y = padT + idx * rowH;
      const barW = Math.max(4, (spans / maxSpans) * trackW);
      const color = MODEL_COLORS[idx % MODEL_COLORS.length];
      const name = String(m.model || 'unknown');
      const shortName = name.length > 21 ? name.slice(0, 19) + '..' : name;

      children.push(svgEl('text', { x: '4', y: String(y + 18), class: 'svg-model-label', text: shortName }));
      children.push(svgEl('rect', { x: String(labelW), y: String(y + 6), width: String(trackW), height: '14', rx: '7', class: 'svg-track' }));
      const fillRect = svgEl('rect', {
        x: String(labelW),
        y: String(y + 6),
        width: barW.toFixed(1),
        height: '14',
        rx: '7',
        fill: color,
      });
      fillRect.appendChild(svgEl('title', null, [name + ': ' + fmtExact(spans) + ' spans (' + pct + '%)']));
      children.push(fillRect);
      children.push(
        svgEl('text', {
          x: String(labelW + trackW + 10),
          y: String(y + 17),
          class: 'svg-axis-label',
          text: fmtCompact(spans) + ' (' + pct + '%)',
        })
      );
    });

    return svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'tele-svg', role: 'img', 'aria-label': 'Model Share by Span Volume' }, children);
  }

  function buildHorizontalBarsSvg(items, ariaLabel) {
    if (!Array.isArray(items) || items.length === 0) {
      return el('p', { className: 'muted', text: 'No data records available for this chart.' });
    }
    const W = 560;
    const rowH = 34;
    const padT = 10;
    const H = padT * 2 + items.length * rowH;
    const labelW = 158;
    const valueW = 114;
    const trackW = W - labelW - valueW - 16;
    const maxVal = Math.max(1, ...items.map((x) => Number(x.value) || 0));

    const children = [];
    items.forEach((it, idx) => {
      const val = Number(it.value) || 0;
      const y = padT + idx * rowH;
      const barW = val > 0 ? Math.max(4, (val / maxVal) * trackW) : 0;
      const color = it.color || MODEL_COLORS[idx % MODEL_COLORS.length];
      const lbl = String(it.label || '');
      const shortLbl = lbl.length > 22 ? lbl.slice(0, 20) + '..' : lbl;

      children.push(svgEl('text', { x: '4', y: String(y + 18), class: 'svg-model-label', text: shortLbl }));
      children.push(svgEl('rect', { x: String(labelW), y: String(y + 6), width: String(trackW), height: '14', rx: '7', class: 'svg-track' }));
      if (barW > 0) {
        const bar = svgEl('rect', {
          x: String(labelW),
          y: String(y + 6),
          width: barW.toFixed(1),
          height: '14',
          rx: '7',
          fill: color,
        });
        bar.appendChild(svgEl('title', null, [lbl + ': ' + (it.displayValue || fmtExact(val))]));
        children.push(bar);
      }
      children.push(
        svgEl('text', {
          x: String(labelW + trackW + 10),
          y: String(y + 17),
          class: 'svg-axis-label',
          text: it.displayValue || fmtCompact(val),
        })
      );
    });
    return svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'tele-svg', role: 'img', 'aria-label': ariaLabel || 'Project metrics chart' }, children);
  }

  function renderProjectSubDashboard(secId, projData, teleData) {
    const sections = (projData && projData.sections) || {};
    const guard = (state.agency && state.agency.config && state.agency.config.guardrails) || {};
    const softCap = Number(guard.perUserSoftCapUsd) || 30;
    const floorUsd = Number(guard.monthlyCloudFloorUsd ?? 1500);
    const projId = (projData && projData.projectId) || activeProject || 'Project';
    const checkedLabel = projData && projData.checkedAt ? String(projData.checkedAt).replace('T', ' ').slice(0, 19) + ' UTC' : '';

    if (secId === 'adoption') {
      const a = sections.adoption || {};
      const prov = Number(a.provisionedSeats) || 0;
      const asgn = Number(a.assignedSeats) || 0;
      const a90 = Number(a.active90dUsers) || 0;
      const a30 = Number(a.active30dUsers) || 0;
      const pctOf = (n) => (prov > 0 ? ' (' + ((n / prov) * 100).toFixed(0) + '%)' : '');
      const funnelItems = [
        { label: 'Provisioned Seats', value: prov, displayValue: fmtExact(prov) + ' (100%)', color: '#1a73e8' },
        { label: 'Assigned Seats', value: asgn, displayValue: fmtExact(asgn) + pctOf(asgn), color: '#d5a245' },
        { label: 'Active (Last 90d)', value: a90, displayValue: fmtExact(a90) + pctOf(a90), color: '#10b981' },
        { label: 'Active (Last 30d)', value: a30, displayValue: fmtExact(a30) + pctOf(a30), color: '#053254' },
      ];
      const cfgRows = (a.licenseConfigs || []).map((c) =>
        el('tr', null, [
          el('td', { text: c.id }),
          el('td', { text: c.tier }),
          el('td', { className: 'num-col', text: fmtExact(c.licenseCount) }),
          el('td', null, [el('span', { className: c.state === 'ACTIVE' ? 'pill pill-ok' : 'pill pill-soft', text: c.state })]),
        ])
      );
      const engRows = (a.engines || []).map((e) =>
        el('tr', null, [
          el('td', { text: e.displayName }),
          el('td', { text: e.id }),
          el('td', { className: 'num-col', text: String(e.dataStoreCount) }),
          el('td', { text: e.createdAt }),
        ])
      );
      return el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('h3', { className: 'card-title', text: 'Adoption & Rollout · ' + projId }),
          el('span', { className: 'pill pill-ok', text: 'LIVE · ' + checkedLabel }),
        ]),
        a.activationBlocker
          ? el('div', { className: 'hub-notice hub-notice-err', text: 'Activation Blocker Flagged: >1,000 provisioned seats with <10% active adoption.' })
          : null,
        el('div', { className: 'tele-kpi-grid' }, [
          el('div', { className: 'tele-kpi-card' }, [
            el('div', { className: 'tele-kpi-label', text: 'Provisioned Seats' }),
            el('div', { className: 'tele-kpi-val', text: fmtExact(prov) }),
            el('div', { className: 'tele-kpi-sub', text: (a.activeLicenseConfigs || 0) + ' active license config(s)' }),
          ]),
          el('div', { className: 'tele-kpi-card tele-kpi-gold' }, [
            el('div', { className: 'tele-kpi-label', text: 'Assigned Seats' }),
            el('div', { className: 'tele-kpi-val', text: fmtExact(asgn) }),
            el('div', { className: 'tele-kpi-sub', text: (a.activationPct || 0) + '% of active pool assigned' }),
          ]),
          el('div', { className: 'tele-kpi-card tele-kpi-green' }, [
            el('div', { className: 'tele-kpi-label', text: 'AI Apps / Engines' }),
            el('div', { className: 'tele-kpi-val', text: fmtExact(a.engineCount || 0) }),
            el('div', { className: 'tele-kpi-sub', text: 'Discovery Engine / Gemini Enterprise' }),
          ]),
          el('div', { className: 'tele-kpi-card tele-kpi-rust' }, [
            el('div', { className: 'tele-kpi-label', text: 'Cloud Run Services' }),
            el('div', { className: 'tele-kpi-val', text: fmtExact(a.cloudRunServiceCount || 0) }),
            el('div', { className: 'tele-kpi-sub', text: 'Deployed MCP servers & agency apps' }),
          ]),
        ]),
        el('div', { className: 'tele-chart-panel', style: { marginBottom: '12px' } }, [
          el('h4', { className: 'tele-chart-title', text: 'Seat Activation Funnel (Zero-Clipping Horizontal Tracks)' }),
          buildHorizontalBarsSvg(funnelItems, 'Seat Activation Funnel'),
        ]),
        cfgRows.length > 0
          ? el('div', { className: 'tele-chart-panel', style: { marginBottom: '12px' } }, [
              el('h4', { className: 'tele-chart-title', text: 'License Configurations (' + cfgRows.length + ')' }),
              el('table', { className: 'data-table' }, [
                el('thead', null, [el('tr', null, [el('th', { text: 'Config ID' }), el('th', { text: 'Subscription Tier' }), el('th', { className: 'num-col', text: 'Seats' }), el('th', { text: 'State' })])]),
                el('tbody', null, cfgRows),
              ]),
            ])
          : null,
        engRows.length > 0
          ? el('div', { className: 'tele-chart-panel' }, [
              el('h4', { className: 'tele-chart-title', text: 'Active Engines (' + engRows.length + ')' }),
              el('table', { className: 'data-table' }, [
                el('thead', null, [el('tr', null, [el('th', { text: 'Display Name' }), el('th', { text: 'Engine ID' }), el('th', { className: 'num-col', text: 'Data Stores' }), el('th', { text: 'Created' })])]),
                el('tbody', null, engRows),
              ]),
            ])
          : null,
      ]);
    }

    if (secId === 'devtools') {
      const d = sections.devtools || {};
      const tm = (teleData && teleData.metrics) || {};
      const totalOtel = Number(d.totalOtelSpans) || 0;
      const bars = [
        { label: 'LLM Generate Calls', value: d.llmSpans || 0, displayValue: fmtCompact(d.llmSpans || 0), color: '#1a73e8' },
        { label: 'Connector Invocations', value: d.connectorSpans || 0, displayValue: fmtCompact(d.connectorSpans || 0), color: '#d5a245' },
        { label: 'Agent Invocations', value: d.agentSpans || 0, displayValue: fmtCompact(d.agentSpans || 0), color: '#10b981' },
        { label: 'MCP Endpoint Calls', value: d.mcpSpans || 0, displayValue: fmtCompact(d.mcpSpans || 0), color: '#8b5cf6' },
        { label: 'Tool Executions', value: d.toolSpans || 0, displayValue: fmtCompact(d.toolSpans || 0), color: '#c1452c' },
      ];
      const opRows = (d.topOperations || []).map((op) => {
        const share = totalOtel > 0 ? ((op.count / totalOtel) * 100).toFixed(1) + '%' : '0.0%';
        return el('tr', null, [
          el('td', { text: op.name }),
          el('td', { className: 'num-col', text: fmtExact(op.count) }),
          el('td', { className: 'num-col', text: share }),
        ]);
      });
      return el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('h3', { className: 'card-title', text: 'Developer Tools & OTel Activity · ' + projId + ' (Last ' + (d.windowDays || telemetryWindowDays) + 'd)' }),
          el('span', { className: d.available ? 'pill pill-ok' : 'pill pill-gold', text: d.available ? 'OTEL LIVE · ' + checkedLabel : 'NO TRACE LINK' }),
        ]),
        !d.available && d.error ? el('div', { className: 'hub-notice', text: d.error }) : null,
        el('div', { className: 'tele-kpi-grid' }, [
          el('div', { className: 'tele-kpi-card' }, [
            el('div', { className: 'tele-kpi-label', text: 'Total OTel Spans' }),
            el('div', { className: 'tele-kpi-val', title: fmtExact(totalOtel), text: fmtCompact(totalOtel) }),
            el('div', { className: 'tele-kpi-sub', text: 'trace_link._AllSpans (' + (d.windowDays || telemetryWindowDays) + 'd)' }),
          ]),
          el('div', { className: 'tele-kpi-card tele-kpi-gold' }, [
            el('div', { className: 'tele-kpi-label', text: 'Connectors & MCP' }),
            el('div', { className: 'tele-kpi-val', text: fmtCompact((d.connectorSpans || 0) + (d.mcpSpans || 0)) }),
            el('div', { className: 'tele-kpi-sub', text: fmtCompact(d.connectorSpans || 0) + ' connector · ' + fmtCompact(d.mcpSpans || 0) + ' MCP' }),
          ]),
          el('div', { className: 'tele-kpi-card tele-kpi-green' }, [
            el('div', { className: 'tele-kpi-label', text: 'Agents & Tools' }),
            el('div', { className: 'tele-kpi-val', text: fmtCompact((d.agentSpans || 0) + (d.toolSpans || 0)) }),
            el('div', { className: 'tele-kpi-sub', text: fmtCompact(d.agentSpans || 0) + ' agent · ' + fmtCompact(d.toolSpans || 0) + ' tool' }),
          ]),
          el('div', { className: 'tele-kpi-card tele-kpi-rust' }, [
            el('div', { className: 'tele-kpi-label', text: 'Prompt Cache Hit' }),
            el('div', { className: 'tele-kpi-val', text: (tm.cacheHitPct ?? 0) + '%' }),
            el('div', { className: 'tele-kpi-sub', text: fmtCompact(d.llmSpans || 0) + ' generate_content spans' }),
          ]),
        ]),
        el('div', { className: 'tele-chart-panel', style: { marginBottom: '12px' } }, [
          el('h4', { className: 'tele-chart-title', text: 'Developer & Agentic Span Mix' }),
          buildHorizontalBarsSvg(bars, 'Developer and Agentic Span Mix'),
        ]),
        opRows.length > 0
          ? el('div', { className: 'tele-chart-panel' }, [
              el('h4', { className: 'tele-chart-title', text: 'Top Active Operations & Tool Spans' }),
              el('table', { className: 'data-table' }, [
                el('thead', null, [el('tr', null, [el('th', { text: 'Operation / Span Name' }), el('th', { className: 'num-col', text: 'Calls' }), el('th', { className: 'num-col', text: 'Share' })])]),
                el('tbody', null, opRows),
              ]),
            ])
          : null,
      ]);
    }

    if (secId === 'spend') {
      const sp = sections.spend || {};
      const tm = (teleData && teleData.metrics) || {};
      const seats = Number(sp.activeSeats) || 0;
      const pooledUsd = seats * softCap;
      const floorAdjusted = Math.max(floorUsd, pooledUsd);
      const totalTok = (Number(tm.totalInputTokens) || 0) + (Number(tm.totalOutputTokens) || 0);
      return el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('h3', { className: 'card-title', text: 'Usage, Quota & Billing Posture · ' + projId }),
          el('span', { className: sp.billingEnabled ? 'pill pill-ok' : 'pill pill-err', text: sp.billingEnabled ? 'BILLING ENABLED' : 'BILLING UNVERIFIED' }),
        ]),
        el('div', { className: 'tele-kpi-grid' }, [
          el('div', { className: 'tele-kpi-card tele-kpi-green' }, [
            el('div', { className: 'tele-kpi-label', text: 'Billing Account' }),
            el('div', { className: 'tele-kpi-val', text: sp.billingEnabled ? 'Active' : 'Off' }),
            el('div', { className: 'tele-kpi-sub', text: sp.billingAccount || 'Check billing permissions' }),
          ]),
          el('div', { className: 'tele-kpi-card' }, [
            el('div', { className: 'tele-kpi-label', text: 'Est. Pooled Monthly Quota' }),
            el('div', { className: 'tele-kpi-val', text: '$' + pooledUsd.toLocaleString() }),
            el('div', { className: 'tele-kpi-sub', text: fmtExact(seats) + ' active seats × $' + softCap + '/mo' }),
          ]),
          el('div', { className: 'tele-kpi-card tele-kpi-gold' }, [
            el('div', { className: 'tele-kpi-label', text: 'Floor-Adjusted Monthly' }),
            el('div', { className: 'tele-kpi-val', text: '$' + floorAdjusted.toLocaleString() }),
            el('div', { className: 'tele-kpi-sub', text: 'Cloud floor: $' + floorUsd.toLocaleString() + '/mo' }),
          ]),
          el('div', { className: 'tele-kpi-card tele-kpi-rust' }, [
            el('div', { className: 'tele-kpi-label', text: 'LLM Token Volume (' + telemetryWindowDays + 'd)' }),
            el('div', { className: 'tele-kpi-val', text: fmtCompact(totalTok) }),
            el('div', { className: 'tele-kpi-sub', text: 'BQ query cap: ' + fmtBytes(sp.maximumBytesBilled || 1073741824) }),
          ]),
        ]),
        el('div', { className: 'tele-chart-panel' }, [
          el('h4', { className: 'tele-chart-title', text: 'Cloud Run Governance & Cost Guardrail Summary' }),
          el('table', { className: 'data-table' }, [
            el('thead', null, [el('tr', null, [el('th', { text: 'Metric' }), el('th', { className: 'num-col', text: 'Value' }), el('th', { text: 'Governance Note' })])]),
            el('tbody', null, [
              el('tr', null, [el('td', { text: 'Active Licensed Seats' }), el('td', { className: 'num-col', text: fmtExact(seats) }), el('td', { text: (sp.activeLicenseConfigs || 0) + ' active Discovery Engine license config(s)' })]),
              el('tr', null, [el('td', { text: 'Deployed Cloud Run Services' }), el('td', { className: 'num-col', text: fmtExact(sp.cloudRunServiceCount || 0) }), el('td', { text: fmtExact(sp.iapEnabledCount || 0) + ' with native IAP enabled' })]),
              el('tr', null, [el('td', { text: 'Services Using Default Compute SA' }), el('td', { className: 'num-col', text: fmtExact(sp.defaultComputeSaCount || 0) }), el('td', { text: sp.defaultComputeSaCount > 0 ? 'Run /ob-admin-iam-drift-audit to migrate to dedicated runtime SA' : 'Zero default compute SAs detected' })]),
              el('tr', null, [el('td', { text: 'BigQuery Read-Only Query Cap' }), el('td', { className: 'num-col', text: fmtBytes(sp.maximumBytesBilled || 1073741824) }), el('td', { text: 'Enforced on every telemetry query' })]),
            ]),
          ]),
        ]),
      ]);
    }

    if (secId === 'users') {
      const u = sections.users || {};
      const items = Array.isArray(u.items) ? u.items : [];
      const rows = items.map((usr) => {
        const recent = usr.daysSinceLogin !== null && usr.daysSinceLogin <= 30;
        const stale = usr.daysSinceLogin !== null && usr.daysSinceLogin > 30;
        return el('tr', null, [
          el('td', { text: usr.principal }),
          el('td', null, [el('span', { className: usr.state === 'ASSIGNED' ? 'pill pill-ok' : 'pill pill-soft', text: usr.state })]),
          el('td', { text: usr.licenseConfig || '--' }),
          el('td', { text: usr.createdAt || '--' }),
          el('td', { text: usr.lastLoginAt || 'Never' }),
          el('td', null, [
            el('span', {
              className: recent ? 'pill pill-ok' : stale ? 'pill pill-gold' : 'pill pill-soft',
              text: recent ? 'Active (' + usr.daysSinceLogin + 'd ago)' : stale ? 'Inactive (' + usr.daysSinceLogin + 'd)' : 'No Login',
            }),
          ]),
        ]);
      });
      return el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('h3', { className: 'card-title', text: 'Managed Users & Seat Assignments · ' + projId }),
          el('span', { className: u.available ? 'pill pill-ok' : 'pill pill-gold', text: u.available ? 'LIVE · ' + checkedLabel : 'UNAVAILABLE' }),
        ]),
        !u.available && u.error ? el('div', { className: 'hub-notice', text: u.error }) : null,
        el('div', { className: 'tele-kpi-grid' }, [
          el('div', { className: 'tele-kpi-card' }, [
            el('div', { className: 'tele-kpi-label', text: 'Total Managed Principals' }),
            el('div', { className: 'tele-kpi-val', text: fmtExact(u.totalUsers || 0) }),
            el('div', { className: 'tele-kpi-sub', text: 'default_user_store' }),
          ]),
          el('div', { className: 'tele-kpi-card tele-kpi-gold' }, [
            el('div', { className: 'tele-kpi-label', text: 'Assigned Licenses' }),
            el('div', { className: 'tele-kpi-val', text: fmtExact(u.assignedSeats || 0) }),
            el('div', { className: 'tele-kpi-sub', text: 'State = ASSIGNED' }),
          ]),
          el('div', { className: 'tele-kpi-card tele-kpi-green' }, [
            el('div', { className: 'tele-kpi-label', text: 'Active (Last 30d / 90d)' }),
            el('div', { className: 'tele-kpi-val', text: fmtExact(u.active30dUsers || 0) + ' / ' + fmtExact(u.active90dUsers || 0) }),
            el('div', { className: 'tele-kpi-sub', text: 'Based on lastLoginTime' }),
          ]),
        ]),
        rows.length > 0
          ? el('table', { className: 'data-table' }, [
              el('thead', null, [
                el('tr', null, [
                  el('th', { text: 'User Principal' }),
                  el('th', { text: 'State' }),
                  el('th', { text: 'License Config' }),
                  el('th', { text: 'Assigned' }),
                  el('th', { text: 'Last Login' }),
                  el('th', { text: 'Activity' }),
                ]),
              ]),
              el('tbody', null, rows),
            ])
          : el('p', { className: 'muted', text: 'No managed user licenses found on this project.' }),
      ]);
    }

    // datastores
    const ds = sections.datastores || {};
    const allStores = Array.isArray(ds.items) ? ds.items : [];
    const q = datastoreFilter.trim().toLowerCase();
    const filtered = q
      ? allStores.filter((s) => (s.displayName + ' ' + s.id + ' ' + s.engines + ' ' + s.solutions).toLowerCase().includes(q))
      : allStores;
    const filterIn = el('input', {
      className: 'input',
      type: 'text',
      placeholder: 'Filter ' + allStores.length + ' data stores by name, ID, or engine...',
      value: datastoreFilter,
    });
    filterIn.value = datastoreFilter;
    filterIn.addEventListener('input', (ev) => {
      datastoreFilter = ev.target.value;
      render();
    });

    const dsRows = filtered.slice(0, 50).map((s) =>
      el('tr', null, [
        el('td', { text: s.displayName }),
        el('td', { text: s.id }),
        el('td', { text: s.engines }),
        el('td', { text: s.solutions || s.vertical }),
        el('td', null, [el('span', { className: s.sdpProtected ? 'pill pill-ok' : 'pill pill-soft', text: s.sdpProtected ? 'SDP On' : 'Standard' })]),
        el('td', { text: s.createdAt || '--' }),
      ])
    );

    return el('div', { className: 'card' }, [
      el('div', { className: 'card-row' }, [
        el('h3', { className: 'card-title', text: 'Discovery Engine Data Stores · ' + projId }),
        el('span', { className: ds.available ? 'pill pill-ok' : 'pill pill-gold', text: ds.available ? 'LIVE · ' + checkedLabel : 'UNAVAILABLE' }),
      ]),
      !ds.available && ds.error ? el('div', { className: 'hub-notice', text: ds.error }) : null,
      el('div', { className: 'tele-kpi-grid' }, [
        el('div', { className: 'tele-kpi-card' }, [
          el('div', { className: 'tele-kpi-label', text: 'Total Data Stores' }),
          el('div', { className: 'tele-kpi-val', text: fmtExact(ds.totalDataStores || 0) }),
          el('div', { className: 'tele-kpi-sub', text: 'locations/global/default_collection' }),
        ]),
        el('div', { className: 'tele-kpi-card tele-kpi-gold' }, [
          el('div', { className: 'tele-kpi-label', text: 'Connected Engines' }),
          el('div', { className: 'tele-kpi-val', text: fmtExact(ds.engineCount || 0) }),
          el('div', { className: 'tele-kpi-sub', text: 'Search & Assistant apps' }),
        ]),
        el('div', { className: 'tele-kpi-card tele-kpi-green' }, [
          el('div', { className: 'tele-kpi-label', text: 'SDP Policy Configured' }),
          el('div', { className: 'tele-kpi-val', text: fmtExact(ds.sdpProtectedCount || 0) }),
          el('div', { className: 'tele-kpi-sub', text: 'Sensitive Data Protection' }),
        ]),
      ]),
      allStores.length > 0 ? el('div', { style: { marginBottom: '10px' } }, [filterIn]) : null,
      dsRows.length > 0
        ? el('table', { className: 'data-table' }, [
            el('thead', null, [
              el('tr', null, [
                el('th', { text: 'Display Name' }),
                el('th', { text: 'Data Store ID' }),
                el('th', { text: 'Connected Engine(s)' }),
                el('th', { text: 'Solution' }),
                el('th', { text: 'Protection' }),
                el('th', { text: 'Created' }),
              ]),
            ]),
            el('tbody', null, dsRows),
          ])
        : el('p', { className: 'muted', text: q ? 'No data stores match "' + q + '".' : 'No Discovery Engine data stores found on this project.' }),
    ]);
  }

  function renderDashboards() {
    const hubCfg = (state && state.hubConfig) || {};
    const snap = state.snapshot || {};
    const nodes = [];

    if (hubCfg.canCallProgrammatic) {
      const daysSel = el('select', { className: 'select', 'aria-label': 'Telemetry window' }, [
        el('option', { value: '7', text: 'Last 7 days' }),
        el('option', { value: '30', text: 'Last 30 days' }),
        el('option', { value: '90', text: 'Last 90 days' }),
      ]);
      daysSel.value = String(telemetryWindowDays);
      daysSel.addEventListener('change', () => {
        telemetryWindowDays = Number(daysSel.value) || 30;
        refreshAllDashboards(activeProject, telemetryWindowDays, true);
      });

      const liveCardChildren = [
        el('div', { className: 'card-row' }, [
          el('div', null, [
            el('h3', { className: 'card-title', text: 'Live BigQuery Telemetry (Tier B Hub · Read-Only)' }),
            el('p', {
              className: 'muted',
              text: 'Parameterized SELECT against antigravity_telemetry.v_model_usage_daily (1 GB maximumBytesBilled cap) via keyless IAP signed JWT.',
            }),
          ]),
          el('div', { className: 'header-actions' }, [
            daysSel,
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              'data-cta': 'refresh-live-telemetry',
              text: telemetryState.loading || projectDashState.loading ? 'Refreshing...' : 'Refresh All Live Views',
              onClick: () => refreshAllDashboards(activeProject, telemetryWindowDays, true),
            }),
            telemetryState.data
              ? el('button', {
                  type: 'button',
                  className: 'btn',
                  'data-cta': 'save-live-snapshot',
                  text: 'Save Local Snapshot',
                  onClick: async () => {
                    const r = await UI.apiPost('/api/hub/telemetry/save-snapshot', {
                      telemetry: telemetryState.data,
                      projectSections: (projectDashState.data && projectDashState.data.sections) || null,
                    });
                    if (r && r.ok) {
                      state = r;
                      UI.showToast('Saved live telemetry & all 5 project dashboards to local snapshot.');
                      render();
                    } else {
                      UI.showToast((r && r.error) || 'Could not save snapshot.');
                    }
                  },
                })
              : null,
          ]),
        ]),
      ];

      if (telemetryState.error) {
        liveCardChildren.push(el('div', { className: 'hub-notice hub-notice-err', text: telemetryState.error }));
      } else if (telemetryState.loading && !telemetryState.data) {
        liveCardChildren.push(el('div', { className: 'hub-notice', text: 'Querying live BigQuery telemetry for ' + (activeProject || 'project') + '...' }));
      } else if (telemetryState.data) {
        const t = telemetryState.data;
        const m = t.metrics || {};
        const models = Array.isArray(m.modelBreakdown) ? m.modelBreakdown : [];
        const daily = Array.isArray(m.dailyTrend) ? m.dailyTrend : [];
        const totalSpans = Number(m.totalSpans) || 0;
        const totalIn = Number(m.totalInputTokens ?? models.reduce((acc, x) => acc + (Number(x.inputTokens) || 0), 0));
        const totalCached = Number(m.totalCachedTokens ?? models.reduce((acc, x) => acc + (Number(x.cachedTokens) || 0), 0));
        const totalOut = Number(m.totalOutputTokens ?? models.reduce((acc, x) => acc + (Number(x.outputTokens) || 0), 0));
        const totalAll = totalIn + totalOut;
        const isLive = t.source === 'bigquery-live';

        liveCardChildren.push(
          el('div', { className: 'hub-status-bar' }, [
            el('div', { className: 'hub-status-meta' }, [
              el('span', { className: isLive ? 'pill pill-ok' : 'pill pill-gold', text: isLive ? 'BIGQUERY LIVE' : String(t.source || 'UNCONFIGURED').toUpperCase() }),
              el('span', {
                text:
                  t.projectId +
                  ' · Last ' +
                  t.windowDays +
                  'd · Cap ' +
                  fmtBytes(t.maximumBytesBilled || 1073741824) +
                  ' · Checked ' +
                  String(t.checkedAt || '').replace('T', ' ').slice(0, 19) +
                  ' UTC',
              }),
            ]),
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'open-hub-telemetry-web',
              text: 'Open Web Portal \u2197',
              onClick: () => openConfiguredHubPortal(hubCfg.hubBaseUrl),
            }),
          ])
        );

        if (t.note) {
          liveCardChildren.push(el('div', { className: 'hub-notice hub-notice-ok', text: t.note }));
        }

        if (isLive) {
          liveCardChildren.push(
            el('div', { className: 'tele-kpi-grid' }, [
              el('div', { className: 'tele-kpi-card' }, [
                el('div', { className: 'tele-kpi-label', text: 'Total LLM Spans' }),
                el('div', { className: 'tele-kpi-val', title: fmtExact(totalSpans), text: fmtCompact(totalSpans) }),
                el('div', { className: 'tele-kpi-sub', text: (m.activeModels || models.length) + ' active model(s) · ' + daily.length + ' active day(s)' }),
              ]),
              el('div', { className: 'tele-kpi-card tele-kpi-gold' }, [
                el('div', { className: 'tele-kpi-label', text: 'Input Tokens' }),
                el('div', { className: 'tele-kpi-val', title: fmtExact(totalIn), text: fmtCompact(totalIn) }),
                el('div', { className: 'tele-kpi-sub', text: fmtCompact(totalAll) + ' combined tokens' }),
              ]),
              el('div', { className: 'tele-kpi-card tele-kpi-rust' }, [
                el('div', { className: 'tele-kpi-label', text: 'Output Tokens' }),
                el('div', { className: 'tele-kpi-val', title: fmtExact(totalOut), text: fmtCompact(totalOut) }),
                el('div', {
                  className: 'tele-kpi-sub',
                  text: totalSpans > 0 ? fmtCompact(Math.round(totalOut / totalSpans)) + ' avg output / span' : 'No spans in window',
                }),
              ]),
              el('div', { className: 'tele-kpi-card tele-kpi-green' }, [
                el('div', { className: 'tele-kpi-label', text: 'Prompt Cache Hit' }),
                el('div', { className: 'tele-kpi-val', text: (m.cacheHitPct ?? 0) + '%' }),
                el('div', { className: 'tele-kpi-sub', title: fmtExact(totalCached), text: fmtCompact(totalCached) + ' cached input tokens' }),
              ]),
            ]),
            el('div', { className: 'tele-chart-grid' }, [
              el('div', { className: 'tele-chart-panel' }, [
                el('h4', { className: 'tele-chart-title', text: 'Daily LLM Span Activity (Last ' + t.windowDays + ' Days)' }),
                buildDailyTrendSvg(daily),
              ]),
              el('div', { className: 'tele-chart-panel' }, [
                el('h4', { className: 'tele-chart-title', text: 'Model Share by Span Volume' }),
                buildModelShareSvg(models, totalSpans),
              ]),
            ])
          );

          if (models.length > 0) {
            const rows = models.map((item) => {
              const share = totalSpans > 0 ? ((item.spans / totalSpans) * 100).toFixed(1) + '%' : '0.0%';
              const rowTotal = (Number(item.inputTokens) || 0) + (Number(item.outputTokens) || 0);
              return el('tr', null, [
                el('td', { text: item.model }),
                el('td', { className: 'num-col', title: fmtExact(item.spans), text: fmtExact(item.spans) }),
                el('td', { className: 'num-col', text: share }),
                el('td', { className: 'num-col', title: fmtExact(item.inputTokens), text: fmtCompact(item.inputTokens) }),
                el('td', { className: 'num-col', title: fmtExact(item.cachedTokens), text: fmtCompact(item.cachedTokens) }),
                el('td', { className: 'num-col', title: fmtExact(item.outputTokens), text: fmtCompact(item.outputTokens) }),
                el('td', { className: 'num-col', title: fmtExact(rowTotal), text: fmtCompact(rowTotal) }),
              ]);
            });
            liveCardChildren.push(
              el('div', { className: 'tele-chart-panel' }, [
                el('h4', { className: 'tele-chart-title', text: 'Model Usage & Token Breakdown' }),
                el('table', { className: 'data-table' }, [
                  el('thead', null, [
                    el('tr', null, [
                      el('th', { text: 'Model' }),
                      el('th', { className: 'num-col', text: 'Spans' }),
                      el('th', { className: 'num-col', text: 'Share' }),
                      el('th', { className: 'num-col', text: 'Input Tokens' }),
                      el('th', { className: 'num-col', text: 'Cached' }),
                      el('th', { className: 'num-col', text: 'Output Tokens' }),
                      el('th', { className: 'num-col', text: 'Total Tokens' }),
                    ]),
                  ]),
                  el('tbody', null, rows),
                ]),
              ])
            );
          }
        }

        liveCardChildren.push(
          el('details', { className: 'tele-details' }, [
            el('summary', { text: 'Inspect Raw Telemetry JSON' }),
            el('pre', { className: 'code-view', text: JSON.stringify(t, null, 2) }),
          ])
        );
      } else {
        liveCardChildren.push(
          el('div', {
            className: 'hub-notice',
            text: activeProject
              ? 'Click "Query Live BigQuery" to fetch read-only model spans for ' + activeProject + '.'
              : 'Select a GCP project in the top-right dropdown to query live BigQuery telemetry.',
          })
        );
      }

      nodes.push(el('div', { className: 'card' }, liveCardChildren));
    }

    const subBtns = DASH_SUBTABS.map((st) =>
      el('button', {
        type: 'button',
        className: 'btn' + (dashSub === st.id ? ' btn-primary' : ''),
        'data-cta': 'dash-sub-' + st.id,
        text: st.label,
        onClick: () => {
          dashSub = st.id;
          render();
        },
      })
    );
    const importArea = el('textarea', { className: 'textarea', placeholder: '{"projectId":"agency-sandbox-01","postureStatus":"Verified","metrics":{}}' });
    importArea.value = state.snapshot ? JSON.stringify(state.snapshot, null, 2) : '';

    nodes.push(el('div', { className: 'chip-row' }, subBtns));

    if (projectDashState.loading && !projectDashState.data) {
      nodes.push(
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: DASH_SUBTABS.find((x) => x.id === dashSub).label + ' · ' + (activeProject || 'No project selected') }),
          el('p', { className: 'muted', text: 'Loading live read-only project metrics (Discovery Engine, Cloud Billing, Cloud Run, and OTel _AllSpans) for ' + (activeProject || 'project') + '...' }),
        ])
      );
    } else if (projectDashState.data && projectDashState.data.sections) {
      nodes.push(renderProjectSubDashboard(dashSub, projectDashState.data, telemetryState.data));
    } else {
      nodes.push(
        el('div', { className: 'card' }, [
          el('div', { className: 'card-row' }, [
            el('h3', { className: 'card-title', text: DASH_SUBTABS.find((x) => x.id === dashSub).label + ' · ' + (activeProject || 'No project selected') }),
            activeProject
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-primary',
                  'data-cta': 'load-project-dash',
                  text: 'Load Live Project Metrics',
                  onClick: () => refreshProjectDashboards(activeProject, telemetryWindowDays, true),
                })
              : null,
          ]),
          projectDashState.error ? el('div', { className: 'hub-notice hub-notice-err', text: projectDashState.error }) : null,
          el('p', {
            className: 'muted',
            text: snap.projectId
              ? 'Showing saved offline snapshot for ' + snap.projectId + '.'
              : 'Click "Load Live Project Metrics" to pull live read-only metrics for ' + (activeProject || 'your selected project') + ', or import an offline JSON snapshot below.',
          }),
          el('pre', { className: 'code-view', text: JSON.stringify((snap.sections && snap.sections[dashSub]) || { status: 'awaiting-live-project-load' }, null, 2) }),
        ])
      );
    }

    nodes.push(
      el('details', { className: 'tele-details' }, [
        el('summary', { text: 'Offline Snapshot Import / Export (dashboard_snapshot.json)' }),
        el('div', { style: { marginTop: '10px' } }, [
          importArea,
          el('div', { className: 'header-actions', style: { marginTop: '8px' } }, [
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              'data-cta': 'import-snapshot',
              text: 'Save Snapshot',
              onClick: async () => {
                let parsed;
                try {
                  parsed = JSON.parse(importArea.value);
                } catch {
                  UI.showToast('Invalid JSON syntax.');
                  return;
                }
                const r = await UI.apiPost('/api/snapshot/import', { snapshot: parsed });
                if (r && r.ok) {
                  state = r;
                  UI.showToast('Imported read-only dashboard snapshot.');
                  render();
                } else {
                  UI.showToast((r && r.error) || 'Import rejected.');
                }
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-cta',
              'data-cta': 'collect-snapshot-prompt',
              text: 'Collect via /ob-admin-adoption-dashboard \u2192',
              onClick: () => UI.dispatchPrompt('/ob-admin-adoption-dashboard Generate read-only JSON snapshot for ' + (activeProject || '<YOUR_PROJECT_ID>'), 'Adoption Snapshot'),
            }),
          ]),
        ]),
      ])
    );

    viewRoot.replaceChildren(...nodes);
  }

  function renderSecurity() {
    const gcp = (state.agency && state.agency.config && state.agency.config.gcp) || {};
    const sec = (projectDashState.data && projectDashState.data.sections && projectDashState.data.sections.securitySummary) || null;
    const rows = DRIFT_CONTROLS.map((c, idx) => {
      let badge = el('span', { className: 'pill pill-gold', text: 'Pending Live Audit' });
      if (sec && idx === 1) {
        badge =
          sec.defaultComputeSaCount === 0
            ? el('span', { className: 'pill pill-ok', text: 'Verified (0 Default SAs)' })
            : el('span', { className: 'pill pill-err', text: sec.defaultComputeSaCount + '/' + sec.cloudRunTotal + ' Default Compute SA' });
      } else if (sec && idx === 3) {
        badge = el('span', {
          className: sec.iapEnabledCount > 0 ? 'pill pill-ok' : 'pill pill-gold',
          text: sec.iapEnabledCount + '/' + sec.cloudRunTotal + ' Cloud Run IAP Enabled',
        });
      }
      return el('tr', null, [
        el('td', { text: c.control }),
        el('td', { text: c.baseline }),
        el('td', null, [badge]),
      ]);
    });
    viewRoot.replaceChildren(
      el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('h3', { className: 'card-title', text: '6-Control Drift Matrix & Cloud Run IAP Posture · ' + (activeProject || 'Unset') }),
          activeProject
            ? el('button', {
                type: 'button',
                className: 'btn',
                'data-cta': 'security-refresh-posture',
                text: projectDashState.loading ? 'Scanning...' : 'Scan Live Cloud Run Posture',
                onClick: () => refreshProjectDashboards(activeProject, telemetryWindowDays, true),
              })
            : null,
        ]),
        el('p', {
          className: 'muted',
          text: 'Access Mode: ' + (gcp.accessMode || 'iap') + ' · Frameworks: ' + (gcp.complianceFrameworks || []).join(', ') + ' · Runtime SA: ' + (gcp.runtimeServiceAccount || 'orbitapp-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com'),
        }),
        el('table', { className: 'data-table' }, [
          el('thead', null, [el('tr', null, [el('th', { text: 'Control' }), el('th', { text: 'Baseline' }), el('th', { text: 'Status' })])]),
          el('tbody', null, rows),
        ]),
      ])
    );
  }

  function renderTokenomics() {
    const guard = (state.agency && state.agency.config && state.agency.config.guardrails) || {};
    const floorUsd = Number(guard.monthlyCloudFloorUsd ?? 1500);
    const pooledQuota = calcSeats * calcListPrice;
    const totalProjected = Math.max(floorUsd, pooledQuota + calcOverage);

    const seatsIn = el('input', { className: 'input', type: 'number', min: '1', max: '100000', value: String(calcSeats) });
    const priceIn = el('input', { className: 'input', type: 'number', min: '1', max: '500', value: String(calcListPrice) });
    const overIn = el('input', { className: 'input', type: 'number', min: '0', max: '1000000', value: String(calcOverage) });
    seatsIn.addEventListener('change', () => {
      calcSeats = Math.max(1, Number(seatsIn.value) || 1);
      render();
    });
    priceIn.addEventListener('change', () => {
      calcListPrice = Math.max(1, Number(priceIn.value) || 1);
      render();
    });
    overIn.addEventListener('change', () => {
      calcOverage = Math.max(0, Number(overIn.value) || 0);
      render();
    });

    viewRoot.replaceChildren(
      el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('h3', { className: 'card-title', text: 'Pooled Quota & Floor-First Monthly Estimator' }),
          el('span', { className: guard.allow3pModels ? 'pill pill-gold' : 'pill pill-ok', text: '3P Models: ' + (guard.allow3pModels ? 'Opt-In Enabled' : 'OFF (Default)') }),
        ]),
        el('p', {
          className: 'muted',
          text: 'Two overage meters: Thinking & Reasoning tokens + VM Sandbox infrastructure. Third-party models default OFF and bill separately outside pooled quota.',
        }),
        el('div', { className: 'calc-grid' }, [
          el('label', { className: 'calc-field' }, ['Licensed Seats', seatsIn]),
          el('label', { className: 'calc-field' }, ['List PUPM ($/seat)', priceIn]),
          el('label', { className: 'calc-field' }, ['Est. Monthly Overage ($)', overIn]),
        ]),
        el('div', { className: 'grid-3' }, [
          el('div', { className: 'card' }, [el('div', { className: 'muted', text: 'Pooled Monthly Quota' }), el('div', { className: 'kpi-val', text: '$' + pooledQuota.toLocaleString() })]),
          el('div', { className: 'card' }, [el('div', { className: 'muted', text: 'Configured Cloud Floor' }), el('div', { className: 'kpi-val', text: '$' + floorUsd.toLocaleString() })]),
          el('div', { className: 'card' }, [el('div', { className: 'muted', text: 'Floor-Adjusted Total' }), el('div', { className: 'kpi-val', text: '$' + totalProjected.toLocaleString() })]),
        ]),
      ])
    );
  }

  function readHubChecks() {
    try {
      const raw = window.localStorage.getItem(HUB_CHECKS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeHubChecks(map) {
    try {
      window.localStorage.setItem(HUB_CHECKS_KEY, JSON.stringify(map));
    } catch {}
  }

  function singleQuoteShell(val) {
    return "'" + String(val || '').replace(/'/g, "'\\''") + "'";
  }

  async function copyCommand(text, label) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        UI.showToast('Copied ' + label + '.');
        return;
      }
    } catch {}
    UI.showToast('Copy the ' + label + ' block shown in the card.');
  }

  function buildDryRunCommand(ctx) {
    return [
      'bash tier-b-agency-hub/deploy/deploy-cloudrun.sh \\',
      '  --project ' + ctx.project + ' \\',
      '  --region ' + ctx.region + ' \\',
      '  --runtime-sa ' + ctx.runtimeSa + ' \\',
      '  --iap-audience /projects/<PROJECT_NUMBER>/locations/' + ctx.region + '/services/orbit-agency-hub \\',
      '  --admin-emails <ADMIN_EMAILS> \\',
      '  --org-name ' + singleQuoteShell(ctx.orgName),
    ].join('\n');
  }

  function buildDeployChecklistCard(ctx, hub, launchPlaybook) {
    const checks = readHubChecks();
    const doneCount = DEPLOY_HUB_STEPS.filter((st) => Boolean(checks[st.id])).length;
    const dryRunCmd = buildDryRunCommand(ctx);
    const localPreviewCmd =
      'LOCAL_DEV_AUTH=1 BIND_HOST=127.0.0.1 ADMIN_EMAILS=admin@' +
      ctx.domain +
      ' node tier-b-agency-hub/src/server.mjs';

    const children = [
      el('div', { className: 'card-row' }, [
        el('div', null, [
          el('div', { className: 'header-actions', style: { marginBottom: '4px' } }, [
            el('h3', { className: 'card-title', text: 'Tier B Agency Skill Hub - Deploy Checklist' }),
            el('span', { className: doneCount === DEPLOY_HUB_STEPS.length ? 'pill pill-ok' : 'pill pill-soft', text: doneCount + '/' + DEPLOY_HUB_STEPS.length + ' Done' }),
          ]),
          el('p', {
            className: 'muted',
            text: hub.enabled
              ? 'Connected target: ' + hub.hubBaseUrl
              : 'Optional Wave 3 Cloud Run + IAP backend (tier-b-agency-hub/) for agency-wide submissions without GitHub accounts. Dry-run by default.',
          }),
        ]),
        el('div', { className: 'header-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn',
            'data-cta': 'toggle-hub-checklist',
            text: hubChecklistOpen ? 'Collapse Checklist' : 'Expand Checklist',
            onClick: () => {
              hubChecklistOpen = !hubChecklistOpen;
              render();
            },
          }),
          doneCount > 0
            ? el('button', {
                type: 'button',
                className: 'btn',
                'data-cta': 'reset-hub-checklist',
                text: 'Reset',
                onClick: () => {
                  writeHubChecks({});
                  UI.showToast('Cleared deploy checklist progress.');
                  render();
                },
              })
            : null,
          el('button', {
            type: 'button',
            className: 'btn btn-cta',
            'data-cta': 'deploy-hub-playbook',
            text: 'Run Playbook \u2192',
            onClick: launchPlaybook,
          }),
        ]),
      ]),
    ];

    if (hubChecklistOpen) {
      const stepNodes = DEPLOY_HUB_STEPS.map((st) => {
        const checked = Boolean(checks[st.id]);
        const inlineCmd = typeof st.cmd === 'function' ? st.cmd(ctx) : '';
        const body = [
          el('strong', { className: checked ? 'hub-step-done' : '', text: st.title }),
          el('div', { className: 'wiz-help', text: st.detail }),
        ];
        if (inlineCmd) {
          body.push(el('code', { className: 'hub-inline-cmd', text: inlineCmd }));
        }
        if (st.actionLabel) {
          body.push(
            el('div', { style: { marginTop: '6px' } }, [
              el('button', {
                type: 'button',
                className: 'btn',
                text: st.actionLabel,
                onClick: (ev) => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  if (st.actionType === 'config') {
                    activeTab = 'configurations';
                    render();
                  } else if (st.actionType === 'copy-dryrun') {
                    copyCommand(dryRunCmd, 'dry-run command');
                  } else if (st.actionType === 'playbook') {
                    launchPlaybook();
                  }
                },
              }),
            ])
          );
        }
        return el('label', { className: 'wiz-check-card' }, [
          el('input', {
            type: 'checkbox',
            checked,
            onChange: (ev) => {
              const next = readHubChecks();
              next[st.id] = Boolean(ev.target.checked);
              writeHubChecks(next);
              render();
            },
          }),
          el('div', { className: 'hub-step-body' }, body),
        ]);
      });

      children.push(
        el('div', { className: 'wiz-stack', style: { marginTop: '12px' } }, stepNodes),
        el('div', { className: 'hub-cmd-section' }, [
          el('div', { className: 'card-row' }, [
            el('span', { className: 'wiz-label', text: 'Optional 30-second local loopback preview (127.0.0.1 only)' }),
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'copy-local-hub-cmd',
              text: 'Copy',
              onClick: () => copyCommand(localPreviewCmd, 'local preview command'),
            }),
          ]),
          el('pre', { className: 'code-view', text: localPreviewCmd }),
        ]),
        el('div', { className: 'hub-cmd-section' }, [
          el('div', { className: 'card-row' }, [
            el('span', { className: 'wiz-label', text: 'Sanitized Cloud Run dry-run command (no resources created without --execute)' }),
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'copy-dryrun-hub-cmd',
              text: 'Copy',
              onClick: () => copyCommand(dryRunCmd, 'dry-run command'),
            }),
          ]),
          el('pre', { className: 'code-view', text: dryRunCmd }),
        ])
      );
    }

    return el('div', { className: 'card' }, children);
  }

  function renderLiveHubSubView(ctx, hub, launchPlaybook) {
    if (hubSubTab === 'deploy') {
      hubChecklistOpen = true;
      return buildDeployChecklistCard(ctx, hub, launchPlaybook);
    }

    if (hubLoading && (!hubOverview || !hubOverview.connected)) {
      return el('div', { className: 'card' }, [
        el('p', { className: 'muted', text: 'Connecting to Tier B Agency Hub via keyless IAP signed JWT...' }),
      ]);
    }

    if (!hubOverview || !hubOverview.connected) {
      return el('div', { className: 'card' }, [
        el('h3', { className: 'card-title', text: 'Connect Orbit Admin to Tier B Hub' }),
        el('div', {
          className: 'hub-notice hub-notice-err',
          text: (hubOverview && hubOverview.error) || 'Hub not yet synced. Click "Sync Hub" above.',
        }),
        el('p', {
          className: 'muted',
          text: 'Ensure you are signed into gcloud (`gcloud auth login`), your admin account has `roles/iam.serviceAccountTokenCreator` on the caller SA, and the caller SA has `roles/iap.httpsResourceAccessor` + is listed in `ADMIN_EMAILS`.',
        }),
      ]);
    }

    if (hubSubTab === 'queue') {
      const pending = Array.isArray(hubOverview.queue) ? hubOverview.queue : [];
      if (pending.length === 0) {
        return el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: 'Admin Approval Queue (0 Pending)' }),
          el('p', { className: 'muted', text: 'All caught up - no skills awaiting IT Admin review on the live Hub.' }),
        ]);
      }
      const cards = pending.map((sub) => {
        const noteIn = el('input', {
          className: 'input hub-review-note',
          type: 'text',
          placeholder: 'Optional review note for ' + sub.slug + '...',
          value: reviewNotes[sub.id] || '',
        });
        noteIn.value = reviewNotes[sub.id] || '';
        noteIn.addEventListener('input', (ev) => {
          reviewNotes[sub.id] = ev.target.value;
        });

        const handleDecision = async (decision) => {
          const note = (reviewNotes[sub.id] || '').trim();
          const res = await UI.apiPost('/api/hub/skills/review', { id: sub.id, decision, note });
          if (res && res.ok) {
            delete reviewNotes[sub.id];
            if (res.auditLog) state.auditLog = res.auditLog;
            if (decision === 'approve') {
              const syRes = await UI.apiPost('/api/hub/sync-local', {});
              const syncedNote =
                syRes && syRes.ok && syRes.sync && syRes.sync.synced
                  ? ' and synced locally to orbit-agency-skills.'
                  : ' and logged to audit ledger.';
              UI.showToast('Approved ' + sub.slug + syncedNote);
            } else {
              UI.showToast('Rejected ' + sub.slug + ' and logged to audit ledger.');
            }
            await refreshHubOverview(false);
          } else {
            UI.showToast((res && res.error) || 'Review action failed.');
          }
        };

        return el('div', { className: 'card' }, [
          el('div', { className: 'card-row' }, [
            el('div', null, [
              el('h3', { className: 'card-title', text: (sub.title || sub.slug) + ' (/' + sub.slug + ')' }),
              el('p', {
                className: 'muted',
                text:
                  'By ' +
                  (sub.submittedBy || 'unknown') +
                  ' · ' +
                  (sub.department || 'General') +
                  ' · ' +
                  (sub.dataClassification || 'zone-1-public') +
                  ' · SHA-256 ' +
                  String(sub.sha256 || '').slice(0, 16) +
                  '...',
              }),
            ]),
            el('span', { className: 'pill pill-gold', text: sub.status || 'PENDING_REVIEW' }),
          ]),
          el('pre', { className: 'code-view', text: sub.skillMarkdown || '(empty)' }),
          el('div', { className: 'hub-review-bar' }, [
            noteIn,
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              'data-cta': 'hub-approve-' + sub.id,
              text: 'Approve',
              onClick: () => handleDecision('approve'),
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-danger',
              'data-cta': 'hub-reject-' + sub.id,
              text: 'Reject',
              onClick: () => handleDecision('reject'),
            }),
          ]),
        ]);
      });
      return el('div', { className: 'hub-card-stack' }, cards);
    }

    if (hubSubTab === 'catalog') {
      const skills = Array.isArray(hubOverview.catalog) ? hubOverview.catalog : [];
      const stack = [];
      if (inspectedSkill) {
        stack.push(
          el('div', { className: 'card drawer-card' }, [
            el('div', { className: 'card-row' }, [
              el('h3', { className: 'card-title', text: 'Approved SKILL.md: /' + inspectedSkill.slug + ' (v' + (inspectedSkill.version || '1.0.1') + ')' }),
              el('button', {
                type: 'button',
                className: 'btn',
                text: 'Close',
                onClick: () => {
                  inspectedSkill = null;
                  render();
                },
              }),
            ]),
            el('p', { className: 'muted', text: 'SHA-256: ' + (inspectedSkill.sha256 || '') }),
            el('pre', { className: 'code-view', text: inspectedSkill.skillMarkdown || '' }),
          ])
        );
      }
      const catalogActions = el('div', { className: 'header-actions' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          'data-cta': 'hub-sync-local-skills',
          text: 'Sync Approved Skills Locally',
          onClick: async () => {
            const r = await UI.apiPost('/api/hub/sync-local', {});
            if (r && r.ok && r.sync) {
              state = r;
              const s = r.sync;
              UI.showToast(
                'Synced ' +
                  (s.totalApproved || 0) +
                  ' approved skill(s) into orbit-agency-skills (' +
                  (s.installed || 0) +
                  ' updated, ' +
                  (s.pruned || 0) +
                  ' retired).'
              );
              render();
            } else {
              UI.showToast((r && r.error) || 'Could not sync approved skills locally.');
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'hub-download-mirror',
          text: 'Export Mirror Pack JSON',
          onClick: async () => {
            const r = await UI.apiGet('/api/hub/mirror/export');
            if (!r || !r.ok || !r.mirror) {
              UI.showToast((r && r.error) || 'Mirror export failed.');
              return;
            }
            const blob = new Blob([JSON.stringify(r.mirror, null, 2) + '\n'], { type: 'application/json;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = el('a', { href: url, download: 'orbit-agency-mirror-pack.json' });
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            UI.showToast('Downloaded mirror pack JSON (catalog.json + SKILL.md files + mwf-bulletin.json).');
          },
        }),
      ]);

      if (skills.length === 0) {
        stack.push(
          el('div', { className: 'card' }, [
            el('div', { className: 'card-row' }, [
              el('h3', { className: 'card-title', text: 'Approved Agency Catalog (0)' }),
              catalogActions,
            ]),
            el('p', { className: 'muted', text: 'No approved skills published on the Hub yet. Approve pending submissions from the Approval Queue tab.' }),
          ])
        );
      } else {
        stack.push(
          el('div', { className: 'card' }, [
            el('div', { className: 'card-row', style: { marginBottom: '10px' } }, [
              el('h3', { className: 'card-title', text: 'Approved Agency Catalog (' + skills.length + ')' }),
              catalogActions,
            ]),
            el('table', { className: 'data-table' }, [
              el('thead', null, [
                el('tr', null, [
                  el('th', { text: 'Skill' }),
                  el('th', { text: 'Department' }),
                  el('th', { text: 'Version' }),
                  el('th', { text: 'SHA-256' }),
                  el('th', { text: 'Action' }),
                ]),
              ]),
              el(
                'tbody',
                null,
                skills.map((s) =>
                  el('tr', null, [
                    el('td', { text: (s.title || s.slug) + ' (/' + s.slug + ')' }),
                    el('td', { text: s.department || 'General' }),
                    el('td', { text: s.version || '1.0.1' }),
                    el('td', { text: String(s.sha256 || '').slice(0, 14) + '...' }),
                    el('td', null, [
                      el('button', {
                        type: 'button',
                        className: 'btn',
                        text: 'Inspect SKILL.md',
                        onClick: async () => {
                          const r = await UI.apiPost('/api/hub/skill/read', { slug: s.slug });
                          if (r && r.ok && r.skill) {
                            inspectedSkill = r.skill;
                            render();
                          } else {
                            UI.showToast((r && r.error) || 'Failed to read skill.');
                          }
                        },
                      }),
                    ]),
                  ])
                )
              ),
            ]),
          ])
        );
      }
      return el('div', { className: 'hub-card-stack' }, stack);
    }

    if (hubSubTab === 'bulletins') {
      const liveItems = (hubOverview.bulletins && Array.isArray(hubOverview.bulletins.items) && hubOverview.bulletins.items) || [];
      const ta = el('textarea', { className: 'textarea', style: { minHeight: '220px' } });
      ta.value = hubBulletinsDraft || JSON.stringify(hubOverview.bulletins || {}, null, 2);
      ta.addEventListener('input', (ev) => {
        hubBulletinsDraft = ev.target.value;
      });
      return el('div', { className: 'hub-card-stack' }, [
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: 'Live Display-Only M-W-F Bulletins (' + liveItems.length + ')' }),
          el('p', { className: 'muted', text: 'Server enforces display-only JSON schema (executable prompt keys and untrusted external doc hosts are rejected).' }),
          el(
            'div',
            { className: 'wiz-stack', style: { marginTop: '10px' } },
            liveItems.map((it) =>
              el('div', { className: 'hub-bulletin-row' }, [
                el('div', { className: 'header-actions', style: { marginBottom: '4px' } }, [
                  el('span', { className: 'pill pill-navy', text: it.daySlot || 'MWF' }),
                  el('span', { className: 'pill pill-gold', text: it.badge || it.category || 'Update' }),
                  el('strong', { text: it.title || it.id }),
                ]),
                el('div', { className: 'muted', text: it.summary || '' }),
              ])
            )
          ),
        ]),
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: 'Publish Updated Bulletin Feed to Hub' }),
          ta,
          el('div', { className: 'header-actions', style: { marginTop: '10px' } }, [
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              'data-cta': 'hub-publish-bulletins',
              text: 'Publish Bulletins to Hub',
              onClick: async () => {
                let parsed;
                try {
                  parsed = JSON.parse(hubBulletinsDraft);
                } catch {
                  UI.showToast('Invalid JSON syntax in bulletins editor.');
                  return;
                }
                const res = await UI.apiPost('/api/hub/bulletins/publish', { bulletins: parsed });
                if (res && res.ok) {
                  if (res.auditLog) state.auditLog = res.auditLog;
                  UI.showToast('Published display-only bulletins to live Hub.');
                  await refreshHubOverview(false);
                } else {
                  UI.showToast((res && res.error) || 'Bulletin publish rejected.');
                }
              },
            }),
          ]),
        ]),
      ]);
    }

    // audit sub-tab
    const entries = Array.isArray(hubOverview.audit) ? hubOverview.audit : [];
    return el('div', { className: 'card' }, [
      el('h3', { className: 'card-title', text: 'Live Hub Governance Audit Log (' + entries.length + ')' }),
      entries.length === 0
        ? el('p', { className: 'muted', text: 'No governance events recorded on this Hub revision yet.' })
        : el('table', { className: 'data-table' }, [
            el('thead', null, [
              el('tr', null, [
                el('th', { text: 'Timestamp (UTC)' }),
                el('th', { text: 'Action' }),
                el('th', { text: 'Actor' }),
                el('th', { text: 'Target' }),
                el('th', { text: 'Detail' }),
              ]),
            ]),
            el(
              'tbody',
              null,
              entries.map((e) =>
                el('tr', null, [
                  el('td', { text: e.ts || '' }),
                  el('td', { text: e.action || '' }),
                  el('td', { text: e.actor || '' }),
                  el('td', { text: e.target || '' }),
                  el('td', { text: e.detail || '' }),
                ])
              )
            ),
          ]),
    ]);
  }

  function renderApprovals() {
    const cfg = (state.agency && state.agency.config) || {};
    const gcp = cfg.gcp || {};
    const org = cfg.org || {};
    const sharing = cfg.skillSharing || {};
    const hub = cfg.enterpriseHub || {};
    const hubCfg = (state && state.hubConfig) || {};
    const bundledItems = (state.bulletin && state.bulletin.feed && state.bulletin.feed.items) || [];
    const ctx = {
      project: activeProject || '<YOUR_PROJECT_ID>',
      region: gcp.region || 'us-east4',
      domain: org.domain || 'agency.example.gov',
      runtimeSa: gcp.runtimeServiceAccount || 'orbitapp-runtime@' + (activeProject || '<YOUR_PROJECT_ID>') + '.iam.gserviceaccount.com',
      orgName: org.displayName || 'Public Sector Agency',
    };
    const mode = sharing.mode || (hub.enabled ? 'tier-b-hub' : 'local-export');
    const modeSummary =
      mode === 'tier-b-hub'
        ? 'Tier B Agency Hub (Cloud Run + IAP): ' + (hub.hubBaseUrl || 'URL not set yet - configure in Step 4.')
        : mode === 'git-repo'
          ? 'Central Git Repository (PR approval): ' + (sharing.gitRepo || 'owner/repo not set yet') + ' (' + (sharing.gitBranch || 'main') + '/' + (sharing.skillsPath || 'approved-skills') + ')'
          : 'Local Export (Tier A offline/MDM mode) - staff export pre-screened SKILL.md bundles locally for peer/admin review.';

    const launchPlaybook = () =>
      UI.dispatchPrompt(
        '/ob-admin-deploy-skill-hub Walk through the dry-run Zone 2 Cloud Run + IAP deployment checklist for project ' +
          ctx.project +
          ' in ' +
          ctx.region +
          '. Pause before any mutating command.',
        'Deploy Tier B Hub'
      );

    let statusPillClass = 'pill pill-soft';
    let statusPillText = 'Tier A Local';
    if (hubCfg.canCallProgrammatic) {
      if (hubLoading) {
        statusPillClass = 'pill pill-gold';
        statusPillText = 'Syncing Hub...';
      } else if (hubOverview && hubOverview.connected) {
        statusPillClass = 'pill pill-ok';
        statusPillText = 'IAP ES256 Live';
      } else if (hubOverview && hubOverview.error) {
        statusPillClass = 'pill pill-err';
        statusPillText = 'Auth / Connection Error';
      } else {
        statusPillClass = 'pill pill-gold';
        statusPillText = 'Ready to Sync';
      }
    } else if (hubCfg.enabled) {
      statusPillClass = 'pill pill-gold';
      statusPillText = 'Browser Portal Only';
    }

    const headerActions = [];
    if (hubCfg.canCallProgrammatic) {
      headerActions.push(
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          'data-cta': 'hub-sync-now',
          text: hubLoading ? 'Syncing...' : 'Sync Hub',
          onClick: () => refreshHubOverview(false),
        })
      );
    }
    if (hubCfg.hubBaseUrl) {
      headerActions.push(
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'open-hub-web',
          text: 'Open Web Portal \u2197',
          onClick: () => openConfiguredHubPortal(hubCfg.hubBaseUrl),
        })
      );
    }
    headerActions.push(
      el('button', {
        type: 'button',
        className: 'btn',
        'data-cta': 'goto-hub-config',
        text: 'Configure Route',
        onClick: () => {
          activeTab = 'configurations';
          render();
        },
      })
    );

    const hubMe = hubOverview && hubOverview.connected && hubOverview.me ? hubOverview.me : null;
    const hubVersion = hubMe && typeof hubMe.hubVersion === 'string' ? hubMe.hubVersion : '';
    const hubBackend = hubMe && typeof hubMe.storageBackend === 'string' ? hubMe.storageBackend : '';
    const localSuiteVer = (state && state.suiteVersion) || '1.0.1';
    const hasHubSkew = Boolean(hubMe && (!hubVersion || hubVersion !== localSuiteVer));

    const nodes = [
      el('div', { className: 'card card-row' }, [
        el('div', null, [
          el('div', { className: 'header-actions', style: { marginBottom: '4px' } }, [
            el('h3', { className: 'card-title', text: 'Skill Sharing & Tier B Governance Console' }),
            el('span', { className: statusPillClass, text: statusPillText }),
            hubMe
              ? el('span', {
                  className: hasHubSkew ? 'pill pill-gold' : 'pill pill-soft',
                  text:
                    'Hub ' +
                    (hubVersion ? 'v' + hubVersion : 'pre-v1.0.1') +
                    (hubBackend ? ' · ' + hubBackend.toUpperCase() : ''),
                })
              : null,
          ]),
          el('p', { className: 'muted', text: modeSummary }),
          hubCfg.callerServiceAccount
            ? el('p', {
                className: 'muted',
                text:
                  'Keyless IAP Caller SA: ' +
                  hubCfg.callerServiceAccount +
                  (hubOverview && hubOverview.checkedAt ? ' · Last synced ' + String(hubOverview.checkedAt).replace('T', ' ').slice(0, 19) + ' UTC' : ''),
              })
            : null,
        ]),
        el('div', { className: 'header-actions' }, headerActions),
      ]),
    ];

    if (hasHubSkew) {
      nodes.push(
        el('div', {
          className: 'hub-notice',
          text:
            'Hub container (' +
            (hubVersion || 'legacy revision without /api/me version handshake') +
            ') differs from Orbit Admin v' +
            localSuiteVer +
            '. Run tier-b-agency-hub/deploy/upgrade-hub.sh --project ' +
            ctx.project +
            ' --region ' +
            ctx.region +
            ' to upgrade in place while preserving your GCS state bucket.',
        })
      );
    }

    if (hubCfg.canCallProgrammatic) {
      const qCount = hubOverview && Array.isArray(hubOverview.queue) ? hubOverview.queue.length : 0;
      const cCount = hubOverview && Array.isArray(hubOverview.catalog) ? hubOverview.catalog.length : 0;
      const bCount = hubOverview && hubOverview.bulletins && Array.isArray(hubOverview.bulletins.items) ? hubOverview.bulletins.items.length : 0;
      const aCount = hubOverview && Array.isArray(hubOverview.audit) ? hubOverview.audit.length : 0;
      const subTabs = [
        { id: 'queue', label: 'Approval Queue (' + qCount + ')' },
        { id: 'catalog', label: 'Approved Catalog (' + cCount + ')' },
        { id: 'bulletins', label: 'M-W-F Bulletins (' + bCount + ')' },
        { id: 'audit', label: 'Governance Audit Log (' + aCount + ')' },
        { id: 'deploy', label: 'Deploy Checklist' },
      ];
      nodes.push(
        el(
          'div',
          { className: 'chip-row' },
          subTabs.map((st) =>
            el('button', {
              type: 'button',
              className: 'btn' + (hubSubTab === st.id ? ' btn-primary' : ''),
              'data-cta': 'hub-sub-' + st.id,
              text: st.label,
              onClick: () => {
                hubSubTab = st.id;
                render();
              },
            })
          )
        ),
        renderLiveHubSubView(ctx, hub, launchPlaybook)
      );
    } else {
      nodes.push(
        buildDeployChecklistCard(ctx, hub, launchPlaybook),
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: 'Active Display-Only M-W-F Bulletins (' + bundledItems.length + ')' }),
          ...bundledItems.map((it) =>
            el('p', { className: 'muted', text: it.daySlot + ' (' + it.publishDate + ') · ' + it.badge + ' - ' + it.title })
          ),
        ])
      );
    }

    viewRoot.replaceChildren(...nodes);
  }

  async function saveAgencyConfig(cfgObj) {
    const r = await UI.apiPost('/api/agency-config/save', { config: cfgObj });
    if (r && r.ok) {
      hubOverview = null;
      telemetryState = { loading: false, error: '', data: null, key: '' };
      await loadState();
      UI.showToast('Saved validated agency-config.json.');
    } else {
      UI.showToast((r && r.error) || 'Save rejected.');
    }
  }

  function renderConfigurations() {
    if (window.OrbitConfigWizard) {
      const nodes = window.OrbitConfigWizard.render({
        state,
        brandInfo,
        rerender: render,
        onSave: saveAgencyConfig,
      });
      viewRoot.replaceChildren(...nodes);
      return;
    }
    viewRoot.replaceChildren(
      el('div', { className: 'card card-row' }, [
        el('div', null, [
          el('h3', { className: 'card-title', text: 'Restart Orbit Admin to Load the Configurations Wizard' }),
          el('p', {
            className: 'muted',
            text: 'The updated plugin files are installed on disk, but the running Orbit Admin sidecar process has not restarted yet to serve config_wizard_ui.js. Restart the orbit-admin sidecar and click Refresh.',
          }),
        ]),
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'config-chat-fallback',
          text: 'Guided Chat Interview \u2192',
          onClick: () =>
            UI.dispatchPrompt(
              '/ob-admin-configure-agency Walk me step-by-step through setting up my agency-config.json.',
              'Configure Agency'
            ),
        }),
      ])
    );
  }

  function renderPermissions() {
    const cfg = (state.agency && state.agency.config) || {};
    const sharing = cfg.skillSharing || {};
    const hub = cfg.enterpriseHub || {};
    viewRoot.replaceChildren(
      el('div', { className: 'card card-row' }, [
        el('div', null, [
          el('h3', { className: 'card-title', text: 'Strict Least-Privilege Deployer Profile' }),
          el('p', {
            className: 'muted',
            text: 'Authorized Principal: ' + ((cfg.gcp && cfg.gcp.authorizedPrincipal) || 'unset') + ' · Runtime SA: ' + ((cfg.gcp && cfg.gcp.runtimeServiceAccount) || 'unset'),
          }),
          el('p', {
            className: 'muted',
            text:
              'IAP Caller SA: ' +
              (hub.callerServiceAccount || 'unset') +
              ' · Locked controls: createServiceAccountIfMissing = false · skillSharing.requireAdminApproval = ' +
              String(sharing.requireAdminApproval !== false) +
              ' · allow3pModels = ' +
              String(Boolean(cfg.guardrails && cfg.guardrails.allow3pModels)),
          }),
        ]),
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'goto-configurations',
          text: 'Open Configurations Wizard \u2192',
          onClick: () => {
            activeTab = 'configurations';
            render();
          },
        }),
      ])
    );
  }

  function render() {
    document.querySelectorAll('.nav-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === activeTab);
    });
    if (!state) return;
    if (activeTab === 'admin') renderAdminHome();
    else if (activeTab === 'playbooks') renderPlaybooks();
    else if (activeTab === 'dashboards') renderDashboards();
    else if (activeTab === 'security') renderSecurity();
    else if (activeTab === 'tokenomics') renderTokenomics();
    else if (activeTab === 'approvals') renderApprovals();
    else if (activeTab === 'configurations') renderConfigurations();
    else if (activeTab === 'permissions') renderPermissions();
  }

  document.querySelectorAll('.nav-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (VALID_TABS.has(btn.dataset.tab)) {
        activeTab = btn.dataset.tab;
        render();
        if (activeTab === 'approvals' && isHubProgrammaticReady() && !hubOverview && !hubLoading) {
          refreshHubOverview(false);
        }
        if (activeTab === 'dashboards' && activeProject) {
          refreshAllDashboards(activeProject, telemetryWindowDays, false);
        }
        if (activeTab === 'security' && activeProject && !projectDashState.data && !projectDashState.loading) {
          refreshProjectDashboards(activeProject, telemetryWindowDays, false);
        }
      }
    });
  });

  projectSelect.addEventListener('change', () => {
    if (projectSelect.value === '__add__') {
      projectSelect.value = activeProject || '';
      activeTab = 'configurations';
      UI.showToast('Add or edit allowed GCP projects under Step 2 (Cloud & Guardrails).');
      render();
      return;
    }
    activeProject = projectSelect.value;
    datastoreFilter = '';
    render();
    if ((activeTab === 'dashboards' || activeTab === 'security') && activeProject) {
      refreshAllDashboards(activeProject, telemetryWindowDays, true);
    }
  });

  document.getElementById('btn-open-hub').addEventListener('click', () => {
    UI.openSiblingPanelHint(brandInfo.shortPrefix + ' Hub', { tabType: 'sidecarView', uri: 'sidecar://orbit-hub/orbit-hub/' });
  });
  document.getElementById('btn-refresh').addEventListener('click', async () => {
    await loadState();
    if (activeTab === 'approvals' && isHubProgrammaticReady()) {
      await refreshHubOverview(false);
    }
    if ((activeTab === 'dashboards' || activeTab === 'security') && activeProject) {
      refreshAllDashboards(activeProject, telemetryWindowDays, true);
    }
    const hubCfg = (state && state.hubConfig) || {};
    const cfg = (state && state.agency && state.agency.config) || {};
    const hasMirror = Boolean(
      (cfg.enterpriseHub && cfg.enterpriseHub.catalogMirrorUrl) ||
        (cfg.skillSharing && cfg.skillSharing.mode === 'git-repo' && cfg.skillSharing.gitRepo)
    );
    if (hubCfg.canCallProgrammatic || hasMirror) {
      const syRes = await UI.apiPost('/api/hub/sync-local', {});
      if (syRes && syRes.ok && syRes.sync && syRes.sync.synced) {
        const s = syRes.sync;
        UI.showToast(
          'Refreshed admin view · Synced ' +
            (s.totalApproved || 0) +
            ' approved skill' +
            (s.totalApproved === 1 ? '' : 's') +
            '.'
        );
        return;
      }
    }
    UI.showToast('Refreshed admin view.');
  });

  loadState();
})();
