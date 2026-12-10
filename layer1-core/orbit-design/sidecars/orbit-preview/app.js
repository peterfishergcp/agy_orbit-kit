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
  let saveBanner = null; // { mode: 'browser' | 'host', badge, pathText, tip, savedPath }
  let brandInfo = { shortPrefix: 'Orbit', displayName: 'Public Sector Agency', sourceLabel: 'Local Default' };
  const viewRoot = document.getElementById('view-root');

  function openInUnsandboxedTab(urlPath) {
    const baseOrigin =
      window.location && window.location.origin && window.location.origin !== 'null'
        ? window.location.origin
        : 'http://127.0.0.1';
    const fullUrl = new URL(urlPath, baseOrigin).href;
    let opened = null;
    try {
      opened = window.open(fullUrl, '_blank');
    } catch (_) {
      opened = null;
    }
    if (!opened) return false;
    try {
      opened.opener = null;
    } catch (_) {}
    return true;
  }

  function copyPathSafe(text) {
    const str = String(text || '');
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(str).then(
        () => true,
        () => false
      );
    }
    return Promise.resolve(false);
  }

  async function selectArtifact(fileObj) {
    if (!fileObj) return;
    selectedId = fileObj.id;
    selectedName = fileObj.name;
    saveBanner = null;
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
    if (v) v.textContent = 'PF-ORBIT-KIT · v' + (state.suiteVersion || '1.3.0');
    if (files.length > 0 && (!selectedId || !files.some((f) => f.id === selectedId))) {
      await selectArtifact(files[0]);
      return;
    }
    render();
  }

  async function saveToHostDownloads(customTip) {
    if (!selectedId) {
      UI.showToast('No artifact loaded to save.');
      return false;
    }
    try {
      const res = await UI.apiPost('/api/save-download', { id: selectedId });
      if (res && res.ok) {
        saveBanner = {
          mode: 'host',
          badge: '\u2713 Saved to Host Downloads',
          pathText: res.savedPath || ('Downloads/' + (res.fileName || selectedName)),
          tip:
            customTip ||
            'Saved directly to the host machine Downloads folder. Double-click to open or print in Chrome, Safari, or Edge.',
          savedPath: res.savedPath || '',
        };
        UI.showToast('Saved to Downloads/' + (res.fileName || selectedName));
        render();
        return true;
      }
      UI.showToast('Save failed: ' + ((res && res.error) || 'Could not write to Downloads'));
    } catch (_) {
      UI.showToast('Could not save to Downloads - try Open in Browser instead.');
    }
    return false;
  }

  function downloadCurrent(customTip) {
    if (!selectedId || !selectedName) {
      UI.showToast('No artifact loaded to download.');
      return;
    }
    if (openInUnsandboxedTab('/download?id=' + encodeURIComponent(selectedId))) {
      saveBanner = {
        mode: 'browser',
        badge: '\u2713 Download started in your browser',
        pathText: selectedName,
        tip:
          customTip ||
          'Check your browser Downloads bar (Cmd+J / Ctrl+J). Using a local Desktop install and want a direct host copy too? Click Save to Host.',
        savedPath: '',
      };
      UI.showToast('Downloading ' + selectedName + ' in browser...');
      render();
      return;
    }
    saveToHostDownloads(customTip);
  }

  function openCurrentInBrowser() {
    if (!selectedId) {
      UI.showToast('No artifact loaded to open.');
      return;
    }
    if (openInUnsandboxedTab('/api/raw?id=' + encodeURIComponent(selectedId))) {
      UI.showToast('Opened full-screen in browser tab');
      return;
    }
    saveToHostDownloads(
      'This app did not hand back a browser tab, so the file was saved to Downloads. Double-click it there to open in Chrome, Safari, or Edge.'
    );
  }

  function printCurrent() {
    if (!selectedId) {
      UI.showToast('No artifact loaded to print.');
      return;
    }
    if (openInUnsandboxedTab('/api/raw?id=' + encodeURIComponent(selectedId) + '&autoprint=1')) {
      UI.showToast('Opened full-page print preview in browser tab');
      return;
    }
    saveToHostDownloads('Saved to Downloads - open in Chrome, Safari, or Edge and press Cmd+P / Ctrl+P to print or save as PDF.');
  }

  function formatDate(iso) {
    return String(iso || '').slice(0, 10) || 'recent';
  }

  function buildSaveBannerNode() {
    if (!saveBanner) return null;
    const actionBtns = [];
    if (saveBanner.mode === 'browser') {
      actionBtns.push(
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'save-host-downloads',
          text: 'Save to Host ~/Downloads',
          onClick: () => saveToHostDownloads(),
        })
      );
    } else if (saveBanner.savedPath) {
      actionBtns.push(
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'copy-saved-path',
          text: 'Copy Path',
          onClick: () => {
            copyPathSafe(saveBanner.savedPath).then((ok) => {
              UI.showToast(ok ? 'Copied Downloads path to clipboard' : saveBanner.savedPath);
            });
          },
        })
      );
    }
    actionBtns.push(
      el('button', {
        type: 'button',
        className: 'btn',
        'aria-label': 'Dismiss download notice',
        'data-cta': 'dismiss-save-banner',
        text: '\u00D7',
        onClick: () => {
          saveBanner = null;
          render();
        },
      })
    );
    return el('div', { className: 'save-confirm-banner', role: 'status', 'aria-live': 'polite' }, [
      el('div', { className: 'save-confirm-main' }, [
        el('span', { className: 'save-confirm-badge', text: saveBanner.badge }),
        el('code', { className: 'save-confirm-path', text: saveBanner.pathText }),
        el('span', { className: 'save-confirm-tip', text: saveBanner.tip }),
      ]),
      el('div', { className: 'save-confirm-actions' }, actionBtns),
    ]);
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
    const bannerNode = buildSaveBannerNode();
    if (bannerNode) nodes.push(bannerNode);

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
      id: 'preview-frame',
      className: 'preview-frame',
      title: selectedName || 'Artifact Preview',
      sandbox: 'allow-scripts allow-forms allow-downloads allow-modals allow-popups',
      srcdoc: selectedHtml,
    });

    nodes.push(
      el('div', { className: 'preview-toolbar' }, [
        picker,
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'open-in-browser',
          text: 'Open in Browser \u2197',
          onClick: openCurrentInBrowser,
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'download-html',
          text: 'Download HTML \u2193',
          onClick: () => downloadCurrent(),
        }),
        el('button', {
          type: 'button',
          className: 'btn',
          'data-cta': 'print-hint',
          text: 'Print / PDF',
          onClick: printCurrent,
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

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('message', (ev) => {
      const frame = document.getElementById('preview-frame');
      if (!frame || !ev || ev.source !== frame.contentWindow) return;
      if (!ev.data || ev.data.type !== 'orbit-preview-action') return;
      if (ev.data.action === 'print') {
        printCurrent();
      } else if (ev.data.action === 'download') {
        downloadCurrent();
      }
    });
  }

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
