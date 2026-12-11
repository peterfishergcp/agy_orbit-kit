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
  const { el } = UI;
  const VALID_TABS = new Set(['overview', 'actions', 'initiatives', 'stakeholders', 'usage', 'bulletins']);
  let activeTab = 'overview';
  let selectedDay = null;
  let state = null;
  let usageData = null;
  let usageLoading = false;
  let shareOpen = false;
  let brandInfo = { shortPrefix: 'Orbit', displayName: 'Public Sector Agency', sourceLabel: 'Local Default' };

  const QUICK_ACTIONS = [
    { cmd: '/ob-sheets-pro', label: 'Audit Spreadsheet', cat: 'Design Studio', accent: 'red', desc: 'Find broken formulas, hardcodes, and build 4-tab budgets.', isNew: true },
    { cmd: '/ob-port-prototype', label: 'Port Prototype', cat: 'Cloud & Data', accent: 'blue', desc: 'Convert Replit/Lovable/Bolt exports into Zone 2 IAP apps.', isNew: true },
    { cmd: '/ob-daily-brief', label: 'Morning Brief', cat: 'Memory & Ops', accent: 'green', desc: 'Summarize open action items and >21d stakeholder check-ins.' },
    { cmd: '/ob-dashboard', label: 'Build Dashboard', cat: 'Design Studio', accent: 'red', desc: 'Generate a serverless HTML KPI preview with zero local server.' },
    { cmd: '/ob-slides', label: 'Create Slide Deck', cat: 'Design Studio', accent: 'amber', desc: 'Build a responsive 16:9 presentation deck with speaker notes.' },
    { cmd: '/ob-onboard', label: '60-Sec Setup', cat: 'Onboarding', accent: 'blue', desc: 'Initialize personal workspace memory and writing voice.' },
  ];

  const viewRoot = document.getElementById('view-root');
  const modalRoot = document.getElementById('modal-root');

  function applyState(data) {
    if (data && data.suiteVersion && UI.checkVersionReload(data.suiteVersion)) return true;
    state = data;
    brandInfo = UI.applyAgencyBrand(state.agency);
    const titleEl = document.getElementById('header-title');
    const subEl = document.getElementById('header-sub');
    const markEl = document.getElementById('brand-badge');
    const skillsBtn = document.getElementById('btn-open-skills');
    const verEl = document.getElementById('footer-ver');
    if (titleEl) titleEl.textContent = brandInfo.shortPrefix + ' Hub';
    if (subEl) subEl.textContent = brandInfo.displayName;
    if (markEl && !markEl.getAttribute('data-svg-icon')) markEl.textContent = brandInfo.shortPrefix.slice(0, 3).toUpperCase();
    if (skillsBtn) skillsBtn.textContent = brandInfo.shortPrefix + ' Skills';
    if (verEl) verEl.textContent = 'PF-ORBIT-KIT · v' + (state.suiteVersion || '1.4.1');
    render();
    return false;
  }

  async function loadState() {
    const data = await UI.apiGet('/api/state');
    applyState(data);
  }

  async function loadUsageHygiene(force) {
    if (usageLoading && !force) return;
    usageLoading = true;
    try {
      const res = await UI.apiGet('/api/usage/hygiene');
      if (res && res.ok && res.usage) {
        usageData = res;
      }
    } catch {
      // Fail-open cleanly if local scan endpoint is unavailable.
    } finally {
      usageLoading = false;
      if (activeTab === 'usage') render();
    }
  }

  function fmtCompactTokens(n) {
    const val = Number(n) || 0;
    if (val >= 1000000) return (val / 1000000).toFixed(2) + 'M';
    if (val >= 1000) return (val / 1000).toFixed(1) + 'K';
    return String(Math.round(val));
  }

  function fmtUsdVal(n) {
    return '$' + (Number(n) || 0).toFixed(2);
  }

  function renderOverview() {
    const cfg = (state.agency && state.agency.config) || {};
    const openCount = Number(state.openCount || 0);
    const dropCount = ((state.bulletin && state.bulletin.feed && state.bulletin.feed.items) || []).length;

    const askInput = el('input', {
      type: 'text',
      id: 'ask-input',
      placeholder: 'Ask Clawy anything, run /grill-me, or invoke a /ob-* skill...',
    });
    const submitAsk = () => {
      const q = (askInput.value || '').trim();
      UI.dispatchPrompt(q || '/ob-daily-brief Give me a quick kickoff summary.', brandInfo.shortPrefix + ' Hub');
    };
    askInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') submitAsk();
    });

    const clawyApi = window.OrbitClawyLive;
    const clawyUi = clawyApi && typeof clawyApi.getUiState === 'function' ? clawyApi.getUiState() : { drawerOpen: false, liveState: 'idle' };
    const clawyDrawer = clawyApi ? clawyApi.buildDrawer() : null;
    const mascotUri = state.clawyMascotDataUri || '';
    const leadingBadge = mascotUri
      ? el('button', {
          type: 'button',
          className: 'ask-clawy-btn',
          title: 'Toggle Ask Clawy assistant',
          onClick: () => {
            if (clawyApi && typeof clawyApi.toggleDrawer === 'function') clawyApi.toggleDrawer(askInput.value);
            else UI.showToast('Restart Orbit Hub to load Ask Clawy inline.');
          },
        }, [el('img', { className: 'ask-clawy-avatar', src: mascotUri, alt: 'Clawy' })])
      : el('span', { className: 'ob-search-icon' }, [UI.buildSearchIcon()]);

    const liveLabel = clawyUi.liveState === 'live' ? 'Stop Live' : clawyUi.liveState === 'connecting' ? 'Connecting...' : 'Live';
    const liveIcon = UI.svgEl('svg', { width: '13', height: '13', viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': 'true' }, [
      UI.svgEl('rect', { x: '1.5', y: '5.5', width: '2', height: '5', rx: '1' }),
      UI.svgEl('rect', { x: '5', y: '3', width: '2', height: '10', rx: '1' }),
      UI.svgEl('rect', { x: '8.5', y: '1.5', width: '2', height: '13', rx: '1' }),
      UI.svgEl('rect', { x: '12', y: '4.5', width: '2', height: '7', rx: '1' }),
    ]);

    const nodes = [
      el('div', { className: 'ob-search-pill hub-ask-pill' }, [
        leadingBadge,
        askInput,
        el('div', { className: 'hub-ask-actions' }, [
          el('button', {
            type: 'button',
            id: 'btn-ask-clawy',
            className: 'btn btn-clawy' + (clawyUi.drawerOpen ? ' btn-primary' : ''),
            'data-cta': 'hub-ask-clawy',
            text: 'Clawy',
            onClick: () => {
              if (clawyApi && typeof clawyApi.toggleDrawer === 'function') clawyApi.toggleDrawer(askInput.value);
              else UI.showToast('Restart Orbit Hub to load Ask Clawy inline.');
            },
          }),
          el('button', {
            type: 'button',
            id: 'btn-clawy-live',
            className: 'btn btn-live' + (clawyUi.liveState === 'live' ? ' is-live' : clawyUi.liveState === 'connecting' ? ' is-connecting' : ''),
            'data-cta': 'hub-clawy-live',
            onClick: () => {
              if (clawyApi && typeof clawyApi.toggleLive === 'function') clawyApi.toggleLive();
              else UI.showToast('Restart Orbit Hub to launch Vertex AI Gemini Live inline.');
            },
          }, [liveIcon, liveLabel]),
          el('button', {
            type: 'button',
            className: 'btn btn-cta',
            'data-cta': 'ask-submit',
            text: 'Ask \u2192',
            onClick: submitAsk,
          }),
        ]),
      ]),
      ...(clawyDrawer ? [clawyDrawer] : []),
      el('div', { className: 'ob-hero-bar' }, [
        el('div', null, [
          el('div', { className: 'ob-hero-eyebrow', text: openCount + ' open action items · ' + dropCount + ' M-W-F drops' }),
          el('h2', { className: 'ob-hero-title' }, [
            'Ready to build with ',
            el('span', { className: 'ob-hero-accent', text: brandInfo.shortPrefix + '.' }),
          ]),
        ]),
        el('span', { className: 'ob-count-pill ob-hero-count', text: QUICK_ACTIONS.length + ' starters' }),
      ]),
    ];

    const memDir = (state.memoryRoot || '~/.gemini/antigravity/plugin_data/orbit-kit/memory').replace(/[\\/]+$/, '') + '/';
    const hubTitle = brandInfo.shortPrefix + ' Hub';
    const checklist = state.checklist || { completed: [], dismissed: false };
    const doneSet = new Set(Array.isArray(checklist.completed) ? checklist.completed : []);

    const markStep = (stepId) => {
      if (!doneSet.has(stepId)) {
        doneSet.add(stepId);
        state.checklist = { completed: Array.from(doneSet), dismissed: Boolean(checklist.dismissed) };
      }
      UI.apiPost('/api/checklist/mark', { stepId })
        .then((next) => {
          if (next && next.ok) state = next;
        })
        .catch(() => {});
    };

    const onboardingSteps = [
      {
        id: 'connect-workspace',
        label: '1. Connect Google Workspace',
        run: () => {
          UI.showToast('Open Customizations -> Marketplace -> Google Workspace to connect Docs, Sheets, Slides, Drive, Calendar & Gmail.');
          UI.dispatchPrompt('Walk me through connecting Antigravity built-in Google Workspace connectors (Docs, Sheets, Slides, Drive, Calendar, and Gmail) under Customizations -> Marketplace -> Google Workspace.', 'Connect Google Workspace');
        },
      },
      {
        id: 'preview-dash',
        label: '2. Preview a Dashboard',
        run: () => UI.dispatchPrompt('/ob-dashboard Spin up an interactive executive KPI dashboard and save the standalone HTML preview for ' + brandInfo.shortPrefix + ' Preview.', '/ob-dashboard'),
      },
      {
        id: 'refresh-skills-auto',
        label: '3. Refresh Skills Automation',
        run: () => UI.dispatchPrompt('/ob-refresh-automation Refresh my installed Orbit skills via /ob-update and set up a weekly scheduled refresh automation (default Mondays at 8:00 AM in my local timezone).', 'Refresh Skills Automation'),
      },
      {
        id: 'remove-demo-data',
        label: '4. Remove Demo Data',
        run: () => UI.dispatchPrompt('Remove ONLY starter demo entries inside ' + memDir + ' (do NOT sweep Gmail/Calendar or modify profile/identity.md, profile/voice.md, or real items I added). Confirm the cleaned directory and remind me to click Refresh in ' + hubTitle + '.', 'Remove Demo Data'),
      },
      {
        id: 'sync-real-data',
        label: '5. Sync Hub with Real Data',
        run: () => UI.dispatchPrompt('/ob-replace-demo-data Clear remaining demo entries in ' + memDir + ', sweep connected mail and calendar (sent-audit first), write my real open follow-ups, contacts, and initiatives into ' + memDir + ', and confirm so I can Refresh ' + hubTitle + '.', 'Sync Hub with Real Data'),
      },
      {
        id: 'check-tokens',
        label: '6. TokenEconomics',
        run: () => {
          activeTab = 'usage';
          loadUsageHygiene(true);
          UI.showToast('Opened Usage & Hygiene (TokenEconomics) tab.');
        },
      },
      {
        id: 'explore-skills',
        label: '7. Explore Skills',
        run: () => UI.openSiblingPanelHint(brandInfo.shortPrefix + ' Skills', { tabType: 'sidecarView', uri: 'sidecar://orbit-onboarding/orbit-skills/' }),
      },
      {
        id: 'run-skill',
        label: '8. Run a 1-Click Skill',
        run: () => UI.dispatchPrompt('/ob-daily-brief Run my quick morning kickoff brief using ' + memDir + ' with my top 3 priorities.', '/ob-daily-brief'),
      },
      {
        id: 'watch-guide',
        label: '9. Watch 3-Min Overview',
        run: () => {
          activeTab = 'bulletins';
          UI.showToast('Opened M-W-F Enablement Drops & Quick Guides.');
        },
      },
      {
        id: 'orbit-badge',
        label: '10. ' + brandInfo.shortPrefix + ' Badge!',
        isBadge: true,
        run: () => UI.dispatchPrompt('/ob-badge Create my personalized Orbit Kit Completion Badge (check ' + memDir + 'profile/identity.md for my name, role, and organization - ask me first if blank) with Square and LinkedIn PNG download.', brandInfo.shortPrefix + ' Badge!'),
      },
    ];

    if (checklist.dismissed) {
      nodes.push(
        el('div', { className: 'checklist-restore-row' }, [
          el('button', {
            type: 'button',
            className: 'btn-link',
            'data-cta': 'checklist-restore',
            text: 'Show Quick Adoption Checklist (' + doneSet.size + '/10)',
            onClick: async () => {
              state.checklist = { completed: Array.from(doneSet), dismissed: false };
              const next = await UI.apiPost('/api/checklist/dismiss', { dismissed: false }).catch(() => null);
              if (next && next.ok) state = next;
              render();
            },
          }),
        ])
      );
    } else {
      nodes.push(
        el('section', { className: 'card checklist-card', 'aria-label': 'Quick Adoption Checklist' }, [
          el('div', { className: 'checklist-head' }, [
            el('span', { className: 'checklist-title', text: 'Quick Adoption Checklist' }),
            el('span', { className: 'pill pill-navy', text: doneSet.size + '/10 Unlocked' }),
            el('button', {
              type: 'button',
              className: 'btn-link',
              'data-cta': 'checklist-dismiss',
              text: 'Dismiss \u00d7',
              onClick: async () => {
                state.checklist = { completed: Array.from(doneSet), dismissed: true };
                const next = await UI.apiPost('/api/checklist/dismiss', { dismissed: true }).catch(() => null);
                if (next && next.ok) state = next;
                UI.showToast('Checklist minimized.');
                render();
              },
            }),
          ]),
          el(
            'div',
            { className: 'checklist-pills' },
            onboardingSteps.map((step) => {
              const isDone = doneSet.has(step.id);
              return el('button', {
                type: 'button',
                className: 'step-pill' + (isDone ? ' done' : '') + (step.isBadge ? ' badge-cta' : ''),
                'data-cta': 'step-' + step.id,
                text: (isDone ? '\u2713 ' : '') + step.label,
                onClick: () => {
                  markStep(step.id);
                  step.run();
                  render();
                },
              });
            })
          ),
        ])
      );
    }

    if (!cfg.bulletins || cfg.bulletins.enabled !== false) {
      const banner = UI.buildBulletinBanner(
        state.bulletin && state.bulletin.feed,
        selectedDay,
        (day) => {
          selectedDay = day;
          render();
        },
        () => render()
      );
      if (banner) nodes.push(banner);
    }

    nodes.push(
      el('div', { className: 'card card-row' }, [
        el('div', null, [
          el('h3', { className: 'card-title', text: openCount === 0 ? 'Zero open action items right now' : openCount + ' open action item(s) tracked' }),
          el('p', { className: 'muted', text: 'Stored cleanly in Markdown under ' + (state.memoryRoot || '~/.gemini/antigravity/plugin_data/orbit-kit/memory') }),
        ]),
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'goto-actions',
          text: 'Action Items \u2192',
          onClick: () => {
            activeTab = 'actions';
            render();
          },
        }),
      ])
    );

    const cards = QUICK_ACTIONS.map((qa, i) =>
      el('article', { className: 'ob-cat-card workflow-card', 'data-accent': qa.accent }, [
        el('div', { className: 'ob-cat-card-main' }, [
          el('div', { className: 'ob-cat-card-copy' }, [
            el('div', { className: 'ob-cat-meta-row' }, [
              el('span', { className: 'ob-num-badge', text: UI.formatCardIndex(i + 1) }),
              el('span', { className: 'ob-cat-pill' }, [
                el('span', { className: 'ob-cat-dot', 'aria-hidden': 'true' }),
                qa.cat,
              ]),
              qa.isNew ? el('span', { className: 'pill pill-new', text: 'NEW' }) : null,
            ]),
            el('strong', { className: 'workflow-cmd', text: qa.cmd }),
            el('p', { className: 'muted workflow-desc', text: qa.desc }),
          ]),
          UI.buildMiniPreview(UI.pickPreviewKind(qa.cmd), qa.accent),
        ]),
        el('div', { className: 'ob-cat-card-foot' }, [
          el('span', { className: 'muted', text: qa.label }),
          el('button', {
            type: 'button',
            className: 'btn btn-cta',
            'data-cta': 'quick-' + qa.cmd.slice(1),
            text: 'Try \u2192',
            onClick: () => UI.dispatchPrompt(UI.LOCAL_STARTER_PROMPTS[qa.cmd.slice(1)] || qa.cmd, qa.label),
          }),
        ]),
      ])
    );
    nodes.push(el('div', { className: 'ob-cat-grid', style: { marginBottom: '12px' } }, cards));

    nodes.push(
      el('div', { className: 'card card-row' }, [
        el('div', null, [
          el('strong', { text: 'Active Skills: ' + (state.skillCount || 0) }),
          el('span', { className: 'muted', text: ' · Release ' + ((cfg.packs && cfg.packs.releaseTag) || 'orbit-v1.4.1') + ' · Region ' + ((cfg.gcp && cfg.gcp.region) || 'us-east4') }),
        ]),
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'footer-open-preview',
          text: 'Open ' + brandInfo.shortPrefix + ' Preview',
          onClick: () => UI.openSiblingPanelHint(brandInfo.shortPrefix + ' Preview', { tabType: 'sidecarView', uri: 'sidecar://orbit-design/orbit-preview/' }),
        }),
      ])
    );

    viewRoot.replaceChildren(...nodes);
  }

  function renderActions() {
    const initIn = el('input', { className: 'input', type: 'text', placeholder: 'Initiative (e.g. Budget)', value: 'General' });
    const textIn = el('input', { className: 'input', type: 'text', placeholder: 'Add a concrete action item...', style: { flex: '1' } });
    const addBar = el('div', { className: 'card card-row' }, [
      initIn,
      textIn,
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        'data-cta': 'add-action',
        text: 'Add Item',
        onClick: async () => {
          const t = (textIn.value || '').trim();
          if (!t) {
            UI.showToast('Enter action item text first.');
            return;
          }
          state = await UI.apiPost('/api/actions/add', { initiative: initIn.value, text: t });
          UI.showToast('Saved action item to Markdown.');
          render();
        },
      }),
    ]);

    const items = state.actionItems || [];
    const listCard = el('div', { className: 'card' }, [
      el('h3', { className: 'card-title', text: 'Action Items (' + items.length + ')' }),
      ...(items.length === 0
        ? [el('p', { className: 'muted', text: 'No items yet. Add one above or run /ob-meeting-notes.' })]
        : items.map((item) =>
            el('div', { className: 'todo-row' }, [
              el('input', {
                type: 'checkbox',
                checked: item.done,
                onChange: async () => {
                  state = await UI.apiPost('/api/actions/toggle', { lineIndex: item.lineIndex });
                  render();
                },
              }),
              el('span', { className: item.done ? 'todo-done' : '', text: item.text }),
            ])
          )),
    ]);
    viewRoot.replaceChildren(addBar, listCard);
  }

  function renderInitiatives() {
    const list = state.initiatives || [];
    viewRoot.replaceChildren(
      el('div', { className: 'card card-row' }, [
        el('div', null, [
          el('h3', { className: 'card-title', text: 'Initiatives (' + list.length + ')' }),
          el('p', { className: 'muted', text: '4-file isolated workstreams under initiatives/<slug>/.' }),
        ]),
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'new-initiative-prompt',
          text: 'Create via /ob-memory \u2192',
          onClick: () => UI.dispatchPrompt('/ob-memory Create a new 4-file initiative folder under ~/.gemini/antigravity/plugin_data/orbit-kit/memory/initiatives/.', 'New Initiative'),
        }),
      ]),
      ...(list.length === 0
        ? [el('div', { className: 'card muted', text: 'No initiative folders created yet.' })]
        : list.map((it) =>
            el('div', { className: 'card' }, [
              el('strong', { text: it.slug }),
              el('p', { className: 'muted', text: it.summary }),
            ])
          ))
    );
  }

  function renderStakeholders() {
    const list = state.contacts || [];
    viewRoot.replaceChildren(
      el('div', { className: 'card' }, [
        el('h3', { className: 'card-title', text: 'Stakeholders (' + list.length + ')' }),
        el('p', { className: 'muted', text: 'Flags contacts whose Last_Touch_Date exceeds 21 days.' }),
        ...(list.length === 0
          ? [el('p', { className: 'muted', text: 'No rows found in contacts.md yet.' })]
          : [
              el('table', { className: 'data-table' }, [
                el('thead', null, [el('tr', null, [el('th', { text: 'Name' }), el('th', { text: 'Role' }), el('th', { text: 'Last Touch' }), el('th', { text: 'Status' })])]),
                el(
                  'tbody',
                  null,
                  list.map((c) =>
                    el('tr', null, [
                      el('td', { text: c.name }),
                      el('td', { text: c.role }),
                      el('td', { text: c.lastTouch }),
                      el('td', null, [el('span', { className: c.stale ? 'pill pill-rust' : 'pill pill-ok', text: c.stale ? 'STALE (' + c.ageDays + 'd)' : 'Current' })]),
                    ])
                  )
                ),
              ]),
            ]),
      ])
    );
  }

  function renderUsageHygiene() {
    const cfg = (state && state.agency && state.agency.config) || {};
    const supportEmail = (cfg.org && cfg.org.supportContact) || '';
    const u = (usageData && usageData.usage) || null;
    const sc = (usageData && usageData.spendCap) || null;

    const w5 = (u && u.windows && u.windows.last5h) || { turns: 0, delegations: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, totalTokens: 0, estimatedUsd: 0, cacheHitPct: 0 };
    const w7 = (u && u.windows && u.windows.last7d) || { turns: 0, delegations: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, totalTokens: 0, estimatedUsd: 0, cacheHitPct: 0 };
    const wall = (u && u.windows && u.windows.allTime) || { turns: 0, delegations: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, totalTokens: 0, estimatedUsd: 0, cacheHitPct: 0 };
    const heavy = (u && Array.isArray(u.heavyThreads) ? u.heavyThreads : []);

    const nodes = [];

    // Optional authoritative spend-cap banner from Layer 3 guardrails.spendCapStatusUrl
    if (sc && sc.configured && sc.available) {
      const contact = sc.itContactEmail || supportEmail;
      const contactSuffix = contact ? ' (' + contact + ')' : '';
      const modeNote = sc.mode === 'enforce' ? 'blocking is on' : 'monitor mode';
      if (sc.severity === 'capped' || sc.percent >= 100 || sc.state === 'capped' || sc.state === 'cooldown') {
        nodes.push(
          el('div', { className: 'usage-banner danger', 'data-spend-cap-severity': 'capped', role: 'alert' }, [
            el('strong', { text: 'Monthly cap reached - contact IT' + contactSuffix }),
            el('div', {
              className: 'muted',
              text:
                'Authoritative spend-cap service (' +
                modeNote +
                '): ' +
                fmtUsdVal(sc.usd) +
                ' of ' +
                fmtUsdVal(sc.capUsd) +
                ' (' +
                sc.percent +
                '%' +
                (sc.month ? ' in ' + sc.month : '') +
                ').',
            }),
          ])
        );
      } else if (sc.severity === 'warning' || sc.percent >= 80) {
        nodes.push(
          el('div', { className: 'usage-banner warn', 'data-spend-cap-severity': 'warning', role: 'status' }, [
            el('strong', { text: 'Approaching monthly spend cap (' + sc.percent + '% of ' + fmtUsdVal(sc.capUsd) + ')' }),
            el('div', {
              className: 'muted',
              text:
                'Authoritative spend-cap service (' +
                modeNote +
                '): ' +
                fmtUsdVal(sc.usd) +
                ' of ' +
                fmtUsdVal(sc.capUsd) +
                '. Compact >150K threads or switch to Orchestrator mode.' +
                (contact ? ' IT contact: ' + contact : ''),
            }),
          ])
        );
      } else {
        nodes.push(
          el('div', { className: 'card card-row', 'data-spend-cap-severity': 'ok' }, [
            el('div', null, [
              el('strong', { text: 'Authoritative Monthly Spend Cap' }),
              el('div', {
                className: 'muted',
                text: fmtUsdVal(sc.usd) + ' of ' + fmtUsdVal(sc.capUsd) + ' (' + sc.percent + '% · ' + modeNote + ')',
              }),
            ]),
            el('span', { className: 'pill pill-ok', text: sc.state || 'ok' }),
          ])
        );
      }
    }

    nodes.push(
      el('div', { className: 'card card-row' }, [
        el('div', null, [
          el('h3', { className: 'card-title', text: 'Usage & Hygiene (Local Transcript Scan)' }),
          el('p', {
            className: 'muted',
            text: u
              ? 'Scanned ' + (u.conversationsScanned || 0) + ' local transcript.jsonl files · zero BigQuery queries, zero /tmp writes.'
              : 'Scanning local Antigravity transcript.jsonl history...',
          }),
        ]),
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          'data-cta': 'usage-rescan',
          text: 'Rescan Local',
          onClick: async () => {
            await loadUsageHygiene(true);
            UI.showToast('Rescanned local transcripts.');
          },
        }),
      ])
    );

    nodes.push(
      el('div', { className: 'usage-kpi-grid' }, [
        el('div', { className: 'usage-kpi' }, [
          el('div', { className: 'usage-kpi-label', text: '5-Hour Rolling Window' }),
          el('div', { className: 'usage-kpi-val', text: fmtCompactTokens(w5.totalTokens) + ' tok' }),
          el('div', {
            className: 'muted',
            text: fmtCompactTokens(w5.inputTokens) + ' in · ' + fmtCompactTokens(w5.cacheReadTokens) + ' cached · ' + fmtCompactTokens(w5.outputTokens) + ' out (' + w5.turns + ' turns)',
          }),
        ]),
        el('div', { className: 'usage-kpi' }, [
          el('div', { className: 'usage-kpi-label', text: 'Prompt Cache Hit %' }),
          el('div', { className: 'usage-kpi-val', text: (w5.turns > 0 ? w5.cacheHitPct : wall.cacheHitPct) + '%' }),
          el('div', { className: 'muted', text: '5h: ' + w5.cacheHitPct + '% · 7d: ' + w7.cacheHitPct + '% · All: ' + wall.cacheHitPct + '%' }),
        ]),
        el('div', { className: 'usage-kpi' }, [
          el('div', { className: 'usage-kpi-label', text: 'Delegation Count' }),
          el('div', { className: 'usage-kpi-val', text: String(w5.delegations) + ' (5h)' }),
          el('div', { className: 'muted', text: '7d: ' + w7.delegations + ' · All local: ' + wall.delegations + ' subagent/swarm calls' }),
        ]),
        el('div', { className: 'usage-kpi' }, [
          el('div', { className: 'usage-kpi-label', text: 'Local Transcript Estimate (not official billing)' }),
          el('div', { className: 'usage-kpi-val', text: fmtUsdVal(w5.estimatedUsd) + ' (5h)' }),
          el('div', { className: 'muted', text: '7d est: ' + fmtUsdVal(w7.estimatedUsd) + ' · Local Transcript Estimate (not official billing)' }),
        ]),
      ])
    );

    nodes.push(
      el('div', { className: 'card card-row' }, [
        el('div', null, [
          el('h3', { className: 'card-title', text: 'Official Quota Bars: Model Selector -> View Usage' }),
          el('p', {
            className: 'muted',
            text: 'Check live 5-hour and weekly quota bars under Model Selector -> View Usage in Antigravity Desktop (or /usage and /credits in agy CLI).',
          }),
        ]),
        el('div', { className: 'header-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn',
            'data-cta': 'usage-full-report',
            text: '/ob-token-usage',
            onClick: () => UI.dispatchPrompt('/ob-token-usage Retrieve my exact Antigravity token consumption and render the interactive HTML report.', 'Token Usage'),
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-cta',
            'data-cta': 'usage-open-simulator',
            text: '/ob-token-simulator',
            onClick: () => UI.dispatchPrompt('/ob-token-simulator Estimate monthly Gemini token costs for my team with tiered routing and caching.', 'Token Simulator'),
          }),
        ]),
      ])
    );

    const heavyCardChildren = [
      el('div', { className: 'card-row', style: { marginBottom: '6px' } }, [
        el('div', null, [
          el('h3', { className: 'card-title', text: 'Heavy Thread Alerts (>150K Peak Context)' }),
          el('p', {
            className: 'muted',
            text: 'Long threads re-send 150K+ tokens on every turn. Use /compact or switch multi-step work to Orchestrator mode.',
          }),
        ]),
        el('span', { className: heavy.length > 0 ? 'pill pill-rust' : 'pill pill-ok', text: heavy.length + ' heavy' }),
      ]),
    ];

    if (heavy.length === 0) {
      heavyCardChildren.push(
        el('div', { className: 'heavy-thread-row' }, [
          el('span', { className: 'muted', text: 'All scanned local conversations are under 150K peak context.' }),
          el('div', { className: 'header-actions' }, [
            el('button', {
              type: 'button',
              className: 'btn',
              'data-cta': 'usage-tip-compact',
              text: 'Run /compact',
              onClick: () => UI.dispatchPrompt('/compact Compact this conversation to cut per-turn context tokens while keeping open decisions and next steps.', 'Compact Context'),
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-cta',
              'data-cta': 'usage-tip-orchestrator',
              text: 'Orchestrator Tips',
              onClick: () => UI.dispatchPrompt('/ob-orchestrator-guide Show how Orchestrator mode pairs a frontier planner with fast Hydrogen execution to stretch quota.', 'Orchestrator Tips'),
            }),
          ]),
        ])
      );
    } else {
      heavy.forEach((th) => {
        heavyCardChildren.push(
          el('div', { className: 'heavy-thread-row' }, [
            el('div', null, [
              el('strong', { text: (th.shortId || th.convId.slice(0, 8)) + '... · Peak ' + fmtCompactTokens(th.peakContextTokens) + ' ctx' }),
              el('div', {
                className: 'muted',
                text: (th.previewPrompt || 'Conversation session') + ' (' + th.turns + ' turns · ' + fmtCompactTokens(th.totalTokens) + ' total)',
              }),
            ]),
            el('div', { className: 'header-actions' }, [
              el('button', {
                type: 'button',
                className: 'btn',
                'data-cta': 'usage-compact-' + (th.shortId || 'thread'),
                text: '/compact',
                onClick: () => UI.dispatchPrompt('/compact Compact this conversation to reduce >150K peak context while preserving open decisions and next steps.', 'Compact Thread'),
              }),
              el('button', {
                type: 'button',
                className: 'btn btn-cta',
                'data-cta': 'usage-orch-' + (th.shortId || 'thread'),
                text: 'Orchestrator Tip',
                onClick: () => UI.dispatchPrompt('/ob-orchestrator-guide Show how to split this heavy thread and use Orchestrator mode to lower token burn.', 'Orchestrator Tip'),
              }),
            ]),
          ])
        );
      });
    }

    nodes.push(el('div', { className: 'card' }, heavyCardChildren));
    viewRoot.replaceChildren(...nodes);
  }

  function renderBulletins() {
    const feed = (state.bulletin && state.bulletin.feed) || { items: [] };
    const header = el('div', { className: 'card card-row' }, [
      el('div', null, [
        el('h3', { className: 'card-title', text: 'M-W-F Enablement Bulletins (Display-Only)' }),
        el('p', { className: 'muted', text: 'Source: ' + ((state.bulletin && state.bulletin.source) || 'bundled') + ' · Remote feeds cannot supply executable prompts.' }),
      ]),
      el('div', { className: 'header-actions' }, [
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'bulletin-restore',
          text: 'Restore Dismissed',
          onClick: () => {
            UI.clearDismissedBulletins();
            selectedDay = null;
            UI.showToast('Restored dismissed M-W-F banners.');
            render();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          'data-cta': 'bulletin-sync',
          text: 'Check Feed',
          onClick: async () => {
            state = await UI.apiPost('/api/bulletins/refresh', {});
            UI.showToast('Checked display-only bulletin feed (' + state.bulletin.source + ').');
            render();
          },
        }),
      ]),
    ]);
    const cards = (feed.items || []).map((item) =>
      el('div', { className: 'card card-row' }, [
        el('div', { style: { flex: '1' } }, [
          el('div', { className: 'bulletin-meta' }, [
            el('span', { className: 'pill pill-navy', text: item.daySlot }),
            el('span', { className: 'pill pill-gold', text: item.badge }),
            el('span', { className: 'muted', text: item.publishDate }),
          ]),
          el('div', { className: 'bulletin-title', text: item.title }),
          el('p', { className: 'bulletin-summary', text: item.summary }),
        ]),
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'bulletin-item-' + item.daySlot.toLowerCase(),
          text: item.ctaLabel,
          onClick: () => UI.triggerBulletinCta(item),
        }),
      ])
    );
    viewRoot.replaceChildren(header, ...cards);
  }

  function renderShareModal() {
    if (!shareOpen) {
      modalRoot.className = 'hidden';
      modalRoot.replaceChildren();
      return;
    }
    const cfg = (state && state.agency && state.agency.config) || {};
    const hub = cfg.enterpriseHub || {};
    const sharing = cfg.skillSharing || { mode: 'local-export', requireAdminApproval: true };
    const mode = sharing.mode || (hub.enabled ? 'tier-b-hub' : 'local-export');
    const skillsList = (state && Array.isArray(state.skillsList) ? state.skillsList : []).slice().sort((a, b) => {
      const ap = a.layer === 'personal' ? 0 : 1;
      const bp = b.layer === 'personal' ? 0 : 1;
      return ap - bp || a.slug.localeCompare(b.slug);
    });

    const slugIn = el('input', { className: 'input', type: 'text', placeholder: 'e.g. permit-intake-helper' });
    const titleIn = el('input', { className: 'input', type: 'text', placeholder: 'Short plain-language description' });
    const mdIn = el('textarea', { className: 'textarea', placeholder: '# My Reusable Skill\n\n1. Ask clarifying questions.\n2. Output a clean Markdown summary.' });
    const scanBox = el('div');

    const picker = el(
      'select',
      {
        className: 'select',
        'aria-label': 'Load an existing installed skill',
        onChange: async (ev) => {
          const val = ev.target.value;
          if (!val) return;
          const sep = val.indexOf('::');
          const plugin = val.slice(0, sep);
          const slug = val.slice(sep + 2);
          const match = skillsList.find((x) => x.plugin === plugin && x.slug === slug);
          const r = await UI.apiPost('/api/skills/read', { plugin, slug });
          if (r && r.ok) {
            slugIn.value = slug;
            titleIn.value = (match && match.description ? match.description : slug).slice(0, 80);
            mdIn.value = r.markdown || '';
            scanBox.replaceChildren();
            UI.showToast('Loaded /' + slug + ' into Share Skill.');
          } else {
            UI.showToast((r && r.error) || 'Could not load skill.');
          }
        },
      },
      [
        el('option', { value: '', text: 'Pick an existing Personal or Orbit skill to pre-fill (optional)...' }),
        ...skillsList.map((sk) =>
          el('option', {
            value: sk.plugin + '::' + sk.slug,
            text: (sk.layer === 'personal' ? '[Personal] ' : '[' + sk.plugin + '] ') + '/' + sk.slug,
          })
        ),
      ]
    );

    const targetUrl =
      mode === 'tier-b-hub'
        ? hub.hubBaseUrl || ''
        : sharing.submissionUrl || (mode === 'git-repo' && sharing.gitRepo ? 'https://github.com/' + sharing.gitRepo : '');
    const modeDesc =
      mode === 'git-repo' && sharing.gitRepo
        ? 'Central Git Repo: ' + sharing.gitRepo + ' (' + (sharing.gitBranch || 'main') + ' -> ' + (sharing.skillsPath || 'approved-skills') + '/). Export runs a static security pre-screen first; merge requires IT Admin approval.'
        : mode === 'tier-b-hub' && hub.hubBaseUrl
          ? 'Tier B Agency Hub: ' + hub.hubBaseUrl + '. Export a pre-screened SKILL.md, then submit inside your IAP-authenticated browser session for IT Admin review.'
          : 'No central Git repo configured yet (set one in Orbit Admin -> Configurations). Export validates and writes a clean SKILL.md to ' + (state.exportsRoot || '~/.gemini/antigravity/plugin_data/orbit-kit/exports/') + ' for peer or IT Admin review.';

    const renderScanResult = (passed, findings) => {
      if (passed) {
        scanBox.replaceChildren(el('div', { className: 'pill pill-ok', text: 'Pre-screen passed (0 blocking security findings)' }));
        return;
      }
      scanBox.replaceChildren(
        el('div', { className: 'card', style: { borderLeft: '4px solid var(--brand-rust)', padding: '8px 10px', marginBottom: '0' } }, [
          el('strong', { text: 'Blocked by static security pre-screen:' }),
          ...(findings || []).map((f) => el('div', { className: 'muted', text: f.id + ': ' + f.label })),
        ])
      );
    };

    const openTarget = (raw) => {
      try {
        const u = new URL(raw);
        if (u.protocol !== 'https:' || u.username || u.password) return;
        if (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.openExternal === 'function') {
          window.sidecar.ui.openExternal(u.toString());
        } else if (typeof window.open === 'function') {
          window.open(u.toString(), '_blank', 'noopener,noreferrer');
        }
        UI.showToast('Opened configured agency destination.');
      } catch {
        UI.showToast('Invalid HTTPS destination URL.');
      }
    };

    modalRoot.className = 'modal-backdrop';
    modalRoot.replaceChildren(
      el('div', { className: 'modal-card' }, [
        el('div', { className: 'card-row' }, [
          el('h3', { className: 'card-title', text: 'Share Skill for Admin Approval' }),
          el('div', { className: 'header-actions' }, [
            el('span', { className: 'pill pill-ok', text: 'Admin Review Required' }),
            el('button', {
              type: 'button',
              className: 'btn',
              text: 'Close',
              onClick: () => {
                shareOpen = false;
                renderShareModal();
              },
            }),
          ]),
        ]),
        el('p', { className: 'muted', text: modeDesc }),
        el('div', { className: 'form-stack' }, [
          picker,
          slugIn,
          titleIn,
          mdIn,
          scanBox,
          el('div', { className: 'card-row' }, [
            el('div', { className: 'header-actions' }, [
              el('button', {
                type: 'button',
                className: 'btn',
                'data-cta': 'prescreen-skill',
                text: 'Run Security Pre-Screen',
                onClick: async () => {
                  const r = await UI.apiPost('/api/skills/prescreen', { markdown: mdIn.value });
                  if (r && r.ok) renderScanResult(r.passed, r.findings);
                },
              }),
              el('button', {
                type: 'button',
                className: 'btn btn-cta',
                'data-cta': 'download-skill-md',
                text: 'Download SKILL.md',
                onClick: async () => {
                  const r = await UI.apiPost('/api/skills/prescreen', { markdown: mdIn.value });
                  if (r && r.ok && !r.passed) {
                    renderScanResult(false, r.findings);
                    UI.showToast('Fix blocking security findings before downloading.');
                    return;
                  }
                  const fn = (slugIn.value.trim().toLowerCase() || 'shared-skill').replace(/[^a-z0-9_-]/g, '-') + '.SKILL.md';
                  const blob = new Blob([mdIn.value], { type: 'text/markdown;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = el('a', { href: url, download: fn });
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                  UI.showToast('Downloaded ' + fn);
                },
              }),
              targetUrl
                ? el('button', {
                    type: 'button',
                    className: 'btn',
                    text: mode === 'git-repo' ? 'Open Git Repo \u2197' : 'Open Submission Link \u2197',
                    onClick: () => openTarget(targetUrl),
                  })
                : null,
            ]),
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              'data-cta': 'export-skill-submit',
              text: 'Export to exports/',
              onClick: async () => {
                const res = await UI.apiPost('/api/skills/export', { slug: slugIn.value, title: titleIn.value, markdown: mdIn.value });
                if (res && res.ok) {
                  state = res;
                  shareOpen = false;
                  UI.showToast('Pre-screen passed & exported to ' + res.exportedPath);
                  render();
                } else {
                  if (res && Array.isArray(res.findings)) renderScanResult(false, res.findings);
                  UI.showToast((res && res.error) || 'Export failed.');
                }
              },
            }),
          ]),
        ]),
      ])
    );
  }

  function render() {
    document.querySelectorAll('.nav-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === activeTab);
    });
    if (!state) return;
    if (activeTab === 'overview') renderOverview();
    else if (activeTab === 'actions') renderActions();
    else if (activeTab === 'initiatives') renderInitiatives();
    else if (activeTab === 'stakeholders') renderStakeholders();
    else if (activeTab === 'usage') renderUsageHygiene();
    else if (activeTab === 'bulletins') renderBulletins();
    renderShareModal();
  }

  document.querySelectorAll('.nav-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (VALID_TABS.has(btn.dataset.tab)) {
        activeTab = btn.dataset.tab;
        if (activeTab === 'usage' && !usageData) {
          loadUsageHygiene(false);
        }
        render();
      }
    });
  });

  document.getElementById('btn-open-skills').addEventListener('click', () => {
    UI.openSiblingPanelHint(brandInfo.shortPrefix + ' Skills', { tabType: 'sidecarView', uri: 'sidecar://orbit-onboarding/orbit-skills/' });
  });
  document.getElementById('btn-share-skill').addEventListener('click', () => {
    shareOpen = true;
    renderShareModal();
  });
  document.getElementById('btn-refresh').addEventListener('click', async () => {
    const res = await UI.apiPost('/api/agency/sync', {});
    if (res && res.ok) {
      if (applyState(res)) return;
      const sy = res.sync;
      if (sy && sy.synced) {
        const parts = [];
        if (sy.installed > 0) parts.push(sy.installed + ' agency skill' + (sy.installed === 1 ? '' : 's') + ' synced');
        if (sy.pruned > 0) parts.push(sy.pruned + ' retired');
        if (sy.bulletinUpdated) parts.push('bulletins updated');
        UI.showToast(
          parts.length > 0
            ? 'Refreshed (' + parts.join(', ') + ').'
            : 'Refreshed · Agency catalog up to date (' + (sy.totalApproved || 0) + ' approved).'
        );
        return;
      }
      if (sy && sy.error) {
        UI.showToast('Refreshed local state (mirror warning: ' + sy.error + ').');
        return;
      }
      UI.showToast('Refreshed.');
      return;
    }
    await loadState();
    UI.showToast('Refreshed.');
  });

  if (window.OrbitClawyLive) {
    window.OrbitClawyLive.init({ getState: () => state, onRender: render });
  }

  loadState();
})();
