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

  const VALID_TABS = new Set(['catalog', 'submit', 'queue', 'bulletins', 'telemetry', 'audit']);
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MODEL_COLORS = ['#053254', '#d5a245', '#c1452c', '#2c6a98', '#11623a', '#64748b'];
  let activeTab = 'catalog';
  let currentUser = null;
  let allowedProjects = [];
  let orgName = 'Public Sector Agency';
  // In-memory only for local loopback dev testing (never persisted to localStorage/sessionStorage).
  let memoryDevEmail = '';
  let toastTimer = null;

  const viewRoot = document.getElementById('view-root');
  const orgTitle = document.getElementById('org-title');
  const userPill = document.getElementById('user-pill');
  const devAuthBar = document.getElementById('dev-auth-bar');
  const devEmailInput = document.getElementById('dev-email-input');
  const toastEl = document.getElementById('toast');

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        if (k === 'text') node.textContent = String(v);
        else if (k === 'className') node.className = String(v);
        else if (k === 'onClick') node.addEventListener('click', v);
        else if (k === 'onSubmit') node.addEventListener('submit', v);
        else node.setAttribute(k, String(v));
      }
    }
    if (Array.isArray(children)) {
      for (const ch of children) {
        if (ch === null || ch === undefined) continue;
        node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
      }
    }
    return node;
  }

  function svgEl(tag, attrs, children) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        if (k === 'text') node.textContent = String(v);
        else if (/^on/i.test(k) || /^javascript:/i.test(String(v).trim())) continue;
        else node.setAttribute(k, String(v));
      }
    }
    if (Array.isArray(children)) {
      for (const ch of children) {
        if (ch === null || ch === undefined) continue;
        node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
      }
    }
    return node;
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

  function showToast(msg) {
    toastEl.textContent = String(msg || '');
    toastEl.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 3200);
  }

  async function apiFetch(path, opts) {
    const headers = Object.assign({ Accept: 'application/json' }, (opts && opts.headers) || {});
    if (memoryDevEmail) {
      headers['X-Dev-User-Email'] = memoryDevEmail;
    }
    if (opts && opts.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(path, Object.assign({}, opts || {}, { headers }));
    const data = await resp.json().catch(() => ({ ok: false, error: 'Non-JSON response' }));
    return { status: resp.status, data };
  }

  function isLoopbackHost() {
    const h = window.location.hostname;
    return h === '127.0.0.1' || h === 'localhost';
  }

  function statusBadge(status) {
    if (status === 'APPROVED') return el('span', { className: 'pill pill-ok', text: 'APPROVED' });
    if (status === 'REJECTED') return el('span', { className: 'pill pill-err', text: 'REJECTED' });
    return el('span', { className: 'pill pill-warn', text: status || 'PENDING_REVIEW' });
  }

  async function loadSession() {
    const res = await apiFetch('/api/me');
    if (res.status === 200 && res.data.ok) {
      currentUser = res.data.user;
      orgName = res.data.orgName || orgName;
      allowedProjects = Array.isArray(res.data.allowedProjects) ? res.data.allowedProjects : [];
      orgTitle.textContent = orgName;
      userPill.textContent = currentUser.email + ' (' + currentUser.role + ')';
      devAuthBar.classList.add('hidden');
      return true;
    }
    currentUser = null;
    userPill.textContent = res.status === 503 ? 'IAP unconfigured (503)' : 'Authentication required (401)';
    if (res.status === 401 && isLoopbackHost()) {
      devAuthBar.classList.remove('hidden');
    }
    return false;
  }

  function renderUnauthed() {
    viewRoot.replaceChildren(
      el('div', { className: 'card' }, [
        el('h2', { className: 'card-title', text: 'Identity-Aware Proxy Session Required' }),
        el('p', {
          className: 'muted',
          text: 'Every /api/* endpoint fails closed without a verified IAP ES256 JWT assertion. For local loopback testing on 127.0.0.1, start with LOCAL_DEV_AUTH=1 and enter a dev identity above.',
        }),
      ])
    );
  }

  async function renderCatalog() {
    const res = await apiFetch('/api/catalog');
    if (res.status !== 200 || !res.data.ok) {
      viewRoot.replaceChildren(el('div', { className: 'card muted', text: res.data.error || 'Could not load catalog.' }));
      return;
    }
    const skills = res.data.skills || [];
    const previewBox = el('div', { className: 'card hidden' });

    if (skills.length === 0) {
      viewRoot.replaceChildren(
        el('div', { className: 'card' }, [
          el('h2', { className: 'card-title', text: 'Approved Agency Skills (0)' }),
          el('p', {
            className: 'muted',
            text: 'No agency-internal skills have been approved yet. Builders can propose a SKILL.md under Submit Skill for static pre-screen and IT Admin approval.',
          }),
        ])
      );
      return;
    }

    const cards = skills.map((s) =>
      el('div', { className: 'card' }, [
        el('div', { className: 'card-header' }, [
          el('h3', { className: 'card-title', text: s.title }),
          el('span', { className: 'pill pill-info', text: 'v' + s.version }),
        ]),
        el('p', { className: 'muted', text: '/' + s.slug + ' · ' + s.department + ' · ' + s.dataClassification }),
        el('p', { text: s.description || 'Approved agency skill bundle.' }),
        el('p', { className: 'muted', text: 'SHA-256: ' + String(s.sha256 || '').slice(0, 16) + '...' }),
        el('div', { className: 'row-actions' }, [
          el('button', {
            className: 'btn btn-secondary',
            type: 'button',
            text: 'Inspect SKILL.md',
            onClick: async () => {
              const b = await apiFetch('/api/catalog/' + encodeURIComponent(s.slug));
              if (b.status === 200 && b.data.ok) {
                previewBox.classList.remove('hidden');
                previewBox.replaceChildren(
                  el('div', { className: 'card-header' }, [
                    el('h3', { className: 'card-title', text: b.data.skill.slug + ' · v' + b.data.skill.version }),
                    el('button', {
                      className: 'btn btn-secondary',
                      type: 'button',
                      text: 'Close',
                      onClick: () => previewBox.classList.add('hidden'),
                    }),
                  ]),
                  el('p', { className: 'muted', text: 'Full SHA-256: ' + b.data.skill.sha256 }),
                  el('pre', { className: 'code-box', text: b.data.skill.skillMarkdown })
                );
              } else {
                showToast(b.data.error || 'Could not load bundle');
              }
            },
          }),
        ]),
      ])
    );

    viewRoot.replaceChildren(previewBox, el('div', { className: 'grid' }, cards));
  }

  async function renderSubmit() {
    const feedback = el('div');
    const slugIn = el('input', { type: 'text', required: 'required', placeholder: 'dot-bridge-checklist' });
    const titleIn = el('input', { type: 'text', required: 'required', placeholder: 'Bridge Inspection Summary Checklist' });
    const deptIn = el('input', { type: 'text', required: 'required', placeholder: 'Operations & Engineering' });
    const classSel = el('select', null, [
      el('option', { value: 'zone-1-public', text: 'zone-1-public' }),
      el('option', { value: 'zone-2-internal', text: 'zone-2-internal' }),
    ]);
    const mdIn = el('textarea', {
      required: 'required',
      placeholder: '---\nname: dot-bridge-checklist\ndescription: Summarize field inspection notes into a standard review packet.\n---\n\n# Bridge Inspection Summary Checklist\n',
    });

    const form = el(
      'form',
      {
        className: 'card',
        onSubmit: async (ev) => {
          ev.preventDefault();
          feedback.replaceChildren(el('p', { className: 'muted', text: 'Running deterministic static security pre-screen...' }));
          const res = await apiFetch('/api/skills/submit', {
            method: 'POST',
            body: JSON.stringify({
              slug: slugIn.value.trim(),
              title: titleIn.value.trim(),
              department: deptIn.value.trim(),
              dataClassification: classSel.value,
              skillMarkdown: mdIn.value,
            }),
          });
          if (res.status === 201 && res.data.ok) {
            feedback.replaceChildren(
              el('div', {
                className: 'notice notice-ok',
                text: 'Submitted ' + res.data.submission.slug + ' (' + res.data.submission.id + ') for IT Admin review. SHA-256: ' + res.data.submission.sha256,
              })
            );
            showToast('Skill passed pre-screen and entered queue');
            await refreshMine();
          } else {
            const list = el('ul');
            const findings = (res.data.scan && res.data.scan.blocking) || [];
            for (const f of findings) {
              list.appendChild(el('li', { text: f.id + ': ' + f.label }));
            }
            feedback.replaceChildren(
              el('div', { className: 'notice notice-err' }, [
                el('strong', { text: res.data.error || 'Submission rejected' }),
                findings.length > 0 ? list : null,
              ])
            );
          }
        },
      },
      [
        el('h2', { className: 'card-title', text: 'Submit a SKILL.md for Agency Approval' }),
        el('p', {
          className: 'muted',
          text: 'Submissions run through synchronous static checks (secrets, unsafe DOM sinks, primitive IAM roles, unauthenticated flags, pipe-to-shell, frontmatter integrity) before entering the IT Admin queue.',
        }),
        el('div', { className: 'form-grid' }, [
          el('div', { className: 'field' }, [el('label', { text: 'Slug (lowercase, hyphenated)' }), slugIn]),
          el('div', { className: 'field' }, [el('label', { text: 'Display Title' }), titleIn]),
          el('div', { className: 'field' }, [el('label', { text: 'Department / Unit' }), deptIn]),
          el('div', { className: 'field' }, [el('label', { text: 'Data Classification' }), classSel]),
        ]),
        el('div', { className: 'field' }, [el('label', { text: 'SKILL.md Contents' }), mdIn]),
        el('button', { className: 'btn btn-primary', type: 'submit', text: 'Pre-Screen & Submit' }),
        feedback,
      ]
    );

    const mineCard = el('div', { className: 'card' });
    async function refreshMine() {
      const res = await apiFetch('/api/skills/mine');
      const items = (res.data && res.data.submissions) || [];
      if (items.length === 0) {
        mineCard.replaceChildren(
          el('h3', { className: 'card-title', text: 'My Submissions (0)' }),
          el('p', { className: 'muted', text: 'You have not submitted any skills yet.' })
        );
        return;
      }
      const rows = items.map((s) =>
        el('tr', null, [
          el('td', { text: s.slug }),
          el('td', { text: s.version }),
          el('td', null, [statusBadge(s.status)]),
          el('td', { text: s.reviewNote || 'Awaiting review' }),
        ])
      );
      mineCard.replaceChildren(
        el('h3', { className: 'card-title', text: 'My Submissions (' + items.length + ')' }),
        el('table', null, [
          el('thead', null, [el('tr', null, [el('th', { text: 'Slug' }), el('th', { text: 'Version' }), el('th', { text: 'Status' }), el('th', { text: 'Note' })])]),
          el('tbody', null, rows),
        ])
      );
    }

    viewRoot.replaceChildren(form, mineCard);
    await refreshMine();
  }

  async function renderQueue() {
    if (!currentUser || currentUser.role !== 'admin') {
      viewRoot.replaceChildren(
        el('div', { className: 'card' }, [
          el('h2', { className: 'card-title', text: 'Admin Role Required' }),
          el('p', { className: 'muted', text: 'Only identities listed in ADMIN_EMAILS may inspect and approve pending skill submissions.' }),
        ])
      );
      return;
    }
    const res = await apiFetch('/api/admin/queue');
    if (res.status !== 200 || !res.data.ok) {
      viewRoot.replaceChildren(el('div', { className: 'card muted', text: res.data.error || 'Could not load approval queue.' }));
      return;
    }
    const items = res.data.submissions || [];
    if (items.length === 0) {
      viewRoot.replaceChildren(
        el('div', { className: 'card' }, [
          el('h2', { className: 'card-title', text: 'Admin Approval Queue (0)' }),
          el('p', { className: 'muted', text: 'No skill submissions pending or finalized.' }),
        ])
      );
      return;
    }
    const nodes = items.map((s) => {
      const noteIn = el('input', { className: 'review-note-input', type: 'text', placeholder: 'Optional review note for audit log' });
      const actRow =
        s.status === 'PENDING_REVIEW'
          ? el('div', { className: 'row-actions' }, [
              noteIn,
              el('button', {
                className: 'btn btn-primary',
                type: 'button',
                text: 'Approve',
                onClick: async () => {
                  const r = await apiFetch('/api/admin/skills/' + encodeURIComponent(s.id) + '/approve', {
                    method: 'POST',
                    body: JSON.stringify({ note: noteIn.value }),
                  });
                  showToast(r.data.ok ? 'Approved ' + s.slug : r.data.error || 'Approval failed');
                  await renderQueue();
                },
              }),
              el('button', {
                className: 'btn btn-danger',
                type: 'button',
                text: 'Reject',
                onClick: async () => {
                  const r = await apiFetch('/api/admin/skills/' + encodeURIComponent(s.id) + '/reject', {
                    method: 'POST',
                    body: JSON.stringify({ note: noteIn.value }),
                  });
                  showToast(r.data.ok ? 'Rejected ' + s.slug : r.data.error || 'Rejection failed');
                  await renderQueue();
                },
              }),
            ])
          : el('p', { className: 'muted', text: 'Reviewed by ' + (s.reviewedBy || 'n/a') + ' · ' + (s.reviewNote || '') });

      return el('div', { className: 'card' }, [
        el('div', { className: 'card-header' }, [
          el('h3', { className: 'card-title', text: s.title + ' (/' + s.slug + ')' }),
          statusBadge(s.status),
        ]),
        el('p', { className: 'muted', text: 'By ' + s.submittedBy + ' · ' + s.department + ' · ' + s.dataClassification + ' · SHA-256 ' + String(s.sha256 || '').slice(0, 16) + '...' }),
        el('pre', { className: 'code-box', text: s.skillMarkdown || '' }),
        actRow,
      ]);
    });
    viewRoot.replaceChildren(...nodes);
  }

  async function renderBulletins() {
    const res = await apiFetch('/api/bulletins');
    if (res.status !== 200 || !res.data.ok) {
      viewRoot.replaceChildren(el('div', { className: 'card muted', text: res.data.error || 'Could not load bulletins.' }));
      return;
    }
    const feed = res.data.bulletins;
    const cards = (feed.items || []).map((item) =>
      el('div', { className: 'card' }, [
        el('div', { className: 'card-header' }, [
          el('span', { className: 'pill pill-info', text: item.daySlot + ' · ' + item.publishDate }),
          el('span', { className: 'pill pill-warn', text: item.badge }),
        ]),
        el('h3', { className: 'card-title', text: item.title }),
        el('p', { text: item.summary }),
        el('p', {
          className: 'muted',
          text:
            'CTA: ' +
            item.ctaLabel +
            (item.localSkillId ? ' · localSkillId=' + item.localSkillId : '') +
            (item.slashCommand ? ' · slashCommand=' + item.slashCommand : ''),
        }),
      ])
    );
    const out = [
      el('div', { className: 'card' }, [
        el('h2', { className: 'card-title', text: 'Display-Only M-W-F Enablement Schedule' }),
        el('p', {
          className: 'muted',
          text: 'Server strictly rejects executable remote prompt fields (actionPrompt, ctaPrompt, prompt, command) and untrusted doc hosts.',
        }),
      ]),
      el('div', { className: 'grid' }, cards),
    ];

    if (currentUser && currentUser.role === 'admin') {
      const editor = el('textarea', null);
      editor.value = JSON.stringify(feed, null, 2);
      const statusMsg = el('div');
      out.push(
        el('div', { className: 'card' }, [
          el('h3', { className: 'card-title', text: 'Publish Updated Bulletin JSON (Admin)' }),
          el('div', { className: 'field' }, [editor]),
          el('button', {
            className: 'btn btn-primary',
            type: 'button',
            text: 'Validate & Publish',
            onClick: async () => {
              let parsed;
              try {
                parsed = JSON.parse(editor.value);
              } catch {
                statusMsg.replaceChildren(el('div', { className: 'notice notice-err', text: 'Malformed JSON.' }));
                return;
              }
              const r = await apiFetch('/api/admin/bulletins', { method: 'POST', body: JSON.stringify(parsed) });
              if (r.status === 200 && r.data.ok) {
                showToast('Published display-only bulletin schedule');
                await renderBulletins();
              } else {
                statusMsg.replaceChildren(el('div', { className: 'notice notice-err', text: r.data.error || 'Rejected.' }));
              }
            },
          }),
          statusMsg,
        ])
      );
    }
    viewRoot.replaceChildren(...out);
  }

  function buildDailyTrendSvg(dailyTrend) {
    const W = 520;
    const H = 190;
    const padL = 42;
    const padR = 14;
    const padT = 18;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const items = Array.isArray(dailyTrend) ? dailyTrend.slice(-30) : [];
    const maxSpans = Math.max(1, ...items.map((d) => Number(d.spans) || 0));

    const svgNodes = [
      svgEl('rect', { x: 0, y: 0, width: W, height: H, rx: 6, fill: '#f9fbfd' }),
    ];

    for (let i = 0; i <= 3; i++) {
      const y = padT + (plotH * i) / 3;
      const labelVal = Math.round(maxSpans * (1 - i / 3));
      svgNodes.push(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: '#d8e0e8', 'stroke-width': 1 }));
      svgNodes.push(
        svgEl('text', { x: padL - 6, y: y + 3, 'text-anchor': 'end', fill: '#526273', 'font-size': 10, text: fmtCompact(labelVal) })
      );
    }

    if (items.length === 0) {
      svgNodes.push(
        svgEl('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: '#526273', 'font-size': 12, text: 'No spans in selected window' })
      );
      return svgEl('svg', { class: 'chart-svg', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Daily LLM span activity' }, svgNodes);
    }

    const slotW = plotW / items.length;
    const barW = Math.max(6, Math.min(34, slotW * 0.66));
    const labelEvery = items.length <= 7 ? 1 : Math.ceil(items.length / 6);

    items.forEach((d, idx) => {
      const spans = Number(d.spans) || 0;
      const barH = Math.max(2, (spans / maxSpans) * plotH);
      const x = padL + idx * slotW + (slotW - barW) / 2;
      const y = padT + plotH - barH;
      const tip = d.date + ': ' + fmtExact(spans) + ' spans (' + fmtCompact(d.inputTokens) + ' in / ' + fmtCompact(d.outputTokens) + ' out)';
      svgNodes.push(
        svgEl('rect', { x: x.toFixed(1), y: y.toFixed(1), width: barW.toFixed(1), height: barH.toFixed(1), rx: 3, fill: '#053254' }, [
          svgEl('title', { text: tip }),
        ])
      );
      if (items.length <= 10) {
        svgNodes.push(
          svgEl('text', {
            x: (x + barW / 2).toFixed(1),
            y: Math.max(12, y - 4).toFixed(1),
            'text-anchor': 'middle',
            fill: '#112030',
            'font-size': 10,
            'font-weight': 700,
            text: fmtCompact(spans),
          })
        );
      }
      if (idx % labelEvery === 0 || idx === items.length - 1) {
        const shortDate = String(d.date || '').slice(5);
        svgNodes.push(
          svgEl('text', {
            x: (x + barW / 2).toFixed(1),
            y: H - 12,
            'text-anchor': 'middle',
            fill: '#526273',
            'font-size': 10,
            text: shortDate,
          })
        );
      }
    });

    return svgEl('svg', { class: 'chart-svg', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Daily LLM span activity' }, svgNodes);
  }

  function buildModelShareSvg(modelBreakdown, totalSpans) {
    const items = Array.isArray(modelBreakdown) ? modelBreakdown.slice(0, 8) : [];
    const W = 520;
    const rowH = 34;
    const H = Math.max(120, items.length * rowH + 24);
    const svgNodes = [svgEl('rect', { x: 0, y: 0, width: W, height: H, rx: 6, fill: '#f9fbfd' })];

    if (items.length === 0 || !totalSpans) {
      svgNodes.push(
        svgEl('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: '#526273', 'font-size': 12, text: 'No model usage data in selected window' })
      );
      return svgEl('svg', { class: 'chart-svg', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Model share breakdown' }, svgNodes);
    }

    const barX = 166;
    const barMaxW = 248;
    items.forEach((m, idx) => {
      const y = 14 + idx * rowH;
      const pct = totalSpans > 0 ? (m.spans / totalSpans) * 100 : 0;
      const fillW = Math.max(4, (pct / 100) * barMaxW);
      const color = MODEL_COLORS[idx % MODEL_COLORS.length];
      const name = String(m.model || 'unknown');
      const shortName = name.length > 24 ? name.slice(0, 22) + '..' : name;

      svgNodes.push(
        svgEl('text', { x: 12, y: y + 15, fill: '#112030', 'font-size': 11, 'font-weight': 600, text: shortName }, [
          svgEl('title', { text: name }),
        ])
      );
      svgNodes.push(svgEl('rect', { x: barX, y: y + 4, width: barMaxW, height: 14, rx: 4, fill: '#e5ecf2' }));
      svgNodes.push(
        svgEl('rect', { x: barX, y: y + 4, width: fillW.toFixed(1), height: 14, rx: 4, fill: color }, [
          svgEl('title', { text: name + ': ' + fmtExact(m.spans) + ' spans (' + pct.toFixed(1) + '%)' }),
        ])
      );
      svgNodes.push(
        svgEl('text', {
          x: barX + barMaxW + 8,
          y: y + 15,
          fill: '#526273',
          'font-size': 11,
          'font-weight': 600,
          text: fmtCompact(m.spans) + ' (' + pct.toFixed(1) + '%)',
        })
      );
    });

    return svgEl('svg', { class: 'chart-svg', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Model share breakdown' }, svgNodes);
  }

  function buildOrbitAdminSnapshot(t) {
    const m = t.metrics || {};
    return {
      projectId: t.projectId,
      exportedAt: new Date().toISOString(),
      source: 'orbit-tier-b-agency-hub',
      windowDays: t.windowDays,
      postureStatus: t.source === 'bigquery-live' ? 'Live BigQuery Verified' : 'Unconfigured',
      sections: {
        devtools: {
          source: t.source,
          windowDays: t.windowDays,
          totalSpans: m.totalSpans,
          totalInputTokens: m.totalInputTokens,
          totalCachedTokens: m.totalCachedTokens,
          totalOutputTokens: m.totalOutputTokens,
          totalTokens: m.totalTokens,
          activeModels: m.activeModels,
          cacheHitPct: m.cacheHitPct,
          modelBreakdown: m.modelBreakdown || [],
          dailyTrend: m.dailyTrend || [],
          checkedAt: t.checkedAt,
        },
        adoption: {
          note: 'Run /ob-admin-adoption-dashboard to populate seat activation funnel alongside BigQuery trace spans.',
          traceSpansInWindow: m.totalSpans,
          activeModels: m.activeModels,
        },
        spend: {
          maximumBytesBilledCapBytes: t.maximumBytesBilled || 1073741824,
          totalInputTokens: m.totalInputTokens,
          totalOutputTokens: m.totalOutputTokens,
          cacheHitPct: m.cacheHitPct,
        },
      },
    };
  }

  function downloadJsonFile(filename, obj) {
    const blob = new Blob([JSON.stringify(obj, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function renderTelemetry() {
    if (!currentUser || currentUser.role !== 'admin') {
      viewRoot.replaceChildren(
        el('div', { className: 'card' }, [
          el('h2', { className: 'card-title', text: 'Admin Role Required' }),
          el('p', { className: 'muted', text: 'Project-scoped read-only telemetry is restricted to IT Admin identities.' }),
        ])
      );
      return;
    }

    const defaultProj = allowedProjects[0] || '';
    const projListId = 'allowed-projects-list';
    const projIn = el('input', {
      type: 'text',
      value: defaultProj,
      placeholder: 'your-gcp-project-id',
      list: allowedProjects.length > 0 ? projListId : undefined,
    });
    const projList =
      allowedProjects.length > 0
        ? el(
            'datalist',
            { id: projListId },
            allowedProjects.map((p) => el('option', { value: p }))
          )
        : null;

    const daysSel = el('select', null, [
      el('option', { value: '7', text: 'Last 7 days' }),
      el('option', { value: '30', text: 'Last 30 days', selected: 'selected' }),
      el('option', { value: '90', text: 'Last 90 days' }),
    ]);
    const resultBox = el('div');

    async function runQuery() {
      const pid = projIn.value.trim();
      if (!pid) {
        resultBox.replaceChildren(el('div', { className: 'notice notice-err', text: 'Enter an allowed GCP Project ID to query telemetry.' }));
        return;
      }
      resultBox.replaceChildren(el('p', { className: 'muted', text: 'Querying read-only BigQuery views...' }));
      const q = '/api/admin/telemetry?projectId=' + encodeURIComponent(pid) + '&days=' + encodeURIComponent(daysSel.value);
      const r = await apiFetch(q);
      if (r.status !== 200 || !r.data.ok) {
        resultBox.replaceChildren(el('div', { className: 'notice notice-err', text: r.data.error || 'Telemetry query failed' }));
        return;
      }
      const t = r.data.telemetry;
      const m = t.metrics || {};
      const models = Array.isArray(m.modelBreakdown) ? m.modelBreakdown : [];
      const daily = Array.isArray(m.dailyTrend) ? m.dailyTrend : [];
      const isLive = t.source === 'bigquery-live';
      const totalSpans = Number(m.totalSpans) || 0;
      const totalIn = m.totalInputTokens ?? models.reduce((s, x) => s + (Number(x.inputTokens) || 0), 0);
      const totalCached = m.totalCachedTokens ?? models.reduce((s, x) => s + (Number(x.cachedTokens) || 0), 0);
      const totalOut = m.totalOutputTokens ?? models.reduce((s, x) => s + (Number(x.outputTokens) || 0), 0);
      const totalAll = m.totalTokens ?? totalIn + totalOut;
      const snapshotObj = buildOrbitAdminSnapshot(t);

      const statusBanner = el('div', { className: 'toolbar-row' }, [
        el('div', { className: 'btn-group' }, [
          el('span', { className: isLive ? 'pill pill-ok' : 'pill pill-warn', text: isLive ? 'BIGQUERY LIVE' : 'UNCONFIGURED' }),
          el('span', {
            className: 'muted',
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
        el('div', { className: 'btn-group' }, [
          el('button', {
            className: 'btn btn-secondary',
            type: 'button',
            text: 'Copy Snapshot for Orbit Admin',
            onClick: async () => {
              try {
                await navigator.clipboard.writeText(JSON.stringify(snapshotObj, null, 2));
                showToast('Copied Orbit Admin snapshot JSON to clipboard');
              } catch {
                showToast('Clipboard blocked - use Download Snapshot JSON instead');
              }
            },
          }),
          el('button', {
            className: 'btn btn-secondary',
            type: 'button',
            text: 'Download Snapshot JSON',
            onClick: () => {
              downloadJsonFile('orbit-telemetry-' + t.projectId + '-' + t.windowDays + 'd.json', snapshotObj);
              showToast('Downloaded Orbit Admin snapshot JSON');
            },
          }),
        ]),
      ]);

      const outNodes = [statusBanner];
      if (t.note) {
        outNodes.push(el('div', { className: 'notice notice-ok', text: t.note }));
      }

      if (isLive) {
        outNodes.push(
          el('div', { className: 'kpi-grid' }, [
            el('div', { className: 'kpi-card' }, [
              el('div', { className: 'kpi-label', text: 'Total LLM Spans' }),
              el('div', { className: 'kpi-value', title: fmtExact(totalSpans), text: fmtCompact(totalSpans) }),
              el('div', { className: 'kpi-sub', text: (m.activeModels || models.length) + ' active model(s) · ' + daily.length + ' active day(s)' }),
            ]),
            el('div', { className: 'kpi-card kpi-card-gold' }, [
              el('div', { className: 'kpi-label', text: 'Input Tokens' }),
              el('div', { className: 'kpi-value', title: fmtExact(totalIn), text: fmtCompact(totalIn) }),
              el('div', { className: 'kpi-sub', text: fmtCompact(totalAll) + ' combined tokens' }),
            ]),
            el('div', { className: 'kpi-card kpi-card-rust' }, [
              el('div', { className: 'kpi-label', text: 'Output Tokens' }),
              el('div', { className: 'kpi-value', title: fmtExact(totalOut), text: fmtCompact(totalOut) }),
              el('div', {
                className: 'kpi-sub',
                text: totalSpans > 0 ? fmtCompact(Math.round(totalOut / totalSpans)) + ' avg output / span' : 'No spans in window',
              }),
            ]),
            el('div', { className: 'kpi-card kpi-card-green' }, [
              el('div', { className: 'kpi-label', text: 'Prompt Cache Hit' }),
              el('div', { className: 'kpi-value', text: (m.cacheHitPct ?? 0) + '%' }),
              el('div', { className: 'kpi-sub', title: fmtExact(totalCached), text: fmtCompact(totalCached) + ' cached input tokens' }),
            ]),
          ])
        );

        outNodes.push(
          el('div', { className: 'chart-grid' }, [
            el('div', { className: 'chart-panel' }, [
              el('h3', { className: 'chart-title', text: 'Daily LLM Span Activity (Last ' + t.windowDays + ' Days)' }),
              buildDailyTrendSvg(daily),
            ]),
            el('div', { className: 'chart-panel' }, [
              el('h3', { className: 'chart-title', text: 'Model Share by Span Volume' }),
              buildModelShareSvg(models, totalSpans),
            ]),
          ])
        );

        if (models.length > 0) {
          const tableRows = models.map((item) => {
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
          outNodes.push(
            el('div', { className: 'table-card' }, [
              el('h3', { className: 'chart-title', text: 'Model Usage & Token Breakdown' }),
              el('table', null, [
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
                el('tbody', null, tableRows),
              ]),
            ])
          );
        }
      }

      outNodes.push(
        el('details', { className: 'json-drawer' }, [
          el('summary', { className: 'json-summary', text: 'Inspect Raw Telemetry JSON' }),
          el('pre', { className: 'code-box', text: JSON.stringify(t, null, 2) }),
        ])
      );

      resultBox.replaceChildren(...outNodes);
    }

    daysSel.addEventListener('change', () => {
      if (projIn.value.trim()) runQuery();
    });

    viewRoot.replaceChildren(
      el('div', { className: 'card' }, [
        el('h2', { className: 'card-title', text: 'Project-Scoped Read-Only Telemetry (BigQuery)' }),
        el('p', {
          className: 'muted',
          text: 'Parameterized SELECT against antigravity_telemetry.v_model_usage_daily with a 1 GB maximumBytesBilled cost guardrail. Export a snapshot below to import into Orbit Admin Dashboards.',
        }),
        el('div', { className: 'form-grid' }, [
          el('div', { className: 'field' }, [el('label', { text: 'GCP Project ID' }), projIn, projList]),
          el('div', { className: 'field' }, [el('label', { text: 'Window' }), daysSel]),
        ]),
        el('button', {
          className: 'btn btn-primary',
          type: 'button',
          text: 'Query Read-Only Views',
          onClick: runQuery,
        }),
        resultBox,
      ])
    );

    if (defaultProj) {
      await runQuery();
    }
  }

  async function renderAudit() {
    if (!currentUser || currentUser.role !== 'admin') {
      viewRoot.replaceChildren(
        el('div', { className: 'card' }, [
          el('h2', { className: 'card-title', text: 'Admin Role Required' }),
          el('p', { className: 'muted', text: 'The append-only approval and bulletin audit log is restricted to IT Admin identities.' }),
        ])
      );
      return;
    }
    const res = await apiFetch('/api/admin/audit?limit=100');
    const entries = (res.data && res.data.entries) || [];
    if (entries.length === 0) {
      viewRoot.replaceChildren(
        el('div', { className: 'card' }, [
          el('h2', { className: 'card-title', text: 'Audit Log (0)' }),
          el('p', { className: 'muted', text: 'No governance events recorded yet.' }),
        ])
      );
      return;
    }
    const rows = entries.map((e) =>
      el('tr', null, [
        el('td', { text: e.timestamp }),
        el('td', { text: e.action }),
        el('td', { text: e.actorEmail }),
        el('td', { text: e.slug }),
        el('td', { text: e.reason }),
      ])
    );
    viewRoot.replaceChildren(
      el('div', { className: 'card' }, [
        el('h2', { className: 'card-title', text: 'Governance Audit Log (' + entries.length + ')' }),
        el('table', null, [
          el('thead', null, [el('tr', null, [el('th', { text: 'Timestamp (UTC)' }), el('th', { text: 'Action' }), el('th', { text: 'Actor' }), el('th', { text: 'Target' }), el('th', { text: 'Detail' })])]),
          el('tbody', null, rows),
        ]),
      ])
    );
  }

  async function render() {
    document.querySelectorAll('.tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === activeTab);
    });
    if (!currentUser) {
      renderUnauthed();
      return;
    }
    if (activeTab === 'catalog') return renderCatalog();
    if (activeTab === 'submit') return renderSubmit();
    if (activeTab === 'queue') return renderQueue();
    if (activeTab === 'bulletins') return renderBulletins();
    if (activeTab === 'telemetry') return renderTelemetry();
    if (activeTab === 'audit') return renderAudit();
  }

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (VALID_TABS.has(btn.dataset.tab)) {
        activeTab = btn.dataset.tab;
        render();
      }
    });
  });

  document.getElementById('btn-refresh').addEventListener('click', async () => {
    await loadSession();
    await render();
    showToast('Refreshed');
  });

  document.getElementById('btn-dev-auth').addEventListener('click', async () => {
    memoryDevEmail = devEmailInput.value.trim();
    const ok = await loadSession();
    await render();
    if (ok) showToast('Local loopback identity applied (in-memory only)');
  });

  (async () => {
    await loadSession();
    await render();
  })();
})();
