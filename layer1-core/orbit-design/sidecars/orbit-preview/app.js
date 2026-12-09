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
  const KINDS = [
    { id: 'all', label: 'All' },
    { id: 'dashboard', label: 'Dashboards' },
    { id: 'slides', label: 'Slides' },
    { id: 'flyer', label: 'Flyers & Memos' },
    { id: 'other', label: 'Other' },
  ];

  let state = null;
  let searchQuery = '';
  let kindFilter = 'all';
  let browseOpen = false;
  let selectedId = '';
  let selectedName = '';
  let selectedHtml = '';
  let brandInfo = { shortPrefix: 'Orbit', displayName: 'Public Sector Agency', sourceLabel: 'Local Default' };
  const viewRoot = document.getElementById('view-root');

  async function selectArtifact(fileObj) {
    if (!fileObj) return;
    selectedId = fileObj.id;
    selectedName = fileObj.name;
    const res = await UI.apiPost('/api/deliverable/read', { id: fileObj.id });
    if (res && res.ok) {
      selectedHtml = res.html || '';
      render();
    } else {
      UI.showToast((res && res.error) || 'Could not open artifact.');
    }
  }

  async function loadState() {
    const data = await UI.apiGet('/api/state');
    if (data && data.suiteVersion && UI.checkVersionReload(data.suiteVersion)) return;
    state = data;
    brandInfo = UI.applyAgencyBrand(state.agency);
    const files = state.files || [];
    const t = document.getElementById('header-title');
    const s = document.getElementById('header-sub');
    const m = document.getElementById('brand-badge');
    const h = document.getElementById('btn-open-hub');
    const v = document.getElementById('footer-ver');
    if (t) t.textContent = brandInfo.shortPrefix + ' Preview';
    if (s) s.textContent = brandInfo.displayName + ' · ' + files.length + ' HTML artifact' + (files.length === 1 ? '' : 's') + ' indexed';
    if (m && !m.getAttribute('data-svg-icon')) m.textContent = brandInfo.shortPrefix.slice(0, 3).toUpperCase();
    if (h) h.textContent = brandInfo.shortPrefix + ' Hub';
    if (v) v.textContent = 'PF-ORBIT-KIT · v' + (state.suiteVersion || '1.2.1');
    if (files.length > 0 && (!selectedId || !files.some((f) => f.id === selectedId))) {
      await selectArtifact(files[0]);
      return;
    }
    render();
  }

  function downloadCurrent() {
    if (!selectedName || !selectedHtml) {
      UI.showToast('No artifact loaded to download.');
      return;
    }
    try {
      const blob = new Blob([selectedHtml], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: selectedName });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      UI.showToast('Downloaded ' + selectedName);
    } catch {
      UI.showToast('Download unavailable inside this preview frame.');
    }
  }

  function formatDate(iso) {
    return String(iso || '').slice(0, 10) || 'recent';
  }

  function render() {
    if (!state) return;
    const allFiles = state.files || [];
    const q = searchQuery.trim().toLowerCase();
    const filtered = allFiles.filter((f) => {
      if (kindFilter !== 'all' && (f.kind || 'other') !== kindFilter) return false;
      if (!q) return true;
      return (
        String(f.title || '').toLowerCase().includes(q) ||
        String(f.name || '').toLowerCase().includes(q) ||
        String(f.kind || '').toLowerCase().includes(q) ||
        String(f.source || '').toLowerCase().includes(q)
      );
    });

    const searchIn = el('input', {
      type: 'search',
      id: 'artifact-search-input',
      placeholder: 'Search saved dashboards, slides, flyers, and past artifacts...',
      value: searchQuery,
      onInput: (ev) => {
        searchQuery = ev.target.value || '';
        render();
      },
    });
    searchIn.value = searchQuery;

    const topSearch = el('div', { className: 'ob-search-pill' }, [
      el('span', { className: 'ob-search-icon' }, [UI.buildSearchIcon()]),
      searchIn,
      q
        ? el('button', {
            type: 'button',
            className: 'btn',
            'data-cta': 'clear-search',
            text: 'Clear',
            onClick: () => {
              searchQuery = '';
              render();
            },
          })
        : null,
      el('span', { className: 'ob-count-pill', text: filtered.length + ' / ' + allFiles.length }),
      el('button', {
        type: 'button',
        className: 'btn' + (browseOpen || q ? ' btn-primary' : ''),
        'data-cta': 'toggle-artifact-browser',
        text: browseOpen || q ? 'Hide History' : 'Browse All',
        onClick: () => {
          browseOpen = !browseOpen;
          render();
        },
      }),
    ]);

    const chips = el(
      'div',
      { className: 'chip-row' },
      KINDS.map((k) => {
        const count = k.id === 'all' ? allFiles.length : allFiles.filter((f) => (f.kind || 'other') === k.id).length;
        return el('button', {
          type: 'button',
          className: 'btn' + (kindFilter === k.id ? ' btn-primary' : ''),
          'data-cta': 'kind-' + k.id,
          text: k.label + ' (' + count + ')',
          onClick: () => {
            kindFilter = k.id;
            render();
          },
        });
      })
    );

    if (allFiles.length === 0) {
      viewRoot.replaceChildren(
        topSearch,
        el('div', { className: 'card' }, [
          el('h2', { className: 'card-title', text: 'No HTML Artifacts Discovered Yet' }),
          el('p', {
            className: 'muted',
            text: 'Run /ob-dashboard, /ob-slides, or /ob-doc-design. Orbit Preview indexes both ' + (state.deliverablesRoot || '~/.gemini/antigravity/plugin_data/orbit-kit/deliverables/') + ' and recent conversation HTML artifacts automatically.',
          }),
          el('div', { className: 'chip-row' }, [
            el('button', {
              type: 'button',
              className: 'btn btn-cta',
              'data-cta': 'create-dashboard',
              text: 'Build Dashboard \u2192',
              onClick: () => UI.dispatchPrompt(UI.LOCAL_STARTER_PROMPTS['ob-dashboard'], 'New Dashboard'),
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-cta',
              'data-cta': 'create-slides',
              text: 'Create Slide Deck \u2192',
              onClick: () => UI.dispatchPrompt(UI.LOCAL_STARTER_PROMPTS['ob-slides'], 'New Slide Deck'),
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-cta',
              'data-cta': 'create-flyer',
              text: 'Create 1-Page Flyer \u2192',
              onClick: () => UI.dispatchPrompt(UI.LOCAL_STARTER_PROMPTS['ob-doc-design'], 'New Flyer'),
            }),
          ]),
        ])
      );
      return;
    }

    const nodes = [topSearch, chips];

    if (browseOpen || q) {
      if (filtered.length === 0) {
        nodes.push(el('div', { className: 'card muted', text: 'No HTML artifacts match "' + searchQuery + '".' }));
      } else {
        nodes.push(
          el(
            'div',
            { className: 'artifact-results' },
            filtered.map((f, idx) => {
              const kind = f.kind || 'other';
              const theme = UI.getSkillTheme(null, kind);
              return el(
                'button',
                {
                  type: 'button',
                  className: 'artifact-item' + (f.id === selectedId ? ' active' : ''),
                  'data-accent': theme.accent,
                  onClick: () => {
                    browseOpen = false;
                    selectArtifact(f);
                  },
                },
                [
                  el('div', { className: 'artifact-item-copy' }, [
                    el('div', { className: 'ob-cat-meta-row' }, [
                      el('span', { className: 'ob-num-badge', text: UI.formatCardIndex(idx + 1) }),
                      el('span', { className: 'ob-cat-pill' }, [
                        el('span', { className: 'ob-cat-dot', 'aria-hidden': 'true' }),
                        theme.label,
                      ]),
                    ]),
                    el('span', { className: 'artifact-item-title', text: f.title || f.name }),
                    el('span', { className: 'artifact-item-meta', text: (f.source || 'Artifact') + ' · ' + formatDate(f.updatedIso) + ' · ' + Math.ceil((f.bytes || 0) / 1024) + ' KB' }),
                  ]),
                  UI.buildMiniPreview(UI.pickPreviewKind(kind), theme.accent),
                ]
              );
            })
          )
        );
      }
    }

    const pickerList = filtered.length > 0 ? filtered : allFiles;
    const picker = el(
      'select',
      {
        className: 'select',
        'aria-label': 'Select HTML artifact',
        onChange: (ev) => {
          const hit = allFiles.find((x) => x.id === ev.target.value);
          if (hit) selectArtifact(hit);
        },
      },
      pickerList.map((f) =>
        el('option', {
          value: f.id,
          text: (f.title || f.name) + ' · ' + (f.source || 'Artifact') + ' · ' + formatDate(f.updatedIso) + ' (' + Math.ceil((f.bytes || 0) / 1024) + ' KB)',
        })
      )
    );
    picker.value = selectedId;

    const frame = el('iframe', {
      className: 'preview-frame',
      title: selectedName || 'Artifact Preview',
      sandbox: 'allow-scripts allow-modals allow-downloads',
      srcdoc: selectedHtml,
    });

    nodes.push(
      el('div', { className: 'preview-toolbar' }, [
        picker,
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'download-html',
          text: 'Download HTML',
          onClick: downloadCurrent,
        }),
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'print-hint',
          text: 'Print / PDF',
          onClick: () => {
            if (typeof window.print === 'function') window.print();
            UI.showToast('Use Download HTML for full-page Chrome/Edge Print to PDF.');
          },
        }),
      ]),
      frame
    );

    viewRoot.replaceChildren(...nodes);
  }

  document.getElementById('btn-open-hub').addEventListener('click', () => {
    UI.openSiblingPanelHint(brandInfo.shortPrefix + ' Hub', { tabType: 'sidecarView', uri: 'sidecar://orbit-hub/orbit-hub/' });
  });
  document.getElementById('btn-refresh').addEventListener('click', async () => {
    await loadState();
    UI.showToast('Refreshed artifact index.');
  });

  let lastAutoRefreshMs = Date.now();
  const maybeAutoRefresh = () => {
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - lastAutoRefreshMs < 4000) return;
    lastAutoRefreshMs = now;
    loadState();
  };
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', maybeAutoRefresh);
  }
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('focus', maybeAutoRefresh);
  }

  loadState();
})();
