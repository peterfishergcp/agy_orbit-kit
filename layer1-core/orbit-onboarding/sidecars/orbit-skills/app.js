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
  const LAYERS = [
    { id: 'all', label: 'All Layers' },
    { id: 'layer1', label: 'Layer 1 Core' },
    { id: 'layer2', label: 'Layer 2 Packs' },
    { id: 'admin', label: 'Admin' },
    { id: 'agency', label: 'Agency Approved' },
    { id: 'personal', label: 'Personal' },
  ];
  const GROUP_ORDER = [
    { id: 'orbit-design', label: 'Design, Dashboards & Spreadsheets', badge: 'Core', accent: 'red', short: 'Design Studio' },
    { id: 'orbit-hub', label: 'Workspace Hub, Memory & Briefs', badge: 'Core', accent: 'green', short: 'Memory & Ops' },
    { id: 'orbit-onboarding', label: 'Onboarding, Voice & Model Guides', badge: 'Core', accent: 'blue', short: 'Onboarding' },
    { id: 'orbit-cloud', label: 'Cloud Engineering & Prototype Rescue', badge: 'Core', accent: 'blue', short: 'Cloud & Data' },
    { id: 'orbit-security', label: 'Security & IAM Guardrails', badge: 'Core', accent: 'red', short: 'Security' },
    { id: 'orbit-automations', label: 'Scheduled Automations', badge: 'Core', accent: 'green', short: 'Automations' },
    { id: 'orbit-pack-gov', label: 'Government Services Pack', badge: 'Layer 2', accent: 'amber', short: 'Gov Services' },
    { id: 'orbit-pack-higher-ed', label: 'Higher Education Pack', badge: 'Layer 2', accent: 'amber', short: 'Higher Ed' },
    { id: 'orbit-pack-deepmind-science', label: 'Deep Mind Science', badge: 'Layer 2', accent: 'blue', short: 'Deep Mind Science' },
    { id: 'orbit-agency-skills', label: 'Agency Approved Catalog', badge: 'Agency', accent: 'blue', short: 'Agency' },
    { id: 'orbit-admin', label: 'IT Admin Center Playbooks', badge: 'Admin', accent: 'amber', short: 'Admin' },
    { id: 'personal', label: 'My Personal Skills', badge: 'Personal', accent: 'green', short: 'Personal' },
  ];
  const LAYOUT_KEY = 'orbit-skills-layout';

  function readLayout() {
    try {
      const v = window.localStorage.getItem(LAYOUT_KEY);
      return v === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  }

  let state = null;
  let layerFilter = 'all';
  let layoutMode = readLayout();
  let query = '';
  let brandInfo = { shortPrefix: 'Orbit', displayName: 'Public Sector Agency', sourceLabel: 'Local Default' };
  const viewRoot = document.getElementById('view-root');

  function applyState(data) {
    if (data && data.suiteVersion && UI.checkVersionReload(data.suiteVersion)) return true;
    state = data;
    brandInfo = UI.applyAgencyBrand(state.agency);
    const t = document.getElementById('header-title');
    const s = document.getElementById('header-sub');
    const m = document.getElementById('brand-badge');
    const h = document.getElementById('btn-open-hub');
    const v = document.getElementById('footer-ver');
    const enabledCount = (state.skills || []).filter((x) => x.enabled).length;
    if (t) t.textContent = brandInfo.shortPrefix + ' Skills';
    if (s) s.textContent = brandInfo.displayName + ' · ' + enabledCount + ' of ' + (state.skills || []).length + ' enabled';
    if (m && !m.getAttribute('data-svg-icon')) m.textContent = brandInfo.shortPrefix.slice(0, 3).toUpperCase();
    if (h) h.textContent = brandInfo.shortPrefix + ' Hub';
    if (v) v.textContent = 'PF-ORBIT-KIT · v' + (state.suiteVersion || '1.6.2');
    render();
    return false;
  }

  async function loadState() {
    const data = await UI.apiGet('/api/state');
    applyState(data);
  }

  function renderSkillCard(sk, grpInfo, idx, total) {
    const theme = grpInfo || UI.getSkillTheme(sk.plugin);
    const accent = theme.accent || 'blue';
    const catLabel = theme.short || theme.label || sk.layer;
    const badgeLabel = theme.badge || sk.layer;
    const numText = UI.formatCardIndex(idx, layoutMode === 'list' ? total : 0);
    const preview = UI.buildMiniPreview(UI.pickPreviewKind(sk.slug), accent);

    return el('article', { className: 'ob-cat-card skill-card' + (sk.enabled ? '' : ' disabled'), 'data-accent': accent }, [
      el('div', { className: 'ob-cat-card-main' }, [
        el('div', { className: 'ob-cat-card-copy' }, [
          el('div', { className: 'ob-cat-meta-row' }, [
            el('span', { className: 'ob-num-badge', text: numText }),
            el('span', { className: 'ob-cat-pill' }, [
              el('span', { className: 'ob-cat-dot', 'aria-hidden': 'true' }),
              catLabel,
            ]),
            sk.isNew ? el('span', { className: 'pill pill-new', text: 'NEW' }) : null,
          ]),
          el('div', { className: 'skill-cmd', text: sk.command }),
          el('p', { className: 'skill-desc', text: sk.description, title: sk.description }),
        ]),
        preview,
      ]),
      el('div', { className: 'ob-cat-stat-row' }, [
        el('div', { className: 'ob-stat-chip' }, [
          el('span', { className: 'ob-stat-val', text: badgeLabel }),
          el('span', { className: 'ob-stat-lbl', text: 'tier' }),
        ]),
        el('div', { className: 'ob-stat-chip' }, [
          el('span', { className: 'ob-stat-val', text: sk.enabled ? 'On' : 'Off' }),
          el('span', { className: 'ob-stat-lbl', text: 'status' }),
        ]),
      ]),
      el('div', { className: 'ob-cat-card-foot' }, [
        el('label', { className: 'skill-toggle' }, [
          el('input', {
            type: 'checkbox',
            checked: sk.enabled,
            'data-cta': 'toggle-' + sk.slug,
            onChange: async () => {
              const res = await UI.apiPost('/api/skills/toggle', { plugin: sk.plugin, slug: sk.slug, enabled: !sk.enabled });
              if (res && res.ok) {
                state = res;
                UI.showToast((sk.enabled ? 'Disabled ' : 'Enabled ') + sk.command);
                render();
              } else {
                UI.showToast((res && res.error) || 'Toggle failed.');
              }
            },
          }),
          sk.enabled ? 'Enabled' : 'Disabled',
        ]),
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'try-' + sk.slug,
          text: 'Try \u2192',
          onClick: () => UI.dispatchPrompt(UI.LOCAL_STARTER_PROMPTS[sk.slug] || sk.command + ' Help me get started.', sk.command),
        }),
      ]),
    ]);
  }

  function render() {
    if (!state) return;
    const prevActive = document.activeElement;
    const restoreSearch = Boolean(prevActive && prevActive.id === 'skills-search-input');
    const caretPos = restoreSearch && typeof prevActive.selectionStart === 'number' ? prevActive.selectionStart : null;

    const all = state.skills || [];
    const enabledTotal = all.filter((x) => x.enabled).length;
    const q = query.trim().toLowerCase();
    const groupLabelById = new Map(GROUP_ORDER.map((g) => [g.id, g.label.toLowerCase()]));
    const filtered = all.filter((sk) => {
      if (layerFilter !== 'all' && sk.layer !== layerFilter) return false;
      if (!q) return true;
      const grpLbl = groupLabelById.get(sk.plugin) || '';
      return sk.slug.toLowerCase().includes(q) || sk.description.toLowerCase().includes(q) || sk.plugin.toLowerCase().includes(q) || grpLbl.includes(q);
    });

    const countFor = (layerId) => (layerId === 'all' ? all.length : all.filter((x) => x.layer === layerId).length);
    const activeLayerMeta = LAYERS.find((l) => l.id === layerFilter) || LAYERS[0];

    const searchIn = el('input', {
      id: 'skills-search-input',
      type: 'search',
      placeholder: 'Search ' + all.length + ' ' + brandInfo.shortPrefix + ' skills, /commands, or packs...',
      value: query,
      onInput: (ev) => {
        query = ev.target.value || '';
        render();
      },
    });
    searchIn.value = query;

    const clawyApi = window.OrbitClawyLive;
    const clawyUi = clawyApi && typeof clawyApi.getUiState === 'function' ? clawyApi.getUiState() : { drawerOpen: false, liveState: 'idle' };
    const mascotUri = state.clawyMascotDataUri || '';
    const leadingBadge = mascotUri
      ? el(
          'button',
          {
            type: 'button',
            className: 'ask-clawy-btn',
            title: 'Toggle Ask Clawy assistant',
            onClick: () => {
              if (clawyApi && typeof clawyApi.toggleDrawer === 'function') clawyApi.toggleDrawer(searchIn.value);
            },
          },
          [el('img', { className: 'ask-clawy-avatar', src: mascotUri, alt: 'Clawy' })]
        )
      : el('span', { className: 'ob-search-icon' }, [UI.buildSearchIcon()]);

    const liveLabel = clawyUi.liveState === 'live' ? 'Stop Live' : clawyUi.liveState === 'connecting' ? 'Connecting...' : 'Live';
    const liveIcon = UI.svgEl('svg', { width: '13', height: '13', viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': 'true' }, [
      UI.svgEl('rect', { x: '1.5', y: '5.5', width: '2', height: '5', rx: '1' }),
      UI.svgEl('rect', { x: '5', y: '3', width: '2', height: '10', rx: '1' }),
      UI.svgEl('rect', { x: '8.5', y: '1.5', width: '2', height: '13', rx: '1' }),
      UI.svgEl('rect', { x: '12', y: '4.5', width: '2', height: '7', rx: '1' }),
    ]);

    const searchPill = el('div', { className: 'ob-search-pill skills-ask-pill' }, [
      leadingBadge,
      searchIn,
      el('div', { className: 'skills-ask-actions' }, [
        el('span', { className: 'ob-count-pill', text: filtered.length + ' / ' + all.length }),
        el('button', {
          type: 'button',
          id: 'btn-ask-clawy',
          className: 'btn btn-clawy' + (clawyUi.drawerOpen ? ' btn-primary' : ''),
          'data-cta': 'ask-clawy-toggle',
          text: 'Clawy',
          onClick: () => {
            if (clawyApi && typeof clawyApi.toggleDrawer === 'function') clawyApi.toggleDrawer(searchIn.value);
          },
        }),
        el(
          'button',
          {
            type: 'button',
            id: 'btn-clawy-live',
            className: 'btn btn-live' + (clawyUi.liveState === 'live' ? ' is-live' : clawyUi.liveState === 'connecting' ? ' is-connecting' : ''),
            'data-cta': 'clawy-live-toggle',
            onClick: () => {
              if (clawyApi && typeof clawyApi.toggleLive === 'function') clawyApi.toggleLive();
            },
          },
          [liveIcon, liveLabel]
        ),
      ]),
    ]);

    const heroBar = el('div', { className: 'ob-hero-bar' }, [
      el('div', null, [
        el('div', { className: 'ob-hero-eyebrow', text: activeLayerMeta.label + ' · ' + enabledTotal + ' enabled' }),
        el('h2', { className: 'ob-hero-title' }, [
          all.length + ' ' + brandInfo.shortPrefix + ' skills. ',
          el('span', { className: 'ob-hero-accent', text: 'Ready to run.' }),
        ]),
      ]),
      el('div', { className: 'header-actions' }, [
        el('button', {
          type: 'button',
          className: 'btn' + (layoutMode === 'list' ? ' btn-primary' : ''),
          'aria-pressed': layoutMode === 'list' ? 'true' : 'false',
          'data-cta': 'toggle-layout',
          text: layoutMode === 'grid' ? 'Detailed List' : '2-Col Grid',
          onClick: () => {
            layoutMode = layoutMode === 'grid' ? 'list' : 'grid';
            try { window.localStorage.setItem(LAYOUT_KEY, layoutMode); } catch {}
            UI.showToast(layoutMode === 'list' ? 'Switched to detailed list view.' : 'Switched to 2-column grid view.');
            render();
          },
        }),
        el('span', { className: 'ob-count-pill ob-hero-count', text: 'v' + (state.suiteVersion || '1.6.2') }),
      ]),
    ]);

    const chips = LAYERS.map((l) =>
      el('button', {
        type: 'button',
        className: 'btn' + (layerFilter === l.id ? ' btn-primary' : ''),
        'data-cta': 'filter-' + l.id,
        text: l.label + ' (' + countFor(l.id) + ')',
        onClick: () => {
          layerFilter = l.id;
          render();
        },
      })
    );

    const companionCard = el('div', { className: 'card companion-card card-row', 'data-accent': 'blue' }, [
      el('div', null, [
        el('div', { className: 'ob-cat-meta-row' }, [
          el('span', { className: 'ob-cat-pill' }, [
            el('span', { className: 'ob-cat-dot', 'aria-hidden': 'true' }),
            'Companion Marketplace',
          ]),
        ]),
        el('strong', { text: 'google-cloud-developer' }),
        el('p', { className: 'muted', text: 'Install Google Cloud deep-dive skills directly from Antigravity Marketplace instead of bundling duplicates.' }),
      ]),
      el('button', {
        type: 'button',
        className: 'btn',
        'data-cta': 'open-companion-docs',
        text: 'View Catalog \u2197',
        onClick: () => UI.openExternalUrl(state.companionGuideUrl || 'https://github.com/google/skills/tree/main/plugins/cloud/google-cloud-developer'),
      }),
    ]);

    const groupedNodes = [];
    const byPlugin = new Map();
    for (const sk of filtered) {
      if (!byPlugin.has(sk.plugin)) byPlugin.set(sk.plugin, []);
      byPlugin.get(sk.plugin).push(sk);
    }

    const containerClass = layoutMode === 'list' ? 'ob-cat-list' : 'ob-cat-grid';
    let runningIdx = 0;
    const totalShown = filtered.length;
    const handled = new Set();
    for (const grp of GROUP_ORDER) {
      const items = byPlugin.get(grp.id);
      if (!items || items.length === 0) continue;
      handled.add(grp.id);
      items.sort((a, b) => Number(Boolean(b.isNew)) - Number(Boolean(a.isNew)) || a.slug.localeCompare(b.slug));
      const startNum = runningIdx + 1;
      const cards = items.map((sk) => renderSkillCard(sk, grp, ++runningIdx, totalShown));
      const rangeText = startNum === runningIdx ? UI.formatCardIndex(startNum) : UI.formatCardIndex(startNum) + '-' + UI.formatCardIndex(runningIdx);
      groupedNodes.push(
        el('div', { className: 'ob-section-bar', 'data-accent': grp.accent }, [
          el('div', { className: 'ob-section-left' }, [
            el('span', { className: 'ob-num-badge', text: rangeText }),
            el('h3', { className: 'section-title', text: grp.label }),
          ]),
          el('span', { className: 'ob-cat-pill', text: items.length + ' skill' + (items.length === 1 ? '' : 's') }),
        ]),
        el('div', { className: containerClass }, cards)
      );
    }
    for (const [pluginId, items] of byPlugin.entries()) {
      if (handled.has(pluginId)) continue;
      const fallbackTheme = UI.getSkillTheme(pluginId);
      const cards = items.map((sk) => renderSkillCard(sk, { accent: fallbackTheme.accent, short: fallbackTheme.label, badge: sk.layer }, ++runningIdx, totalShown));
      groupedNodes.push(
        el('div', { className: 'ob-section-bar', 'data-accent': fallbackTheme.accent }, [
          el('h3', { className: 'section-title', text: pluginId }),
          el('span', { className: 'ob-cat-pill', text: String(items.length) }),
        ]),
        el('div', { className: containerClass }, cards)
      );
    }

    const clawyDrawer = window.OrbitClawyLive ? window.OrbitClawyLive.buildDrawer() : null;

    viewRoot.replaceChildren(
      searchPill,
      ...(clawyDrawer ? [clawyDrawer] : []),
      heroBar,
      el('div', { className: 'chip-row' }, chips),
      companionCard,
      ...(groupedNodes.length > 0 ? groupedNodes : [el('div', { className: 'card muted', text: 'No skills match your current filter.' })])
    );

    if (restoreSearch && typeof searchIn.focus === 'function') {
      searchIn.focus();
      if (caretPos !== null && typeof searchIn.setSelectionRange === 'function') {
        try { searchIn.setSelectionRange(caretPos, caretPos); } catch {}
      }
    }
  }

  if (window.OrbitClawyLive) {
    window.OrbitClawyLive.init({ getState: () => state, onRender: render });
  }

  document.getElementById('btn-open-hub').addEventListener('click', () => {
    UI.openSiblingPanelHint(brandInfo.shortPrefix + ' Hub', { tabType: 'sidecarView', uri: 'sidecar://orbit-hub/orbit-hub/' });
  });
  document.getElementById('btn-refresh').addEventListener('click', async () => {
    const res = await UI.apiPost('/api/agency/sync', {});
    if (res && res.ok) {
      if (applyState(res)) return;
      const sy = res.sync;
      if (sy && sy.synced) {
        const parts = [];
        if (sy.installed > 0) parts.push(sy.installed + ' updated');
        if (sy.pruned > 0) parts.push(sy.pruned + ' retired');
        if (sy.bulletinUpdated) parts.push('bulletins synced');
        UI.showToast(
          parts.length > 0
            ? 'Synced agency catalog (' + parts.join(', ') + ').'
            : 'Agency catalog up to date (' + (sy.totalApproved || 0) + ' approved skill' + (sy.totalApproved === 1 ? '' : 's') + ').'
        );
        return;
      }
      if (sy && sy.error) {
        UI.showToast('Refreshed local skills (mirror warning: ' + sy.error + ').');
        return;
      }
      UI.showToast('Refreshed skills catalog.');
      return;
    }
    await loadState();
    UI.showToast('Refreshed skills catalog.');
  });

  loadState();
})();
