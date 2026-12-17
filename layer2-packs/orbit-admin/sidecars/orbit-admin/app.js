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
  const VALID_TABS = new Set(['admin', 'playbooks', 'dashboards', 'sandboxes', 'security', 'tokenomics', 'approvals', 'configurations', 'permissions']);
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
  let configSubTab = 'agency';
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

  // Wave 4 Sandbox Fleet state
  let sandboxWindowHours = 24;
  let sandboxFleetState = { loading: false, error: '', data: null, key: '' };
  let sandboxPendingAction = null;
  let sandboxActionBusy = false;
  let sandboxAuditFilter = 'all';

  // Zero-gcloud Browser OAuth UI state (strictly status metadata; tokens NEVER enter DOM or storage)
  let authPendingUrl = '';
  let authClientSetupOpen = false;
  let authClientIdDraft = '';
  let authBusy = false;
  let authPollTimer = null;

  const viewRoot = document.getElementById('view-root');
  const projectSelect = document.getElementById('project-select');
  const authControlsEl = document.getElementById('auth-controls');
  const OAUTH_CLIENT_ID_RE = /^[0-9]{6,20}-[a-z0-9-]{8,80}\.apps\.googleusercontent\.com$/;

  function getAuthStatus() {
    return (state && state.authStatus && typeof state.authStatus === 'object') ? state.authStatus : {
      signedIn: false,
      browserSignedIn: false,
      email: '',
      source: 'none',
      pending: false,
      oauthConfigured: false,
      oauthClientId: '',
      wifProvider: '',
      lastError: '',
      diagnostics: [],
      caPathsLoaded: [],
      proxyDetected: false,
    };
  }

  function validateGoogleOAuthUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
    try {
      const u = new URL(rawUrl.trim());
      if (u.protocol !== 'https:' || u.hostname !== 'accounts.google.com' || u.pathname !== '/o/oauth2/v2/auth') {
        return '';
      }
      return u.toString();
    } catch {
      return '';
    }
  }

  function openGoogleOAuthUrl(rawUrl) {
    const safeUrl = validateGoogleOAuthUrl(rawUrl);
    if (!safeUrl) {
      UI.showToast('Blocked non-Google OAuth URL.');
      return false;
    }
    if (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.openExternal === 'function') {
      window.sidecar.ui.openExternal(safeUrl);
      UI.showToast('Opened Google sign-in in your browser (127.0.0.1 PKCE loopback).');
      return true;
    }
    if (typeof window.open === 'function') {
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
      UI.showToast('Opened Google sign-in in your browser.');
      return true;
    }
    UI.showToast('Copy the Google sign-in URL below to complete authentication.');
    return false;
  }

  function stopAuthPolling() {
    if (authPollTimer) {
      clearInterval(authPollTimer);
      authPollTimer = null;
    }
  }

  function startAuthPolling() {
    stopAuthPolling();
    if (typeof setInterval !== 'function') return;
    authPollTimer = setInterval(async () => {
      try {
        const res = await UI.apiGet('/api/auth/status');
        if (res && res.ok && res.authStatus) {
          if (state) state.authStatus = res.authStatus;
          if (res.authStatus.browserSignedIn) {
            stopAuthPolling();
            authPendingUrl = '';
            authClientSetupOpen = false;
            UI.showToast('Signed in as ' + (res.authStatus.email || 'admin') + ' (Browser OAuth, zero gcloud).');
            renderAuthControls();
            render();
            if (activeProject) refreshAllDashboards(activeProject, telemetryWindowDays, true);
            return;
          }
          if (!res.authStatus.pending) {
            stopAuthPolling();
            authPendingUrl = '';
            if (res.authStatus.lastError) UI.showToast(res.authStatus.lastError);
            renderAuthControls();
            render();
          }
        }
      } catch {
        stopAuthPolling();
      }
    }, 1500);
  }

  async function startGoogleBrowserSignIn(explicitClientId) {
    const auth = getAuthStatus();
    const cid = String(explicitClientId || '').trim();
    if (!cid && !auth.oauthConfigured) {
      authClientSetupOpen = true;
      authClientIdDraft = (state && state.agency && state.agency.config && state.agency.config.gcp && state.agency.config.gcp.oauthClientId) || '';
      UI.showToast('Enter your agency OAuth 2.0 Desktop Client ID to enable zero-gcloud sign-in.');
      render();
      return;
    }
    authBusy = true;
    renderAuthControls();
    try {
      const res = await UI.apiPost('/api/auth/browser/start', cid ? { clientId: cid } : {});
      if (res && res.authStatus && state) state.authStatus = res.authStatus;
      if (res && res.ok && res.authUrl) {
        const safeUrl = validateGoogleOAuthUrl(res.authUrl);
        if (!safeUrl) {
          UI.showToast('Received unexpected OAuth endpoint from sidecar.');
          return;
        }
        authPendingUrl = safeUrl;
        authClientSetupOpen = false;
        openGoogleOAuthUrl(safeUrl);
        startAuthPolling();
      } else {
        UI.showToast((res && res.error) || 'Could not start browser sign-in.');
      }
    } catch (err) {
      UI.showToast(formatBridgeError('/api/auth/browser/start', err));
    } finally {
      authBusy = false;
      renderAuthControls();
      render();
    }
  }

  async function cancelGoogleBrowserSignIn() {
    stopAuthPolling();
    authPendingUrl = '';
    try {
      const res = await UI.apiPost('/api/auth/browser/cancel', {});
      if (res && res.authStatus && state) state.authStatus = res.authStatus;
    } catch {}
    UI.showToast('Cancelled pending browser sign-in.');
    renderAuthControls();
    render();
  }

  async function signOutGoogleSession() {
    stopAuthPolling();
    authPendingUrl = '';
    authBusy = true;
    renderAuthControls();
    try {
      const res = await UI.apiPost('/api/auth/signout', { revoke: false });
      if (res && res.authStatus && state) state.authStatus = res.authStatus;
      projectDashState = { loading: false, error: '', data: null, key: '' };
      telemetryState = { loading: false, error: '', data: null, key: '' };
      sandboxFleetState = { loading: false, error: '', data: null, key: '' };
      hubOverview = null;
      UI.showToast('Signed out of Orbit Admin browser session (tokens cleared from process memory).');
    } catch (err) {
      UI.showToast(formatBridgeError('/api/auth/signout', err));
    } finally {
      authBusy = false;
      renderAuthControls();
      render();
    }
  }

  function renderAuthControls() {
    if (!authControlsEl) return;
    const auth = getAuthStatus();
    const items = [];
    if (auth.browserSignedIn) {
      items.push(
        el('span', {
          className: 'pill pill-ok',
          'data-auth-pill': 'browser-oauth',
          title: 'Signed in via zero-gcloud OAuth 2.0 PKCE loopback (in-memory only, never written to disk)',
          text: (auth.email || 'Signed in') + ' · Browser OAuth',
        }),
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'auth-signout',
          disabled: authBusy,
          text: authBusy ? 'Signing out...' : 'Sign out',
          onClick: () => signOutGoogleSession(),
        })
      );
    } else {
      if (auth.signedIn) {
        items.push(
          el('span', {
            className: 'pill pill-soft',
            'data-auth-pill': auth.source || 'session',
            title: 'Active workstation credential fallback (' + (auth.source || 'gcloud') + ')',
            text: (auth.email ? auth.email + ' · ' : '') + (auth.source || 'gcloud'),
          })
        );
      }
      items.push(
        el('button', {
          type: 'button',
          className: auth.pending ? 'btn btn-primary' : 'btn',
          'data-cta': 'auth-browser-signin',
          disabled: authBusy,
          title: 'Zero-gcloud OAuth 2.0 PKCE sign-in in Chrome/Edge (access token stays strictly in Node process memory)',
          text: auth.pending ? 'Waiting for Browser...' : authBusy ? 'Starting...' : 'Sign in with Google',
          onClick: () => startGoogleBrowserSignIn(),
        })
      );
    }
    authControlsEl.replaceChildren(...items);
  }

  function buildAuthBannerNode() {
    const auth = getAuthStatus();
    const parts = [];

    if (authPendingUrl || auth.pending) {
      parts.push(
        el('div', { className: 'card card-row', 'data-auth-banner': 'pending' }, [
          el('div', null, [
            el('strong', { text: 'Waiting for Google sign-in in your browser (127.0.0.1 PKCE loopback)...' }),
            el('div', {
              className: 'muted',
              text: 'Complete sign-in in Chrome or Edge. Access tokens remain strictly in local Node memory and are never written to disk.',
            }),
          ]),
          el('div', { className: 'header-actions' }, [
            authPendingUrl
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-primary',
                  'data-cta': 'auth-reopen-browser',
                  text: 'Open Browser Again',
                  onClick: () => openGoogleOAuthUrl(authPendingUrl),
                })
              : null,
            authPendingUrl
              ? el('button', {
                  type: 'button',
                  className: 'btn',
                  'data-cta': 'auth-copy-url',
                  text: 'Copy Sign-In URL',
                  onClick: () => UI.copyText(authPendingUrl, 'Copied Google OAuth sign-in URL.'),
                })
              : null,
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'auth-cancel-pending',
              text: 'Cancel',
              onClick: () => cancelGoogleBrowserSignIn(),
            }),
          ]),
        ])
      );
    }

    if (authClientSetupOpen) {
      const cidIn = el('input', {
        className: 'input',
        type: 'text',
        value: authClientIdDraft,
        placeholder: '123456789012-example.apps.googleusercontent.com',
        'aria-label': 'Agency OAuth 2.0 Desktop Client ID',
      });
      cidIn.addEventListener('input', (ev) => {
        authClientIdDraft = String(ev.target.value || '').trim();
      });
      parts.push(
        el('div', { className: 'card', 'data-auth-banner': 'setup' }, [
          el('div', { className: 'card-row', style: { marginBottom: '8px' } }, [
            el('div', null, [
              el('h3', { className: 'card-title', text: 'Configure Agency OAuth 2.0 Desktop Client ID (Zero-gcloud Sign-In)' }),
              el('p', {
                className: 'muted',
                text:
                  'Orbit Kit never hardcodes OAuth credentials. Paste your agency Google Cloud OAuth 2.0 Desktop Client ID below (or push gcp.oauthClientId via MDM agency-config.json) to sign in directly in Chrome/Edge with zero gcloud install and zero Python SSL issues. If your Desktop OAuth client also requires a client secret, set env ORBIT_ADMIN_OAUTH_CLIENT_SECRET or store it in a chmod 600 file at ~/.gemini/config/.orbit-admin-oauth-secret (never in agency-config.json).',
              }),
            ]),
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'auth-setup-close',
              text: 'Close',
              onClick: () => {
                authClientSetupOpen = false;
                render();
              },
            }),
          ]),
          el('div', { className: 'ask-bar', style: { marginBottom: '8px' } }, [
            cidIn,
            el('button', {
              type: 'button',
              className: 'btn btn-cta',
              'data-cta': 'auth-save-and-signin',
              text: 'Save Client ID & Sign In \u2192',
              onClick: async () => {
                const candidate = String(authClientIdDraft || cidIn.value || '').trim();
                if (!OAUTH_CLIENT_ID_RE.test(candidate)) {
                  UI.showToast('Enter a valid Google OAuth Desktop Client ID ending in .apps.googleusercontent.com.');
                  return;
                }
                const baseCfg = JSON.parse(JSON.stringify((state && state.agency && state.agency.config) || {}));
                baseCfg.gcp = Object.assign({}, baseCfg.gcp || {}, { oauthClientId: candidate });
                const saved = await UI.apiPost('/api/agency-config/save', { config: baseCfg });
                if (saved && saved.ok) {
                  state = saved;
                  renderAuthControls();
                  await startGoogleBrowserSignIn(candidate);
                } else {
                  UI.showToast((saved && saved.error) || 'Could not save Client ID; starting session directly.');
                  await startGoogleBrowserSignIn(candidate);
                }
              },
            }),
          ]),
          el('div', { className: 'header-actions' }, [
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'auth-open-config-step2',
              text: 'Edit in Configurations Wizard',
              onClick: () => {
                authClientSetupOpen = false;
                activeTab = 'configurations';
                configSubTab = 'agency';
                render();
              },
            }),
          ]),
        ])
      );
    }

    if (auth.lastError) {
      parts.push(el('div', { className: 'hub-notice hub-notice-err', 'data-auth-error': '1', text: auth.lastError }));
    }

    if (parts.length === 0) return null;
    return parts.length === 1 ? parts[0] : el('div', { className: 'wiz-stack' }, parts);
  }

  function buildDiagnosticsCard(diagList) {
    const list = Array.isArray(diagList) ? diagList.filter(Boolean) : [];
    const auth = getAuthStatus();
    if (list.length === 0) return null;
    const caSummary =
      Array.isArray(auth.caPathsLoaded) && auth.caPathsLoaded.length > 0
        ? 'Loaded CA bundles: ' + auth.caPathsLoaded.join(', ')
        : 'CA bundles: Node default roots (set NODE_EXTRA_CA_CERTS or place agency PEM at ~/.gemini/config/.corp-ca.pem if behind a TLS-inspecting proxy).';
    return el('details', { className: 'tele-details', open: 'open', 'data-diagnostics-panel': '1' }, [
      el('summary', { text: 'Live Diagnostics (' + list.length + ' TLS / Proxy / IAM notice' + (list.length === 1 ? '' : 's') + ')' }),
      el('div', { className: 'wiz-stack', style: { marginTop: '8px' } }, [
        ...list.map((msg) => el('div', { className: 'hub-notice hub-notice-err', text: msg })),
        el('div', { className: 'muted', text: caSummary + (auth.proxyDetected ? ' · HTTPS_PROXY detected.' : '') }),
      ]),
    ]);
  }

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

  function formatBridgeError(route, err) {
    const detail = err && err.message ? String(err.message).trim() : '';
    const base = detail ? route + ' failed: ' + detail : 'Unable to reach ' + route + '.';
    return base + ' Click Refresh or reload the Orbit Admin panel if the sidecar recently restarted.';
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
    } catch (err) {
      hubOverview = { ok: false, connected: false, error: formatBridgeError('/api/hub/overview', err) };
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
    } catch (err) {
      telemetryState = { loading: false, error: formatBridgeError('/api/hub/telemetry', err), data: null, key: reqKey };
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
    } catch (err) {
      projectDashState = { loading: false, error: formatBridgeError('/api/project/dashboards', err), data: null, key: reqKey };
    }
    render();
  }

  function refreshAllDashboards(proj, days, force) {
    if (isHubProgrammaticReady()) refreshLiveTelemetry(proj, days, force);
    refreshProjectDashboards(proj, days, force);
  }

  async function refreshSandboxFleet(proj, hours, force) {
    const targetProj = String(proj || activeProject || '').trim();
    const targetHours = [24, 168, 720].includes(Number(hours)) ? Number(hours) : 24;
    const reqKey = targetProj + '|' + targetHours;
    if (!PROJECT_RE.test(targetProj)) return;
    if (!force && sandboxFleetState.key === reqKey && sandboxFleetState.data) return;

    sandboxFleetState = {
      loading: true,
      error: '',
      data: sandboxFleetState.key === reqKey ? sandboxFleetState.data : null,
      key: reqKey,
    };
    render();
    try {
      const res = await UI.apiPost('/api/sandboxes/fleet', { projectId: targetProj, windowHours: targetHours });
      if (res && res.ok && res.summary) {
        sandboxFleetState = { loading: false, error: '', data: res, key: reqKey };
      } else {
        sandboxFleetState = {
          loading: false,
          error: (res && res.error) || 'Unable to query Wave 4 Cloud Sandboxes.',
          data: null,
          key: reqKey,
        };
      }
    } catch (err) {
      sandboxFleetState = { loading: false, error: formatBridgeError('/api/sandboxes/fleet', err), data: null, key: reqKey };
    }
    render();
  }

  async function executeSandboxControl(pending) {
    if (!pending || sandboxActionBusy) return;
    sandboxActionBusy = true;
    render();
    try {
      const res = await UI.apiPost('/api/sandboxes/control', {
        projectId: pending.projectId,
        zone: pending.zone,
        instanceName: pending.instanceName,
        action: pending.action,
        confirmed: true,
      });
      if (res && res.ok) {
        if (typeof res.auditLog === 'string' && state) state.auditLog = res.auditLog;
        sandboxPendingAction = null;
        if (sandboxFleetState.error) sandboxFleetState.error = '';
        UI.showToast(
          (pending.action === 'stop' ? 'Parking ' : 'Waking ') +
            pending.instanceName +
            ' (logged to admin_audit_log.md).'
        );
        setTimeout(() => refreshSandboxFleet(pending.projectId, sandboxWindowHours, true), 2500);
      } else {
        const errMsg = (res && res.error) || 'Sandbox control request failed.';
        sandboxFleetState.error = errMsg;
        UI.showToast(errMsg);
      }
    } catch (err) {
      const errMsg = formatBridgeError('/api/sandboxes/control', err);
      sandboxFleetState.error = errMsg;
      UI.showToast(errMsg);
    } finally {
      sandboxActionBusy = false;
      render();
    }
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
    if (v) v.textContent = 'PF-ORBIT-ADMIN · v' + (state.suiteVersion || '1.5.2');
    if (isHubProgrammaticReady()) {
      hubChecklistOpen = false;
    }
    syncProjectDropdown();
    renderAuthControls();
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

    const nodes = [];
    const authBanner = buildAuthBannerNode();
    if (authBanner) nodes.push(authBanner);
    nodes.push(
      el('div', { className: 'ask-bar' }, [
        askIn,
        el('button', { type: 'button', className: 'btn btn-cta', 'data-cta': 'admin-ask', text: 'Run Dry-Run \u2192', onClick: runAsk }),
      ])
    );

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
            'data-cta': 'goto-sandboxes',
            text: 'Sandbox Fleet',
            onClick: () => {
              activeTab = 'sandboxes';
              render();
              if (activeProject) refreshSandboxFleet(activeProject, sandboxWindowHours, false);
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
        pb.slug.includes('iam') || pb.slug.includes('wif') || pb.slug.includes('spend-cap') || pb.slug.includes('mdm')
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
            el('div', { className: 'tele-kpi-sub', text: (d.dataset || 'trace_link') + '._AllSpans (' + (d.windowDays || telemetryWindowDays) + 'd)' }),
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

    const dsRows = filtered.slice(0, 60).map((s) =>
      el('tr', null, [
        el('td', { text: s.displayName }),
        el('td', null, [el('span', { className: s.location === 'us' ? 'pill pill-gold' : 'pill pill-soft', text: s.location || 'global' })]),
        el('td', { text: s.id }),
        el('td', { text: s.engines }),
        el('td', { text: s.solutions || s.vertical }),
        el('td', null, [el('span', { className: s.sdpProtected ? 'pill pill-ok' : 'pill pill-soft', text: s.sdpProtected ? 'SDP On' : 'Standard' })]),
        el('td', { text: s.createdAt || '--' }),
      ])
    );

    const dsLocText =
      Array.isArray(ds.locations) && ds.locations.length > 0
        ? 'locations/' + ds.locations.join(' + ') + '/default_collection'
        : 'locations/global + us/default_collection';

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
          el('div', { className: 'tele-kpi-sub', text: dsLocText }),
        ]),
        el('div', { className: 'tele-kpi-card tele-kpi-gold' }, [
          el('div', { className: 'tele-kpi-label', text: 'Connected Engines' }),
          el('div', { className: 'tele-kpi-val', text: fmtExact(ds.engineCount || 0) }),
          el('div', { className: 'tele-kpi-sub', text: 'Search & Assistant apps (global + us)' }),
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
                el('th', { text: 'Location' }),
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

  function buildUserSpendCapsPrompt(projId) {
    const p = String(projId || activeProject || '<YOUR_PROJECT_ID>').trim() || '<YOUR_PROJECT_ID>';
    return (
      '/ob-admin-user-spend-caps Guide me step-by-step (read-only discovery first; print exact dry-run + rollback commands from assets/spend-cap/README.md and PAUSE for explicit confirmation before any mutation) through deploying a server-side cap, applied within minutes, for reseller or channel-billed project ' +
      p +
      '. Note: stores the user\'s email and usage totals; never prompts, code or responses. Start in ENFORCEMENT_MODE=monitor, check inference_response usage entries, warn if jsonPayload.output is present, list existing project deny policies, and verify roles/iam.denyAdmin at the organization level.'
    );
  }

  function buildLiveTelemetrySetupPrompt(projId, missingSources) {
    const p = String(projId || activeProject || '<YOUR_PROJECT_ID>').trim() || '<YOUR_PROJECT_ID>';
    const missingNote =
      Array.isArray(missingSources) && missingSources.length > 0
        ? ' Sources currently showing Setup: ' + missingSources.join(', ') + '.'
        : '';
    return (
      '/ob-admin-adoption-dashboard Guide me step-by-step through enabling 1-click Keyless Live GCP REST telemetry, per-user token logging, and spend caps for project ' +
      p +
      ' (zero service-account JSON keys).' +
      missingNote +
      ' Follow the 4-step safe admin protocol (always dry-run first and PAUSE for my explicit approval before any mutating command): ' +
      '(1) Read-only verify active auth (Orbit Admin "Sign in with Google" zero-gcloud PKCE session OR gcloud auth list --filter=status:ACTIVE --format="value(account)", gcloud config get-value project), required viewer roles (roles/serviceusage.serviceUsageConsumer alongside roles/viewer - or granular roles/run.viewer, roles/iam.securityReviewer, roles/bigquery.jobUser, roles/logging.viewer, roles/billing.viewer; note: roles/discoveryengine.viewer omits seat-license list permissions, so grant roles/discoveryengine.admin or a custom role with discoveryengine.userLicenses.list & discoveryengine.licenseConfigs.list to populate Managed Users / Provisioned Seats), and enabled APIs (discoveryengine, run, cloudresourcemanager, bigquery, logging, cloudbilling, billingbudgets). ' +
      '(2) Per-User Antigravity Token Logging: instruct me to enable Gemini Enterprise -> Settings -> AI developer tools -> Compliance settings -> Metadata logging (leave Prompts and responses logging OFF unless eDiscovery is approved), then print dry-run commands to route businessaicode.googleapis.com/inference_response to BigQuery via EITHER Option A (_Default Observability Analytics link: gcloud logging buckets update _Default --location=global --enable-analytics --project=' +
      p +
      ' && gcloud logging links create default_logs_link --bucket=_Default --location=global --project=' +
      p +
      ') OR Option B (>30d dedicated FinOps sink: bq mk --dataset --location=US ' +
      p +
      ':ai_token_analytics && gcloud logging sinks create ai-token-usage-bq-sink bigquery.googleapis.com/projects/' +
      p +
      '/datasets/ai_token_analytics --log-filter=\'logName="projects/' +
      p +
      '/logs/businessaicode.googleapis.com%2Finference_response"\' --use-partitioned-tables --project=' +
      p +
      ') plus rollback commands. ' +
      '(3) Cloud Trace _AllSpans Link: check gcloud logging links list --bucket=_Trace --location=global --project=' +
      p +
      '; if missing, print dry-run gcloud logging links create trace_link --bucket=_Trace --location=global --project=' +
      p +
      ' + rollback (gcloud logging links delete trace_link --bucket=_Trace --location=global --project=' +
      p +
      '). ' +
      '(4) Project Monthly Spend Caps OR Reseller Per-User Spend Caps: ' +
      'Option A (Direct Cloud Billing): print dry-run gcloud services enable billingbudgets.googleapis.com --project=' +
      p +
      ', guide me to Gemini Enterprise -> Usage & spend -> Usage -> Project monthly spend limit -> Set limit scoped to 1 project + Vertex AI (aiplatform.googleapis.com, Service ID C7E2-9256-1C43 - caps GE PayGo, Agent Platform, Antigravity & 3P Claude) plus optional Cloud Run (run.googleapis.com, 152E-C115-5142) and Limit any single-user\'s quota (Multiplier 1x-10x). ' +
      'Option B (Reseller or channel-billed projects where Cloud Billing per-user spend caps are unavailable): offer /ob-admin-user-spend-caps (log sink -> Pub/Sub -> Cloud Run -> Firestore agy-spend-caps -> security group -> IAM deny policy; a server-side cap, applied within minutes, starting in monitor mode; stores the user\'s email and usage totals; never prompts, code or responses). ' +
      '(5) Once verified, tell me to click "Refresh Live" in Orbit Admin -> Dashboards & Tokenomics.'
    );
  }

  function buildTokenomicsSetupPrompt(projId, tok) {
    const missing = [];
    if (!tok || !tok.baic || !tok.baic.available) missing.push('Per-User Token Logs (Metadata Logging -> BigQuery)');
    if (!tok || !tok.ge || !tok.ge.available) missing.push('trace_link._AllSpans');
    if (!tok || !tok.spendCaps || !tok.spendCaps.available || tok.spendCaps.status !== 'configured') {
      const capReason =
        tok && tok.spendCaps && (tok.spendCaps.status === 'permission-denied' || tok.spendCaps.status === 'no-billing')
          ? 'Project Spend Caps (billing viewer/reseller check - offer /ob-admin-user-spend-caps for reseller per-user caps)'
          : 'Project Monthly Spend Caps (billingbudgets.googleapis.com + aiplatform.googleapis.com, or /ob-admin-user-spend-caps on reseller-billed projects)';
      missing.push(capReason);
    }
    return buildLiveTelemetrySetupPrompt(projId, missing);
  }

  function buildScheduleIamSetupPrompt(projId, vmList, schedList) {
    const p = String(projId || activeProject || '<YOUR_PROJECT_ID>').trim() || '<YOUR_PROJECT_ID>';
    const vms = Array.isArray(vmList) && vmList.length > 0
      ? vmList.map((v) => v.name + ' (' + v.zone + ')').join(', ')
      : '<SANDBOX_VM_NAME> (<YOUR_ZONE>)';
    const schedNames = Array.isArray(schedList) && schedList.length > 0
      ? schedList.map((s) => s.name).join(', ')
      : 'orbit-sandbox-auto-stop';
    return (
      '/ob-admin-iam-drift-audit Guide me through fixing Compute Engine Instance Schedule IAM ("IAM Binding Needed") for project ' +
      p +
      ' (Schedule: ' +
      schedNames +
      '; Sandbox VM(s): ' +
      vms +
      '). Strictly follow the 4-step safe admin protocol: ' +
      '(1) Read-only lookup projectNumber (gcloud projects describe ' +
      p +
      ' --format="value(projectNumber)") and inspect current instance IAM (gcloud compute instances get-iam-policy <VM> --zone=<ZONE> --project=' +
      p +
      '). ' +
      '(2) Print the exact instance-scoped dry-run command granting service-<PROJECT_NUMBER>@compute-system.iam.gserviceaccount.com roles/compute.instanceAdmin.v1 on the sandbox VM(s) (gcloud compute instances add-iam-policy-binding ...) PLUS exact rollback (remove-iam-policy-binding). ' +
      '(3) PAUSE and wait for my explicit approval before running any mutating command. ' +
      '(4) Once approved and applied, tell me to click Refresh in Orbit Admin -> Sandbox Fleet to confirm "IAM Verified".'
    );
  }

  function renderDashboards() {
    const hubCfg = (state && state.hubConfig) || {};
    const snap = state.snapshot || {};
    const nodes = [];
    const authBanner = buildAuthBannerNode();
    if (authBanner) nodes.push(authBanner);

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

    if (projectDashState.data && projectDashState.data.sources) {
      const src = projectDashState.data.sources;
      const traceDs = src.traceDataset || 'trace_link';
      const deLocs = Array.isArray(src.discoveryEngineLocations) && src.discoveryEngineLocations.length > 0
        ? ' (' + src.discoveryEngineLocations.join(' + ') + ')'
        : '';
      const userCapsPillCls = !src.userCaps
        ? 'pill pill-gold'
        : src.userCapsStale
        ? 'pill pill-gold'
        : src.userCapsMode === 'enforce'
        ? 'pill pill-ok'
        : 'pill pill-soft';
      const userCapsPillText = !src.userCaps
        ? 'Setup: User Caps'
        : src.userCapsStale
        ? 'User Caps: service not reporting'
        : src.userCapsMode === 'enforce'
        ? 'Live: User Caps (Blocking On)'
        : src.userCapsMode === 'monitor'
        ? 'Live: User Caps (Metering Only)'
        : 'Live: User Caps (Mode Unknown)';
      const sourcePills = [
        el('span', { className: src.discoveryEngine ? 'pill pill-ok' : 'pill pill-gold', text: (src.discoveryEngine ? 'Live: ' : 'Setup: ') + 'Discovery Engine' + deLocs }),
        el('span', { className: src.cloudRun ? 'pill pill-ok' : 'pill pill-gold', text: (src.cloudRun ? 'Live: ' : 'Setup: ') + 'Cloud Run' }),
        el('span', { className: src.iamPolicy ? 'pill pill-ok' : 'pill pill-gold', text: (src.iamPolicy ? 'Live: ' : 'Setup: ') + 'IAM Policy' }),
        el('span', { className: src.traceBigQuery ? 'pill pill-ok' : 'pill pill-gold', text: (src.traceBigQuery ? 'Live: ' : 'Setup: ') + traceDs + '._AllSpans' }),
        el('span', { className: src.perUserTokenLogs ? 'pill pill-ok' : 'pill pill-gold', text: (src.perUserTokenLogs ? 'Live: ' : 'Setup: ') + 'Per-User Tokens' }),
        el('span', { className: src.spendCaps ? 'pill pill-ok' : 'pill pill-gold', text: (src.spendCaps ? 'Live: ' : 'Setup: ') + 'Spend Caps' }),
        el('span', { className: userCapsPillCls, text: userCapsPillText }),
        el('span', { className: src.billing ? 'pill pill-ok' : 'pill pill-gold', text: (src.billing ? 'Live: ' : 'Setup: ') + 'Billing' }),
      ];
      const traceFixCmd =
        'gcloud logging links create trace_link --bucket=_Trace --location=global --project=' + (activeProject || 'YOUR_PROJECT_ID');
      const missingSources = [];
      if (!src.discoveryEngine) missingSources.push('Discovery Engine');
      if (!src.cloudRun) missingSources.push('Cloud Run');
      if (!src.iamPolicy) missingSources.push('IAM Policy');
      if (!src.traceBigQuery) missingSources.push(traceDs + '._AllSpans');
      if (!src.perUserTokenLogs) missingSources.push('Per-User Tokens');
      if (!src.spendCaps) missingSources.push('Spend Caps');
      if (!src.billing) missingSources.push('Billing');
      const secSum = (projectDashState.data.sections && projectDashState.data.sections.securitySummary) || {};
      const adSum = (projectDashState.data.sections && projectDashState.data.sections.adoption) || {};
      nodes.push(
        el('div', { className: 'card', style: { padding: '12px 14px' } }, [
          el('div', { className: 'card-row', style: { gap: '8px', flexWrap: 'wrap' } }, [
            el('div', { className: 'sb-badge-row' }, sourcePills),
            el('div', { className: 'header-actions' }, [
              el('span', {
                className: 'muted',
                text:
                  'Bi-Modal Scoreboard: ' +
                  (adSum.activationPct || 0) +
                  '% GE Assigned · ' +
                  fmtExact(adSum.active30dUsers || 0) +
                  ' 30d Active · ' +
                  fmtExact(adSum.cloudRunServiceCount || 0) +
                  ' Zone 2 Apps' +
                  (secSum.iamAvailable ? ' · ' + fmtExact(secSum.primitiveBindings || 0) + ' Primitive IAM' : ''),
              }),
              el('button', {
                type: 'button',
                className: missingSources.length > 0 ? 'btn btn-primary' : 'btn',
                'data-cta': 'setup-live-telemetry',
                text: 'Set Up Live Telemetry \u2192',
                onClick: () =>
                  UI.dispatchPrompt(
                    buildLiveTelemetrySetupPrompt(activeProject, missingSources),
                    'Live Telemetry Setup'
                  ),
              }),
              !src.traceBigQuery
                ? el('button', {
                    type: 'button',
                    className: 'btn',
                    'data-cta': 'copy-trace-link-cmd',
                    text: 'Copy _AllSpans Link Cmd',
                    onClick: () => UI.copyText(traceFixCmd, 'Copied dry-run gcloud logging links create command.'),
                  })
                : null,
              el('button', {
                type: 'button',
                className: 'btn',
                'data-cta': 'refresh-project-dash-bar',
                text: projectDashState.loading ? 'Refreshing...' : 'Refresh Live',
                onClick: () => refreshProjectDashboards(activeProject, telemetryWindowDays, true),
              }),
            ]),
          ]),
        ])
      );
    }

    if (projectDashState.loading && !projectDashState.data) {
      nodes.push(
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: DASH_SUBTABS.find((x) => x.id === dashSub).label + ' · ' + (activeProject || 'No project selected') }),
          el('p', { className: 'muted', text: 'Loading live read-only project metrics (Discovery Engine, Cloud Billing, Cloud Run, and OTel _AllSpans) for ' + (activeProject || 'project') + '...' }),
        ])
      );
    } else if (projectDashState.data && projectDashState.data.sections) {
      nodes.push(renderProjectSubDashboard(dashSub, projectDashState.data, telemetryState.data));
      const diagNode = buildDiagnosticsCard(projectDashState.data.diagnostics);
      if (diagNode) nodes.push(diagNode);
    } else {
      nodes.push(
        el('div', { className: 'card' }, [
          el('div', { className: 'card-row' }, [
            el('h3', { className: 'card-title', text: DASH_SUBTABS.find((x) => x.id === dashSub).label + ' · ' + (activeProject || 'No project selected') }),
            el('div', { className: 'header-actions' }, [
              el('button', {
                type: 'button',
                className: projectDashState.error ? 'btn btn-primary' : 'btn',
                'data-cta': 'dash-browser-signin',
                text: 'Sign in with Google',
                onClick: () => startGoogleBrowserSignIn(),
              }),
              el('button', {
                type: 'button',
                className: 'btn',
                'data-cta': 'setup-live-telemetry-empty',
                text: 'Set Up Live Telemetry \u2192',
                onClick: () =>
                  UI.dispatchPrompt(buildLiveTelemetrySetupPrompt(activeProject, []), 'Live Telemetry Setup'),
              }),
              activeProject
                ? el('button', {
                    type: 'button',
                    className: projectDashState.error ? 'btn' : 'btn btn-primary',
                    'data-cta': 'load-project-dash',
                    text: 'Load Live Project Metrics',
                    onClick: () => refreshProjectDashboards(activeProject, telemetryWindowDays, true),
                  })
                : null,
            ]),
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

  function buildMetricBar(label, pctVal) {
    const hasVal = pctVal !== null && pctVal !== undefined && Number.isFinite(Number(pctVal));
    const pct = hasVal ? Math.max(0, Math.min(100, Number(pctVal))) : 0;
    const fillCls = pct >= 85 ? 'sb-bar-fill sb-bar-fill-crit' : pct >= 70 ? 'sb-bar-fill sb-bar-fill-warn' : 'sb-bar-fill';
    return el('div', { className: 'sb-bar-row' }, [
      el('span', { className: 'sb-bar-lbl', text: label }),
      el('div', { className: 'sb-bar-track' }, [
        el('div', { className: fillCls, style: { width: (hasVal ? pct : 0) + '%' } }),
      ]),
      el('span', { className: 'sb-bar-val', text: hasVal ? pct.toFixed(0) + '%' : '--' }),
    ]);
  }

  function renderSandboxFleet() {
    const gcp = (state.agency && state.agency.config && state.agency.config.gcp) || {};
    const region = gcp.region || 'us-east4';
    const zone = region + '-a';
    const projId = activeProject || 'YOUR_PROJECT_ID';
    const fleet = sandboxFleetState.data;
    const sum = (fleet && fleet.summary) || {};
    const instances = (fleet && Array.isArray(fleet.instances) ? fleet.instances : []);
    const schedules = (fleet && Array.isArray(fleet.schedules) ? fleet.schedules : []);
    const iapSessions = (fleet && Array.isArray(fleet.iapSessions) ? fleet.iapSessions : []);
    const auditEvents = (fleet && Array.isArray(fleet.auditEvents) ? fleet.auditEvents : []);
    const natDests = (fleet && Array.isArray(fleet.natTopDestinations) ? fleet.natTopDestinations : []);
    const checkedLabel = fleet && fleet.checkedAt ? String(fleet.checkedAt).replace('T', ' ').slice(0, 19) + ' UTC' : '';

    const nodes = [];

    // 1. Header & Controls Bar
    const winBtns = [
      { hrs: 24, label: '24h' },
      { hrs: 168, label: '7d' },
      { hrs: 720, label: '30d' },
    ].map((w) =>
      el('button', {
        type: 'button',
        className: 'btn' + (sandboxWindowHours === w.hrs ? ' btn-primary' : ''),
        'data-cta': 'sandbox-window-' + w.hrs,
        text: w.label,
        onClick: () => {
          sandboxWindowHours = w.hrs;
          if (activeProject) refreshSandboxFleet(activeProject, sandboxWindowHours, true);
          else render();
        },
      })
    );

    nodes.push(
      el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('div', null, [
            el('h3', { className: 'card-title', text: 'Wave 4 Cloud Sandbox Fleet · ' + (activeProject || 'Select Project') }),
            el('p', {
              className: 'muted',
              text: 'Live zero-trust posture, Ops Agent host health, IAP/OS Login sessions, auditd telemetry, NAT egress, and gated Wake/Park controls.',
            }),
          ]),
          el('div', { className: 'header-actions' }, [
            ...winBtns,
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              'data-cta': 'refresh-sandbox-fleet',
              text: sandboxFleetState.loading ? 'Scanning...' : 'Refresh Fleet',
              onClick: () => {
                if (!activeProject) {
                  UI.showToast('Select or configure a GCP project first.');
                  return;
                }
                refreshSandboxFleet(activeProject, sandboxWindowHours, true);
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-cta',
              'data-cta': 'deploy-sandbox-dryrun',
              text: 'Deploy Sandbox (Dry-Run) \u2192',
              onClick: () =>
                UI.dispatchPrompt(
                  'Run wave4-cloud-sandbox/deploy/deploy-sandbox.sh in dry-run mode for project ' +
                    projId +
                    ' (region ' +
                    region +
                    ', zone ' +
                    zone +
                    ', --stop-schedule "0 19 * * *") and show the exact plan and rollback commands before applying.',
                  'Wave 4 Sandbox Dry-Run'
                ),
            }),
          ]),
        ]),
        fleet && checkedLabel
          ? el('div', { className: 'hub-status-meta', style: { marginTop: '8px' } }, [
              el('span', { className: 'pill pill-ok', text: 'LIVE GCP REST · ' + checkedLabel }),
              el('span', { text: 'Filter: labels.wave=wave4-cloud-sandbox · Window: Last ' + sandboxWindowHours + 'h' }),
            ])
          : null,
        sandboxFleetState.error
          ? el('div', { className: 'hub-notice hub-notice-err', text: sandboxFleetState.error })
          : null,
        fleet && Array.isArray(fleet.warnings) && fleet.warnings.length > 0
          ? el('div', { className: 'hub-notice', text: 'Partial telemetry notes: ' + fleet.warnings.join(' · ') })
          : null,
      ])
    );

    // 2. Inline 2-Step Confirmation Bar (Zero native confirm/alert)
    if (sandboxPendingAction) {
      const pa = sandboxPendingAction;
      const isStop = pa.action === 'stop';
      const verb = isStop ? 'Park ($0/hr compute)' : 'Wake (Start VM)';
      const rollback = 'gcloud compute instances ' + (isStop ? 'start' : 'stop') + ' ' + pa.instanceName + ' --project=' + pa.projectId + ' --zone=' + pa.zone + ' --quiet';
      nodes.push(
        el('div', { className: 'sb-confirm-bar' }, [
          el('div', null, [
            el('div', {
              style: { fontWeight: '700', fontSize: '12.5px' },
              text: 'Confirm Sandbox Action: ' + verb + ' -> ' + pa.instanceName + ' (' + pa.zone + ')',
            }),
            el('div', {
              className: 'muted',
              style: { marginTop: '2px' },
              text: 'Verified label wave=wave4-cloud-sandbox. Logged automatically to admin_audit_log.md. Rollback: ' + rollback,
            }),
          ]),
          el('div', { className: 'header-actions' }, [
            el('button', {
              type: 'button',
              className: isStop ? 'btn btn-danger' : 'btn btn-cta',
              'data-cta': 'confirm-sandbox-action',
              disabled: sandboxActionBusy,
              text: sandboxActionBusy ? 'Executing...' : isStop ? 'Confirm Park Now' : 'Confirm Wake Now',
              onClick: () => executeSandboxControl(pa),
            }),
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'cancel-sandbox-action',
              disabled: sandboxActionBusy,
              text: 'Cancel',
              onClick: () => {
                sandboxPendingAction = null;
                render();
              },
            }),
          ]),
        ])
      );
    }

    // 3. Loading / Unloaded State
    if (sandboxFleetState.loading && !fleet) {
      nodes.push(
        el('div', { className: 'card' }, [
          el('p', {
            className: 'muted',
            text: 'Querying Compute Engine instances, Resource Policies, Cloud Monitoring hostmetrics, IAP logs, auditd streams, and Cloud NAT flows for ' + projId + '...',
          }),
        ])
      );
      viewRoot.replaceChildren(...nodes);
      return;
    }

    if (!fleet) {
      nodes.push(
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: 'Ready to Inspect Wave 4 Cloud Sandboxes' }),
          el('p', {
            className: 'muted',
            text: activeProject
              ? 'Click Refresh Fleet to query live Wave 4 sandboxes in ' + activeProject + ' using your active workstation gcloud / ADC session.'
              : 'Select an allowed GCP project in the header dropdown (or configure one in Configurations -> Step 2) to view live sandboxes.',
          }),
        ])
      );
      viewRoot.replaceChildren(...nodes);
      return;
    }

    // 4. Fleet KPI Strip
    const totalSb = Number(sum.totalSandboxes || 0);
    const runSb = Number(sum.runningCount || 0);
    const parkSb = Number(sum.parkedCount || 0);
    const passSb = Number(sum.posturePassedCount || 0);
    const integFail = Number(sum.integrityFailCount || 0);
    const tamperAlerts = Number(sum.tamperAlertCount || 0);

    nodes.push(
      el('div', { className: 'tele-kpi-grid' }, [
        el('div', { className: 'tele-kpi-card' }, [
          el('div', { className: 'tele-kpi-label', text: 'Wave 4 Sandboxes' }),
          el('div', { className: 'tele-kpi-val', text: runSb + ' Running · ' + parkSb + ' Parked' }),
          el('div', {
            className: 'tele-kpi-sub',
            text:
              totalSb === 0
                ? 'No wave4-cloud-sandbox VMs deployed yet'
                : 'Burn: $' + Number(sum.currentBurnHourlyUsd || 0).toFixed(2) + '/hr · Est. $' + fmtExact(sum.monthlySavingsEstUsd || 0) + '/mo saved via parking',
          }),
        ]),
        el('div', { className: 'tele-kpi-card ' + (passSb === totalSb && integFail === 0 ? 'tele-kpi-green' : 'tele-kpi-rust') }, [
          el('div', { className: 'tele-kpi-label', text: 'Zero-Trust Posture' }),
          el('div', { className: 'tele-kpi-val', text: passSb + '/' + totalSb + ' Compliant' }),
          el('div', {
            className: 'tele-kpi-sub',
            text:
              integFail > 0
                ? integFail + ' Shielded VM boot integrity failure(s)!'
                : (sum.integrityPassCount || 0) + ' Shielded boot PASS · ' + (sum.scheduledCount || 0) + ' auto-stop schedule(s)',
          }),
        ]),
        el('div', { className: 'tele-kpi-card tele-kpi-gold' }, [
          el('div', { className: 'tele-kpi-label', text: 'IAP & SSH Access (' + sandboxWindowHours + 'h)' }),
          el('div', { className: 'tele-kpi-val', text: fmtExact(sum.iapEventsCount || 0) + ' Events' }),
          el('div', { className: 'tele-kpi-sub', text: fmtExact(sum.uniqueIapPrincipals || 0) + ' unique OS Login / IAP principal(s)' }),
        ]),
        el('div', { className: 'tele-kpi-card ' + (tamperAlerts > 0 ? 'tele-kpi-rust' : '') }, [
          el('div', { className: 'tele-kpi-label', text: 'Audit & NAT Egress (' + sandboxWindowHours + 'h)' }),
          el('div', { className: 'tele-kpi-val', text: fmtExact(sum.auditEventsCount || 0) + ' Host Logs' }),
          el('div', {
            className: 'tele-kpi-sub',
            text: tamperAlerts + ' identity-file tamper alert(s) · ' + fmtExact(sum.natDestinationsCount || 0) + ' NAT dest(s)',
          }),
        ]),
      ])
    );

    // 5. Sandbox Inventory & Compliance Table
    const instRows = instances.map((vm) => {
      const isRunning = vm.status === 'RUNNING';
      const p = vm.posture || {};
      const m = vm.metrics || {};
      const badges = [
        el('span', { className: p.noPublicIp ? 'pill pill-ok' : 'pill pill-err', text: p.noPublicIp ? 'No Public IP' : 'PUBLIC IP' }),
        el('span', { className: p.shieldedVm ? 'pill pill-ok' : 'pill pill-err', text: p.shieldedVm ? 'Shielded VM' : 'Unshielded' }),
        el('span', { className: p.osLogin ? 'pill pill-ok' : 'pill pill-err', text: p.osLogin ? 'OS Login' : 'No OS Login' }),
        el('span', { className: p.dedicatedSa ? 'pill pill-ok' : 'pill pill-err', text: p.dedicatedSa ? 'Least-Priv SA' : 'Default SA' }),
      ];
      if (p.cmek) badges.push(el('span', { className: 'pill pill-ok', text: 'CMEK' }));
      if (p.confidentialCompute) badges.push(el('span', { className: 'pill pill-ok', text: 'AMD SEV' }));
      if (p.hasSchedule) {
        const sc = vm.schedules[0];
        const iamTag = p.scheduleIamReady === true ? 'Auto-Stop Sched (IAM OK)' : p.scheduleIamReady === false ? 'Auto-Stop Sched (IAM Check)' : 'Auto-Stop Sched';
        badges.push(
          el('span', {
            className: p.scheduleIamReady === true ? 'pill pill-ok' : 'pill pill-gold',
            title: sc && sc.vmStopSchedule ? 'Stop CRON: ' + sc.vmStopSchedule + ' (' + sc.timeZone + ')' : 'Attached Instance Schedule',
            text: iamTag,
          })
        );
      }

      const healthEl = el('div', { className: 'sb-metric-stack' }, [
        buildMetricBar('CPU', m.cpuPct),
        buildMetricBar('MEM', m.memPct),
        buildMetricBar('DSK', m.diskPct),
      ]);

      const actionBtn = isRunning
        ? el('button', {
            type: 'button',
            className: 'btn btn-danger',
            'data-cta': 'park-sandbox-' + vm.name,
            text: 'Park ($0/hr)',
            onClick: () => {
              sandboxPendingAction = { projectId: fleet.projectId, zone: vm.zone, instanceName: vm.name, action: 'stop' };
              render();
            },
          })
        : el('button', {
            type: 'button',
            className: 'btn btn-primary',
            'data-cta': 'wake-sandbox-' + vm.name,
            text: 'Wake VM',
            onClick: () => {
              sandboxPendingAction = { projectId: fleet.projectId, zone: vm.zone, instanceName: vm.name, action: 'start' };
              render();
            },
          });

      const sshCopyBtn = el('button', {
        type: 'button',
        className: 'btn',
        'data-cta': 'copy-ssh-' + vm.name,
        title: 'Copy Antigravity SSH Host alias command',
        text: 'Copy SSH',
        onClick: () => UI.copyText('ssh ' + vm.name, 'Copied: ssh ' + vm.name),
      });

      return el('tr', null, [
        el('td', null, [
          el('div', { style: { fontWeight: '600' }, text: vm.name }),
          el('div', { className: 'muted', text: vm.zone + ' · ' + vm.machineType + ' · idle ' + vm.idleMinutes + 'm' }),
        ]),
        el('td', null, [
          el('span', { className: isRunning ? 'pill pill-ok' : 'pill pill-soft', text: isRunning ? 'RUNNING' : vm.status + ' · $0/hr' }),
          el('div', { className: 'muted', style: { marginTop: '3px' }, text: 'IP: ' + vm.privateIp }),
          !isRunning && vm.lastParkReason
            ? el('div', { className: 'muted', style: { marginTop: '2px', fontSize: '11px' }, title: vm.lastParkReason, text: vm.lastParkReason.slice(0, 56) })
            : null,
        ]),
        el('td', null, [el('div', { className: 'sb-badge-row' }, badges)]),
        el('td', null, [healthEl]),
        el('td', null, [el('div', { className: 'header-actions', style: { gap: '6px', flexWrap: 'wrap' } }, [actionBtn, sshCopyBtn])]),
      ]);
    });

    nodes.push(
      el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('h3', { className: 'card-title', text: 'Sandbox Fleet Inventory & Compliance Posture (' + instances.length + ')' }),
          el('span', { className: 'muted', text: 'Ops Agent metrics show last recorded sample within 24h' }),
        ]),
        instRows.length > 0
          ? el('div', { className: 'sb-table-wrap' }, [
              el('table', { className: 'data-table' }, [
                el('thead', null, [
                  el('tr', null, [
                    el('th', { text: 'Sandbox / Spec' }),
                    el('th', { text: 'State & Private IP' }),
                    el('th', { text: 'Zero-Trust Controls' }),
                    el('th', { text: 'Host Health (24h)' }),
                    el('th', { text: 'Gated Control' }),
                  ]),
                ]),
                el('tbody', null, instRows),
              ]),
            ])
          : el('div', { className: 'hub-notice' }, [
              el('span', {
                text: 'No Wave 4 Cloud Sandboxes found in ' + fleet.projectId + '. Click Deploy Sandbox (Dry-Run) above to preview provisioning.',
              }),
            ]),
      ])
    );

    // 6. Native GCE Auto-Stop Schedules Card
    const schedCmd =
      'bash wave4-cloud-sandbox/deploy/deploy-sandbox.sh --project ' +
      fleet.projectId +
      ' --region ' +
      region +
      ' --zone ' +
      zone +
      ' --stop-schedule "0 19 * * *" --schedule-timezone America/Los_Angeles';
    const schedRows = schedules.map((s) =>
      el('tr', null, [
        el('td', { text: s.name }),
        el('td', { text: s.region }),
        el('td', { text: s.vmStopSchedule || '--' }),
        el('td', { text: s.vmStartSchedule || '--' }),
        el('td', { text: s.timeZone }),
        el('td', null, [
          el('div', { className: 'sb-badge-row' }, [
            el('span', { className: 'pill pill-ok', text: s.status }),
            s.iamReady === true
              ? el('span', { className: 'pill pill-ok', text: 'IAM Verified' })
              : s.iamReady === false
              ? el('span', {
                  className: 'pill pill-gold',
                  title: 'Grant compute-system SA roles/compute.instanceAdmin.v1 on the VM so GCP daily stop executes automatically.',
                  text: 'IAM Binding Needed',
                })
              : null,
          ]),
        ]),
      ])
    );
    const needsScheduleIam = schedules.some((s) => s.iamReady === false);
    const vmsMissingScheduleIam = instances.filter((vm) => vm.posture && vm.posture.scheduleIamReady === false);
    const schedsNeedingIam = schedules.filter((s) => s.iamReady === false);
    nodes.push(
      el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('div', null, [
            el('h3', { className: 'card-title', text: 'Compute Engine Auto-Stop Instance Schedules (' + schedules.length + ')' }),
            el('p', {
              className: 'muted',
              text: 'Hard cloud-level evening auto-stop backstop paired with the SSH-only 60-minute systemd idle watchdog.',
            }),
          ]),
          el('div', { className: 'header-actions' }, [
            needsScheduleIam
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-primary',
                  'data-cta': 'setup-schedule-iam-dryrun',
                  text: 'Set Up Schedule IAM (Dry-Run) \u2192',
                  onClick: () =>
                    UI.dispatchPrompt(
                      buildScheduleIamSetupPrompt(
                        fleet.projectId,
                        vmsMissingScheduleIam.length > 0 ? vmsMissingScheduleIam : instances,
                        schedsNeedingIam
                      ),
                      'Sandbox Schedule IAM Setup'
                    ),
                })
              : null,
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'copy-schedule-dryrun',
              text: 'Copy Schedule Dry-Run',
              onClick: () => UI.copyText(schedCmd, 'Copied Instance Schedule dry-run command.'),
            }),
          ]),
        ]),
        schedRows.length > 0
          ? el('table', { className: 'data-table' }, [
              el('thead', null, [
                el('tr', null, [
                  el('th', { text: 'Policy Name' }),
                  el('th', { text: 'Region' }),
                  el('th', { text: 'Daily Stop CRON' }),
                  el('th', { text: 'Start CRON' }),
                  el('th', { text: 'Timezone' }),
                  el('th', { text: 'Status' }),
                ]),
              ]),
              el('tbody', null, schedRows),
            ])
          : el('p', { className: 'muted', text: 'No Compute Engine instance schedules found yet. Use --stop-schedule "0 19 * * *" to attach a daily 7:00 PM backstop.' }),
      ])
    );

    // 7. Two-Column Monitoring: IAP/SSH Sessions + Cloud NAT Egress Top Talkers
    const iapRows = iapSessions.slice(0, 10).map((s) =>
      el('tr', null, [
        el('td', { style: { whiteSpace: 'nowrap', fontSize: '11.5px' }, text: s.timestamp.slice(5) }),
        el('td', null, [
          el('div', { style: { fontWeight: '600', fontSize: '11.5px', wordBreak: 'break-all' }, text: s.principal }),
          el('div', { className: 'muted', style: { fontSize: '11px' }, text: s.target }),
        ]),
        el('td', { style: { fontSize: '11.5px', wordBreak: 'break-word' }, text: s.method }),
      ])
    );
    const natBarItems = natDests.slice(0, 8).map((n, idx) => ({
      label: n.destIp + ':' + n.destPort,
      value: n.connections,
      displayValue: fmtExact(n.connections) + ' conn',
      color: MODEL_COLORS[idx % MODEL_COLORS.length],
    }));

    nodes.push(
      el('div', { className: 'sb-two-col' }, [
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: 'IAP & OS Login Access Feed (' + iapSessions.length + ')' }),
          iapRows.length > 0
            ? el('div', { className: 'sb-table-wrap' }, [
                el('table', { className: 'data-table' }, [
                  el('thead', null, [
                    el('tr', null, [
                      el('th', { text: 'UTC' }),
                      el('th', { text: 'Principal / Target' }),
                      el('th', { text: 'Access Method' }),
                    ]),
                  ]),
                  el('tbody', null, iapRows),
                ]),
              ])
            : el('p', { className: 'muted', text: 'No IAP or SSH publickey session logs recorded in the selected window.' }),
        ]),
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: 'Cloud NAT Outbound Top Destinations (' + natDests.length + ')' }),
          natBarItems.length > 0
            ? buildHorizontalBarsSvg(natBarItems, 'Cloud NAT Outbound Connections')
            : el('p', { className: 'muted', text: 'No logged Cloud NAT outbound flows recorded in the selected window.' }),
        ]),
      ])
    );

    // 8. Live Host Security & Auditd Event Stream
    const filterOpts = [
      { id: 'all', label: 'All (' + auditEvents.length + ')' },
      { id: 'integrity', label: 'Integrity (' + auditEvents.filter((e) => e.stream === 'integrity').length + ')' },
      { id: 'auditd', label: 'auditd (' + auditEvents.filter((e) => e.stream === 'auditd').length + ')' },
      { id: 'auth', label: 'auth (' + auditEvents.filter((e) => e.stream === 'auth').length + ')' },
      { id: 'lifecycle', label: 'lifecycle (' + auditEvents.filter((e) => e.stream === 'lifecycle').length + ')' },
    ];
    const filteredLogs =
      sandboxAuditFilter === 'all' ? auditEvents : auditEvents.filter((e) => e.stream === sandboxAuditFilter);
    const logRows = filteredLogs.slice(0, 20).map((e) => {
      const badgeCls =
        e.stream === 'integrity'
          ? e.message.includes('FAIL')
            ? 'pill pill-err'
            : 'pill pill-ok'
          : e.message.includes('orbit_identity_config')
          ? 'pill pill-err'
          : 'pill pill-soft';
      return el('tr', null, [
        el('td', { text: e.timestamp }),
        el('td', null, [el('span', { className: badgeCls, text: e.stream })]),
        el('td', { className: 'sb-log-msg', text: e.message }),
      ]);
    });
    const auditCliCmd =
      'gcloud logging read \'logName:"orbit_auditd" OR logName:"orbit_auth" OR logName:"orbit_lifecycle" OR logName:"shielded_vm_integrity"\' --project=' +
      fleet.projectId +
      ' --limit=25 --format=\'table(timestamp,logName.basename(),jsonPayload.message)\'';

    nodes.push(
      el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('h3', { className: 'card-title', text: 'Host Linux auditd, Auth & Shielded Integrity Stream' }),
          el('button', {
            type: 'button',
            className: 'btn',
            'data-cta': 'copy-audit-query',
            text: 'Copy gcloud Audit Query',
            onClick: () => UI.copyText(auditCliCmd, 'Copied read-only Cloud Logging audit query.'),
          }),
        ]),
        el(
          'div',
          { className: 'sb-filter-row' },
          filterOpts.map((f) =>
            el('button', {
              type: 'button',
              className: 'btn' + (sandboxAuditFilter === f.id ? ' btn-primary' : ''),
              'data-cta': 'sandbox-log-filter-' + f.id,
              text: f.label,
              onClick: () => {
                sandboxAuditFilter = f.id;
                render();
              },
            })
          )
        ),
        logRows.length > 0
          ? el('table', { className: 'data-table' }, [
              el('thead', null, [
                el('tr', null, [
                  el('th', { text: 'Time (UTC)' }),
                  el('th', { text: 'Stream' }),
                  el('th', { text: 'Decoded Event' }),
                ]),
              ]),
              el('tbody', null, logRows),
            ])
          : el('p', { className: 'muted', text: 'No matching host security events in the selected window.' }),
      ])
    );

    viewRoot.replaceChildren(...nodes);
  }

  function renderSecurity() {
    const gcp = (state.agency && state.agency.config && state.agency.config.gcp) || {};
    const sec = (projectDashState.data && projectDashState.data.sections && projectDashState.data.sections.securitySummary) || null;
    const rows = DRIFT_CONTROLS.map((c, idx) => {
      let badge = el('span', { className: 'pill pill-gold', text: 'Pending Live Audit' });
      if (sec && idx === 0 && sec.iamAvailable) {
        badge =
          sec.primitiveBindings === 0
            ? el('span', { className: 'pill pill-ok', text: 'Verified (0 Primitive Roles)' })
            : el('span', { className: 'pill pill-err', text: sec.ownerCount + ' Owner · ' + sec.editorCount + ' Editor' });
      } else if (sec && idx === 1) {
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

  function fmtUsd(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '$0.00';
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtCapUsd(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '';
    return Number.isInteger(n)
      ? '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 })
      : fmtUsd(n);
  }

  function renderTokenomics() {
    const guard = (state.agency && state.agency.config && state.agency.config.guardrails) || {};
    const floorUsd = Number(guard.monthlyCloudFloorUsd ?? 1500);
    const liveData = projectDashState.data && projectDashState.data.sections ? projectDashState.data : null;
    const tok = (liveData && liveData.sections && liveData.sections.tokenomics) || null;
    const baic = (tok && tok.baic) || { available: false, mode: 'unconfigured', summary: {}, perUserBreakdown: [], baicModels: [] };
    const baicSum = baic.summary || {};
    const ge = (tok && tok.ge) || { available: false, totalCalls: 0, totalInputTokens: 0, totalOutputTokens: 0, totalTokens: 0, models: [] };
    const seats = (tok && tok.seats) || { provisioned: calcSeats, paid: 0, trial: 0, allTrial: false, activeConfigs: 0 };
    const caps = (tok && tok.spendCaps) || { available: false, status: 'unavailable', aiPlatformCap: null, cloudRunCap: null, projectBudgets: [] };
    const uc = (tok && tok.userCaps) || {};
    const ucRawRows = Array.isArray(uc.rows) ? uc.rows : [];
    const currentMonthUtc = String(uc.currentMonth || new Date().toISOString().slice(0, 7));
    const ucMonthRows = ucRawRows.filter((r) => String((r && r.month) || '') === currentMonthUtc);
    const ucModeRaw = String(uc.mode || 'unknown').toLowerCase();
    const ucMode = ucModeRaw === 'monitor' || ucModeRaw === 'enforce' ? ucModeRaw : 'unknown';
    const ucCapUsd =
      uc.monthlyCapUsd !== null && uc.monthlyCapUsd !== undefined && Number.isFinite(Number(uc.monthlyCapUsd))
        ? Number(uc.monthlyCapUsd)
        : null;
    const ucUpdatedMs = uc.updatedAt ? Date.parse(uc.updatedAt) : NaN;
    const ucIsStale = Boolean(uc.stale) || (Number.isFinite(ucUpdatedMs) ? Date.now() - ucUpdatedMs > 15 * 60 * 1000 : false);
    const ucCappedCount = ucMonthRows.filter((r) => String((r && r.state) || '').toLowerCase() === 'capped').length;
    const ucTotalUsd = Number(ucMonthRows.reduce((acc, r) => acc + (Number(r && r.usd) || 0), 0).toFixed(4));
    const unifiedModels = (tok && Array.isArray(tok.unifiedModels) ? tok.unifiedModels : []);

    const daysSel = el('select', { className: 'select', 'aria-label': 'Tokenomics window' }, [
      el('option', { value: '7', text: 'Last 7d' }),
      el('option', { value: '30', text: 'Last 30d' }),
      el('option', { value: '90', text: 'Last 90d' }),
    ]);
    daysSel.value = String(telemetryWindowDays);
    daysSel.addEventListener('change', () => {
      telemetryWindowDays = Number(daysSel.value) || 30;
      if (activeProject) refreshProjectDashboards(activeProject, telemetryWindowDays, true);
    });

    const nodes = [];

    // 1. Live FinOps Header & Guardrails Banner
    const pTarget = activeProject || 'YOUR_PROJECT_ID';
    const bqSinkDryRunCmd =
      'bq mk --dataset --location=US ' +
      pTarget +
      ':ai_token_analytics && gcloud logging sinks create ai-token-usage-bq-sink ' +
      'bigquery.googleapis.com/projects/' +
      pTarget +
      '/datasets/ai_token_analytics --log-filter=\'logName="projects/' +
      pTarget +
      '/logs/businessaicode.googleapis.com%2Finference_response"\' --use-partitioned-tables --project=' +
      pTarget;

    nodes.push(
      el('div', { className: 'card' }, [
        el('div', { className: 'card-row', style: { gap: '8px', flexWrap: 'wrap' } }, [
          el('div', null, [
            el('h3', { className: 'card-title', text: 'Live Tokenomics, Per-User Attribution & Spend Caps · ' + (activeProject || 'Select Project') }),
            el('p', {
              className: 'muted',
              text: '1P Gemini runs inside pooled seat quotas (Thinking & Reasoning + VM Sandbox meters). 3P models (Anthropic Claude) default OFF and bill separately PayGo outside pooled quota (0% FSP discount).',
            }),
          ]),
          el('div', { className: 'header-actions' }, [
            daysSel,
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              'data-cta': 'setup-tokenomics-telemetry',
              text: 'Set Up Per-User Logging & Spend Caps \u2192',
              onClick: () =>
                UI.dispatchPrompt(buildTokenomicsSetupPrompt(activeProject, tok), 'Tokenomics & Spend Caps Setup'),
            }),
            activeProject
              ? el('button', {
                  type: 'button',
                  className: 'btn',
                  'data-cta': 'refresh-tokenomics-live',
                  text: projectDashState.loading ? 'Refreshing...' : 'Refresh Live',
                  onClick: () => refreshProjectDashboards(activeProject, telemetryWindowDays, true),
                })
              : null,
          ]),
        ]),
      ])
    );

    // 2. Live 4-KPI FinOps Strip (Honest Trial vs Paid Seats, Combined Tokens + Cache Hit, 3P Spend, Hard Spend Caps)
    const seatValText = tok
      ? seats.allTrial
        ? fmtExact(seats.trial) + ' Trial'
        : seats.paid > 0 && seats.trial > 0
        ? fmtExact(seats.paid) + ' Paid · ' + fmtExact(seats.trial) + ' Trial'
        : fmtUsd(seats.paid * calcListPrice) + '/mo'
      : fmtUsd(calcSeats * calcListPrice) + '/mo';
    const seatSubText = tok
      ? seats.allTrial
        ? seats.activeConfigs + ' active freeTrial config(s) ($0 paid pool; PayGo requires paid sub)'
        : fmtExact(seats.paid) + ' paid × $' + calcListPrice + ' list PUPM · ' + fmtExact(seats.trial) + ' trial'
      : 'Click Refresh Live to inspect active licenseConfigs';

    const combinedTok = tok ? Number(tok.combinedTotalTokens || 0) : 0;
    const tokValText = tok && combinedTok > 0 ? fmtCompact(combinedTok) : 'Setup Needed';
    const tokSubText = baic.available
      ? 'Cache Hit ' +
        (baicSum.cacheHitPct || 0) +
        '% (~' +
        fmtUsd(baicSum.estCacheSavingsUsd || 0) +
        ' saved) · Est. PayGo ' +
        fmtUsd(baicSum.totalEstPaygUsd || 0)
      : ge.available
      ? fmtExact(ge.totalCalls) + ' GE _AllSpans calls (enable Metadata logging for Antigravity user/cost)'
      : 'Enable Metadata logging + _Trace link for live token volume';

    const thirdPartyVal = baic.available
      ? baicSum.thirdPartyCalls > 0
        ? fmtUsd(baicSum.thirdPartySpendUsd || 0)
        : '$0.00 (1P First)'
      : guard.allow3pModels
      ? 'Opt-In Enabled'
      : 'OFF (1P First)';
    const thirdPartySub = baic.available
      ? fmtExact(baicSum.thirdPartyCalls || 0) + ' 3P calls · ' + fmtCompact(baicSum.thirdPartyTokens || 0) + ' 3P tokens'
      : 'Anthropic Claude bills PayGo via aiplatform.googleapis.com';

    let capVal = 'Not Configured';
    let capSub = 'Set Project Monthly Spend Limit on aiplatform.googleapis.com';
    let capCardClass = 'tele-kpi-card tele-kpi-rust';
    if (caps.aiPlatformCap) {
      capVal = fmtUsd(caps.aiPlatformCap.amountUsd || 0) + '/mo';
      capSub =
        'Vertex AI/GE Cap: ' +
        caps.aiPlatformCap.spendCapState +
        (caps.cloudRunCap ? ' · Cloud Run: ' + fmtUsd(caps.cloudRunCap.amountUsd || 0) + '/mo' : '');
      capCardClass = caps.aiPlatformCap.isHardSpendCap ? 'tele-kpi-card tele-kpi-green' : 'tele-kpi-card tele-kpi-gold';
    } else if (caps.status === 'api-disabled') {
      capVal = 'Enable Budgets API';
      capSub = 'Enable billingbudgets.googleapis.com to check project monthly spend caps';
      capCardClass = 'tele-kpi-card tele-kpi-gold';
    } else if (caps.status === 'permission-denied') {
      capVal = 'Viewer Role Needed';
      capSub = 'Grant roles/billing.viewer to read project monthly spend caps (or use reseller option below)';
      capCardClass = 'tele-kpi-card tele-kpi-gold';
    } else if (caps.status === 'no-billing') {
      capVal = 'No Direct Billing';
      capSub = 'Reseller or unlinked billing account; Cloud Billing spend caps unavailable';
      capCardClass = 'tele-kpi-card tele-kpi-gold';
    } else if (caps.cloudRunCap) {
      capVal = 'Run: ' + fmtUsd(caps.cloudRunCap.amountUsd || 0) + '/mo';
      capSub = 'Cloud Run capped; add aiplatform.googleapis.com cap for AI PayGo';
      capCardClass = 'tele-kpi-card tele-kpi-gold';
    }

    const showResellerCapHint = Boolean(tok) && !caps.aiPlatformCap;
    const capKpiChildren = [
      el('div', { className: 'tele-kpi-label', text: 'Project & User Spend Caps' }),
      el('div', { className: 'tele-kpi-val', id: 'kpi-project-cap-val', text: capVal }),
      el('div', { className: 'tele-kpi-sub', id: 'kpi-project-cap-sub', text: capSub }),
    ];
    if (tok || uc.available || ucMonthRows.length > 0) {
      let ucLine = uc.available
        ? ucMode === 'monitor'
          ? 'User caps (' + currentMonthUtc + '): metering only - nobody is blocked · ' + ucMonthRows.length + ' user(s)'
          : ucMode === 'enforce'
          ? 'User caps (' + currentMonthUtc + '): blocking is on · ' + ucCappedCount + ' capped / ' + ucMonthRows.length + ' user(s)'
          : 'User caps (' + currentMonthUtc + '): mode unknown · ' + ucMonthRows.length + ' user(s)'
        : 'User caps: Not set up (optional reseller option)';
      if (uc.available && ucCapUsd !== null) ucLine += ' · default cap ' + fmtCapUsd(ucCapUsd);
      if (uc.available && ucIsStale) ucLine += ' · service not reporting';
      capKpiChildren.push(
        el('div', {
          className: 'tele-kpi-sub',
          id: 'kpi-user-caps-line',
          style: { marginTop: '6px', paddingTop: '6px', borderTop: '1px dashed var(--ob-border)' },
          text: ucLine,
        })
      );
    }
    if (showResellerCapHint) {
      const isResellerOrPerm = caps.status === 'permission-denied' || caps.status === 'no-billing';
      capKpiChildren.push(
        el('button', {
          type: 'button',
          id: 'btn-reseller-user-spend-caps',
          className: 'btn',
          style: { marginTop: '6px', fontSize: '11px', padding: '4px 8px' },
          'data-cta': 'tokenomics-reseller-spend-caps',
          text: isResellerOrPerm
            ? 'Reseller / Permission Needed? /ob-admin-user-spend-caps \u2192'
            : 'Reseller Per-User Caps: /ob-admin-user-spend-caps \u2192',
          onClick: () => UI.dispatchPrompt(buildUserSpendCapsPrompt(activeProject), 'Per-User Spend Caps Setup'),
        })
      );
    }

    nodes.push(
      el('div', { className: 'tele-kpi-grid' }, [
        el('div', { className: 'tele-kpi-card' }, [
          el('div', { className: 'tele-kpi-label', text: 'Licensed Seat Pool' }),
          el('div', { className: 'tele-kpi-val', text: seatValText }),
          el('div', { className: 'tele-kpi-sub', text: seatSubText }),
        ]),
        el('div', { className: 'tele-kpi-card tele-kpi-gold' }, [
          el('div', { className: 'tele-kpi-label', text: 'Live Tokens (' + telemetryWindowDays + 'd)' }),
          el('div', { className: 'tele-kpi-val', title: fmtExact(combinedTok), text: tokValText }),
          el('div', { className: 'tele-kpi-sub', text: tokSubText }),
        ]),
        el('div', { className: 'tele-kpi-card tele-kpi-green' }, [
          el('div', { className: 'tele-kpi-label', text: '3P Models (Anthropic)' }),
          el('div', { className: 'tele-kpi-val', text: thirdPartyVal }),
          el('div', { className: 'tele-kpi-sub', text: thirdPartySub }),
        ]),
        el('div', { className: capCardClass, id: 'kpi-project-spend-caps' }, capKpiChildren),
      ])
    );

    const buildUserCapsCard = (rows, isFallback) => {
      const modePillCls = ucMode === 'enforce' ? 'pill pill-err' : ucMode === 'monitor' ? 'pill pill-gold' : 'pill pill-soft';
      const modePillTxt =
        ucMode === 'enforce'
          ? 'Blocking is on'
          : ucMode === 'monitor'
          ? 'Metering only - nobody is blocked'
          : 'Mode unknown';
      const modeSubTxt =
        ucMode === 'enforce'
          ? 'Service is in enforce mode (blocking is on). '
          : ucMode === 'monitor'
          ? 'Service is in monitor mode (metering only; nobody is blocked). '
          : 'Service status/service document not found; mode is unknown. ';
      const headerBadges = [
        el('span', { className: modePillCls, id: 'user-caps-mode-badge', text: modePillTxt }),
      ];
      if (ucIsStale) {
        headerBadges.push(el('span', { className: 'pill pill-gold', id: 'user-caps-stale-badge', text: 'Service not reporting' }));
      }
      headerBadges.push(
        el('span', {
          className: 'pill pill-soft',
          id: 'user-caps-mtd-badge',
          text:
            fmtUsd(ucTotalUsd) +
            ' MTD (' +
            currentMonthUtc +
            ')' +
            (ucCappedCount > 0 ? ' · ' + ucCappedCount + ' capped' : ''),
        })
      );

      return el('div', { className: 'card', id: 'user-caps-leaderboard' }, [
        el('div', { className: 'card-row', style: { gap: '8px', flexWrap: 'wrap' } }, [
          el('div', null, [
            el('h3', {
              className: 'card-title',
              text:
                (isFallback ? 'Per-User Tokenomics & User Caps (' : 'User Caps - Server-Side Totals (') +
                rows.length +
                ' · ' +
                currentMonthUtc +
                ')',
            }),
            el('p', {
              className: 'muted',
              text:
                modeSubTxt +
                (isFallback
                  ? 'Firestore agy-spend-caps (shown while log-based per-user rows are empty or zero-retention exclusion is active). '
                  : 'Firestore agy-spend-caps/usage & status/service. ') +
                'Current UTC month (' +
                currentMonthUtc +
                ') only. Server-side cap, applied within minutes; stores the user\'s email and usage totals; never prompts, code or responses.',
            }),
          ]),
          el('div', { className: 'sb-badge-row' }, headerBadges),
        ]),
        rows.length > 0
          ? el('div', { style: { overflowX: 'auto' } }, [
              el('table', { className: 'data-table' }, [
                el('thead', null, [
                  el('tr', null, [
                    el('th', { text: 'User' }),
                    el('th', { text: 'Month' }),
                    el('th', { text: 'Spend vs default cap (' + currentMonthUtc + ')' }),
                    el('th', { text: 'State' }),
                    el('th', { text: 'WTU' }),
                    el('th', { text: 'Tokens' }),
                    el('th', { text: 'Calls' }),
                    el('th', { text: 'Updated' }),
                  ]),
                ]),
                el(
                  'tbody',
                  null,
                  rows.map((r) => {
                    const st = String((r && r.state) || 'ok').toLowerCase();
                    const stCls = st === 'capped' ? 'pill pill-err' : st === 'cooldown' ? 'pill pill-gold' : 'pill pill-ok';
                    const spendText =
                      ucCapUsd !== null
                        ? fmtUsd(r.usd || 0) + ' of ' + fmtCapUsd(ucCapUsd)
                        : fmtUsd(r.usd || 0) + ' (default cap unknown)';
                    return el('tr', null, [
                      el('td', { text: r.user || '--' }),
                      el('td', { text: r.month || '--' }),
                      el('td', { style: { fontWeight: '600' }, text: spendText }),
                      el('td', null, [
                        el('span', {
                          className: stCls,
                          title: r.cooldownUntil ? 'Cooldown until ' + r.cooldownUntil : undefined,
                          text: st,
                        }),
                      ]),
                      el('td', { text: fmtExact(Math.round(r.wtu || 0)) }),
                      el('td', { text: fmtCompact(r.tokens || 0) }),
                      el('td', { text: fmtExact(r.calls || 0) }),
                      el('td', { className: 'muted', text: (r.updatedAt || '').slice(0, 19) || '--' }),
                    ]);
                  })
                ),
              ]),
            ])
          : el('p', {
              className: 'muted',
              text: 'No usage records for ' + currentMonthUtc + ' yet (prior months are excluded from MTD totals).',
            }),
      ]);
    };

    const buildUserCapsNotConfiguredCard = () =>
      el('div', { className: 'card', id: 'user-caps-setup-pill' }, [
        el('div', { className: 'card-row', style: { gap: '8px', flexWrap: 'wrap' } }, [
          el('div', null, [
            el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, [
              el('h3', { className: 'card-title', text: 'User Caps (Server-Side, Reseller Billing Option)' }),
              el('span', { className: 'pill pill-gold', text: 'Setup: User Caps' }),
            ]),
            el('p', {
              className: 'muted',
              text: 'Server-side cap, applied within minutes, for reseller or channel-billed projects where Cloud Billing per-user spend caps are unavailable. Stores the user\'s email and usage totals; never prompts, code or responses.',
            }),
          ]),
          el('button', {
            type: 'button',
            id: 'btn-setup-user-caps',
            className: 'btn',
            'data-cta': 'setup-user-caps',
            text: 'Set Up User Caps (/ob-admin-user-spend-caps) \u2192',
            onClick: () => UI.dispatchPrompt(buildUserSpendCapsPrompt(activeProject), 'Per-User Spend Caps Setup'),
          }),
        ]),
      ]);

    // 3. Per-User Token, WTU & Est. Cost Leaderboard (Antigravity / AI Dev Tools) OR Firestore User Caps Fallback
    const perUserRows = (baic.perUserBreakdown || []).slice(0, 25).map((u) =>
      el('tr', null, [
        el('td', { text: u.user }),
        el('td', null, [
          el('span', { className: u.isThirdParty ? 'pill pill-gold' : 'pill pill-ok', text: u.provider }),
        ]),
        el('td', { text: u.topModel + (u.models.length > 1 ? ' (+' + (u.models.length - 1) + ')' : '') }),
        el('td', { text: fmtExact(u.calls) + ' / ' + fmtExact(u.sessions) }),
        el('td', { title: fmtExact(u.inputTokens), text: fmtCompact(u.inputTokens) }),
        el('td', null, [
          el('span', { className: u.cacheHitPct >= 50 ? 'pill pill-ok' : 'pill pill-soft', text: u.cacheHitPct + '%' }),
        ]),
        el('td', { text: fmtCompact(u.outputTokens) + ' / ' + fmtCompact(u.thoughtsTokens) }),
        el('td', { title: fmtExact(u.wtu), text: u.wtu > 0 ? fmtCompact(u.wtu) : '--' }),
        el('td', { text: u.estPaygUsd > 0 ? fmtUsd(u.estPaygUsd) : '--' }),
        el('td', { text: (u.quotaTypes || ['REGULAR_QUOTA']).join(', ') }),
      ])
    );

    const sourceBadgeText =
      baic.mode === 'bq-sink'
        ? 'Live BQ Sink: ' + baic.tableRef
        : baic.mode === 'bq-log-analytics'
        ? 'Live Log Analytics: ' + baic.tableRef
        : baic.mode === 'cloud-logging-sample'
        ? 'Cloud Logging Sample: ' + baic.tableRef
        : 'Setup Required (Metadata-Only Logging)';

    if (perUserRows.length > 0) {
      nodes.push(
        el('div', { className: 'card' }, [
          el('div', { className: 'card-row', style: { gap: '8px', flexWrap: 'wrap' } }, [
            el('div', null, [
              el('h3', { className: 'card-title', text: 'Per-User Token, WTU & Est. PayGo Cost (Antigravity · Last ' + telemetryWindowDays + 'd)' }),
              el('p', {
                className: 'muted',
                text: 'Sourced from businessaicode.googleapis.com/inference_response (cachedContentTokenCount is a subset of promptTokenCount and never double-counted).',
              }),
            ]),
            el('span', { className: baic.available ? 'pill pill-ok' : 'pill pill-gold', text: sourceBadgeText }),
          ]),
          baic.note ? el('div', { className: 'hub-notice', text: baic.note }) : null,
          el('div', { style: { overflowX: 'auto' } }, [
            el('table', { className: 'data-table' }, [
              el('thead', null, [
                el('tr', null, [
                  el('th', { text: 'User' }),
                  el('th', { text: 'Provider' }),
                  el('th', { text: 'Top Model' }),
                  el('th', { text: 'Calls / Sess.' }),
                  el('th', { text: 'Input' }),
                  el('th', { text: 'Cache Hit' }),
                  el('th', { text: 'Out / Thoughts' }),
                  el('th', { text: 'WTU' }),
                  el('th', { text: 'Est. PayGo' }),
                  el('th', { text: 'Quota' }),
                ]),
              ]),
              el('tbody', null, perUserRows),
            ]),
          ]),
        ])
      );
      if (uc.available || ucMonthRows.length > 0) {
        nodes.push(buildUserCapsCard(ucMonthRows, false));
      } else {
        nodes.push(buildUserCapsNotConfiguredCard());
      }
    } else if (uc.available || ucMonthRows.length > 0) {
      nodes.push(buildUserCapsCard(ucMonthRows, true));
    } else {
      nodes.push(
        el('div', { className: 'card' }, [
          el('div', { className: 'card-row', style: { gap: '8px', flexWrap: 'wrap' } }, [
            el('div', null, [
              el('h3', { className: 'card-title', text: 'Per-User Token, WTU & Est. PayGo Cost (Antigravity · Last ' + telemetryWindowDays + 'd)' }),
              el('p', {
                className: 'muted',
                text: 'Sourced from businessaicode.googleapis.com/inference_response (cachedContentTokenCount is a subset of promptTokenCount and never double-counted).',
              }),
            ]),
            el('span', { className: baic.available ? 'pill pill-ok' : 'pill pill-gold', text: sourceBadgeText }),
          ]),
          baic.note ? el('div', { className: 'hub-notice', text: baic.note }) : null,
          el('div', { className: 'hub-notice' }, [
            el('span', {
              text: 'No per-user Antigravity inference_response logs found yet for ' + (activeProject || 'this project') + '. Click "Set Up Per-User Logging & Spend Caps ->" above to enable Metadata logging and route it to BigQuery.',
            }),
          ]),
        ]),
        buildUserCapsNotConfiguredCard()
      );
    }

    // 4. Unified 1P & 3P Model Utilization (Antigravity BAIC + GE _AllSpans)
    const modelRows = unifiedModels.slice(0, 15).map((m) =>
      el('tr', null, [
        el('td', { text: m.model }),
        el('td', null, [
          el('span', { className: m.isThirdParty ? 'pill pill-gold' : 'pill pill-ok', text: m.provider }),
        ]),
        el('td', { text: m.source }),
        el('td', { text: fmtExact(m.calls) }),
        el('td', { title: fmtExact(m.inputTokens), text: fmtCompact(m.inputTokens) }),
        el('td', { text: m.cacheHitPct > 0 ? m.cacheHitPct + '%' : '--' }),
        el('td', { text: fmtCompact(m.outputTokens) + (m.thoughtsTokens > 0 ? ' / ' + fmtCompact(m.thoughtsTokens) : '') }),
        el('td', { title: fmtExact(m.totalTokens), text: fmtCompact(m.totalTokens) }),
      ])
    );
    nodes.push(
      el('div', { className: 'card' }, [
        el('div', { className: 'card-row' }, [
          el('div', null, [
            el('h3', { className: 'card-title', text: 'Unified 1P & 3P Model Utilization (Antigravity BAIC + GE _AllSpans)' }),
            el('p', {
              className: 'muted',
              text: 'Combines per-model tokens from businessaicode/inference_response and Discovery Engine trace_link._AllSpans (gen_ai.request.model).',
            }),
          ]),
          el('span', { className: 'pill pill-ok', text: unifiedModels.length + ' Active Model(s)' }),
        ]),
        modelRows.length > 0
          ? el('div', { style: { overflowX: 'auto' } }, [
              el('table', { className: 'data-table' }, [
                el('thead', null, [
                  el('tr', null, [
                    el('th', { text: 'Model' }),
                    el('th', { text: 'Provider' }),
                    el('th', { text: 'Source' }),
                    el('th', { text: 'Calls' }),
                    el('th', { text: 'Input' }),
                    el('th', { text: 'Cache Hit' }),
                    el('th', { text: 'Out / Thoughts' }),
                    el('th', { text: 'Total Tokens' }),
                  ]),
                ]),
                el('tbody', null, modelRows),
              ]),
            ])
          : el('p', { className: 'muted', text: 'Click Refresh Live to query live per-model token utilization across Antigravity and Gemini Enterprise.' }),
      ])
    );

    // 5. New-Customer FinOps Telemetry & Hard Spend Cap Setup Checklist
    nodes.push(
      el('div', { className: 'card' }, [
        el('div', { className: 'card-row', style: { gap: '8px', flexWrap: 'wrap' } }, [
          el('div', null, [
            el('h3', { className: 'card-title', text: 'New Agency Project Setup: Per-User Token Logging & Project Spend Caps' }),
            el('p', {
              className: 'muted',
              text: 'Four metadata-only steps (no prompts, code or responses; includes each user\'s email) to light up full per-user FinOps and monthly spend limits on any new GCP project.',
            }),
          ]),
          el('div', { className: 'header-actions' }, [
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'copy-baic-bq-sink-cmd',
              text: 'Copy BQ Sink Dry-Run',
              onClick: () => UI.copyText(bqSinkDryRunCmd, 'Copied dry-run BigQuery sink command for businessaicode/inference_response.'),
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              'data-cta': 'setup-spend-caps-walkthrough',
              text: 'Walk Me Through Setup \u2192',
              onClick: () =>
                UI.dispatchPrompt(buildTokenomicsSetupPrompt(activeProject, tok), 'Tokenomics & Spend Caps Setup'),
            }),
          ]),
        ]),
        el('ol', { className: 'muted', style: { margin: '8px 0 0 18px', lineHeight: '1.6' } }, [
          el('li', { text: 'Enable Metadata-Only Logging (no prompts, code or responses; includes each user\'s email): Google Cloud Console -> Gemini Enterprise -> Settings -> AI developer tools -> Compliance settings -> Metadata logging -> Enabled (keep Prompts & responses logging OFF unless eDiscovery is approved).' }),
          el('li', { text: 'Export inference_response to BigQuery: Either upgrade _Default bucket for Observability Analytics + link to BigQuery, or create a scoped BigQuery Log Sink for businessaicode.googleapis.com/inference_response (>30d retention).' }),
          el('li', { text: 'Link Cloud Trace _AllSpans: Run gcloud logging links create trace_link --bucket=_Trace --location=global --project=' + pTarget + ' for Gemini Enterprise Web/Agent per-model tokens.' }),
          el('li', { text: 'Set Project Monthly Spend Limits or Reseller Per-User Caps: On direct Cloud Billing, enable billingbudgets.googleapis.com, set Project monthly spend limit under Gemini Enterprise -> Usage & spend -> Usage scoped strictly to 1 project + Vertex AI (aiplatform.googleapis.com, caps GE/Antigravity PayGo & 3P Claude) plus optional Cloud Run (run.googleapis.com), and enable Limit any single-user\'s quota (1x-10x multiplier). On reseller or channel-billed projects where Cloud Billing per-user spend caps are unavailable, run /ob-admin-user-spend-caps (server-side cap, applied within minutes, starting in monitor mode; stores the user\'s email and usage totals; never prompts, code or responses).' }),
        ]),
      ])
    );

    // 6. Pooled Quota & Floor-First Monthly Estimator (Interactive Commercial Simulator)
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

    nodes.push(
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

    viewRoot.replaceChildren(...nodes);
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
              el('h3', { className: 'card-title', text: 'Approved SKILL.md: /' + inspectedSkill.slug + ' (v' + (inspectedSkill.version || '1.5.2') + ')' }),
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
                    el('td', { text: s.version || '1.5.2' }),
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
    const localSuiteVer = (state && state.suiteVersion) || '1.5.2';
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
                    (hubVersion ? 'v' + hubVersion : 'pre-v1.5.2') +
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
    const subNav = el('div', { className: 'chip-row', style: { marginBottom: '12px' } }, [
      el('button', {
        type: 'button',
        className: 'btn' + (configSubTab === 'agency' ? ' btn-primary' : ''),
        'data-cta': 'config-subtab-agency',
        text: 'Layer 3 Agency Config (agency-config.json)',
        onClick: () => {
          configSubTab = 'agency';
          render();
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn' + (configSubTab === 'mdm' ? ' btn-primary' : ''),
        'data-cta': 'config-subtab-mdm',
        text: 'Antigravity MDM (admin_settings.json)',
        onClick: () => {
          configSubTab = 'mdm';
          render();
        },
      }),
    ]);

    if (configSubTab === 'mdm') {
      if (window.OrbitMdmSettings) {
        const mdmNodes = window.OrbitMdmSettings.render({
          state,
          activeProject,
          brandInfo,
          rerender: render,
        });
        viewRoot.replaceChildren(subNav, ...mdmNodes);
        return;
      }
      viewRoot.replaceChildren(
        subNav,
        el('div', { className: 'card card-row' }, [
          el('div', null, [
            el('h3', { className: 'card-title', text: 'Restart Orbit Admin to Load the Antigravity MDM Builder' }),
            el('p', {
              className: 'muted',
              text: 'The updated plugin files are installed on disk, but the running Orbit Admin sidecar process has not restarted yet to serve mdm_settings_ui.js. Restart the orbit-admin sidecar and click Refresh.',
            }),
          ]),
          el('button', {
            type: 'button',
            className: 'btn btn-cta',
            'data-cta': 'mdm-chat-fallback',
            text: 'Run /ob-admin-mdm-policy \u2192',
            onClick: () =>
              UI.dispatchPrompt(
                '/ob-admin-mdm-policy Check read-only whether any OS admin_settings.json exists and walk me through a safe pilot plan.',
                'Antigravity MDM Policy'
              ),
          }),
        ])
      );
      return;
    }

    if (window.OrbitConfigWizard) {
      const nodes = window.OrbitConfigWizard.render({
        state,
        brandInfo,
        rerender: render,
        onSave: saveAgencyConfig,
      });
      viewRoot.replaceChildren(subNav, ...nodes);
      return;
    }
    viewRoot.replaceChildren(
      subNav,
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
    const auth = getAuthStatus();
    const caList = Array.isArray(auth.caPathsLoaded) && auth.caPathsLoaded.length > 0
      ? auth.caPathsLoaded.join(', ')
      : 'Node default root CAs (add NODE_EXTRA_CA_CERTS, ~/.gemini/config/.corp-ca.pem, or managed corp-ca.pem behind corporate TLS proxies)';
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
      ]),
      el('div', { className: 'card' }, [
        el('h3', { className: 'card-title', text: 'Required Orbit Admin Read-Only IAM Roles & TLS Diagnostics' }),
        el('p', {
          className: 'muted',
          text:
            'To query live project dashboards (via "Sign in with Google" zero-gcloud PKCE OAuth, ADC, or gcloud), grant roles/serviceusage.serviceUsageConsumer (required for x-goog-user-project REST quota billing) alongside roles/viewer (or granular roles/run.viewer, roles/iam.securityReviewer, roles/bigquery.jobUser, roles/logging.viewer, roles/billing.viewer).',
        }),
        el('p', {
          className: 'muted',
          text:
            'Discovery Engine License List Note: roles/discoveryengine.viewer omits seat-license list permissions (discoveryengine.userLicenses.list and discoveryengine.licenseConfigs.list). Grant roles/discoveryengine.admin or a custom read-only role with those two permissions to populate Managed Users & Provisioned Seats.',
        }),
        el('p', {
          className: 'muted',
          text:
            'Active Auth: ' +
            (auth.browserSignedIn ? auth.email + ' (Browser OAuth in memory)' : auth.signedIn ? (auth.email || 'Active') + ' (' + auth.source + ')' : 'Not signed in') +
            ' · Corporate CA Bundles: ' +
            caList +
            (auth.proxyDetected ? ' · HTTPS_PROXY detected' : ''),
        }),
      ])
    );
  }

  function render() {
    document.querySelectorAll('.nav-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === activeTab);
    });
    if (!state) return;
    renderAuthControls();
    if (activeTab === 'admin') renderAdminHome();
    else if (activeTab === 'playbooks') renderPlaybooks();
    else if (activeTab === 'dashboards') renderDashboards();
    else if (activeTab === 'sandboxes') renderSandboxFleet();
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
        if (activeTab === 'sandboxes' && activeProject) {
          refreshSandboxFleet(activeProject, sandboxWindowHours, false);
        }
        if ((activeTab === 'security' || activeTab === 'tokenomics') && activeProject && !projectDashState.data && !projectDashState.loading) {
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
    sandboxPendingAction = null;
    render();
    if ((activeTab === 'dashboards' || activeTab === 'security' || activeTab === 'tokenomics') && activeProject) {
      refreshAllDashboards(activeProject, telemetryWindowDays, true);
    }
    if (activeTab === 'sandboxes' && activeProject) {
      refreshSandboxFleet(activeProject, sandboxWindowHours, true);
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
    if ((activeTab === 'dashboards' || activeTab === 'security' || activeTab === 'tokenomics') && activeProject) {
      refreshAllDashboards(activeProject, telemetryWindowDays, true);
    }
    if (activeTab === 'sandboxes' && activeProject) {
      refreshSandboxFleet(activeProject, sandboxWindowHours, true);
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
