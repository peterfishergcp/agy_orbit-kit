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

/* Shared Pure-DOM Client Helpers for Orbit Kit for Antigravity Sidecars */
(function () {
  'use strict';

  const HEX_RE = /^#[0-9a-fA-F]{6}$/;
  const ALLOWED_DOC_HOSTS = new Set([
    'antigravity.google',
    'cloud.google.com',
    'docs.cloud.google.com',
    'ai.google.dev',
  ]);
  const ALLOWED_SLASH = new Set([
    '/grill-me',
    '/plan',
    '/learn',
    '/btw',
    '/compact',
    '/automation',
    '/generative_ui',
    '/review-agent',
  ]);

  // Remote M-W-F bulletins can NEVER inject prompt text. Local starter prompts live strictly here.
  const SLASH_COMMAND_PROMPTS = Object.freeze({
    '/grill-me': '/grill-me Help me plan my next task one focused question at a time.',
    '/plan': '/plan Break down my next task into clear, reviewable steps before making changes.',
    '/learn': '/learn Review our recent session corrections and propose a reusable rule or skill update.',
    '/btw': '/btw ',
    '/compact': '/compact',
    '/automation': '/automation Help me design or review a scheduled background automation.',
    '/generative_ui': '/generative_ui Build an interactive visual explanation or comparison for my current topic.',
    '/review-agent': '/review-agent Review my recent local changes for bugs, security gaps, and regressions.',
  });

  const LOCAL_STARTER_PROMPTS = Object.freeze({
    'ob-sheets-pro': '/ob-sheets-pro Audit my spreadsheet for broken formulas, hardcoded overrides, and double-counting, or help me build a 4-tab agency budget model.',
    'ob-port-prototype': '/ob-port-prototype Inspect my exported prototype folder, extract its PRD and data schema, and generate a secure Stage 1 preview.',
    'ob-connect-cloud': '/ob-connect-cloud Walk me step-by-step through installing and verifying the Google Cloud CLI (gcloud) for my agency sandbox project.',
    'ob-dashboard': '/ob-dashboard Help me design an interactive serverless HTML KPI dashboard preview.',
    'ob-slides': '/ob-slides Create a responsive 16:9 HTML presentation deck preview.',
    'ob-doc-design': '/ob-doc-design Create a print-ready 1-page stakeholder flyer or executive memo preview.',
    'ob-daily-brief': '/ob-daily-brief Build my concise morning kickoff brief from ~/.gemini/antigravity/plugin_data/orbit-kit/memory/.',
    'ob-weekly-impact': '/ob-weekly-impact Roll up my completed action items and initiative milestones into a 3-altitude impact summary.',
    'ob-orchestrator-guide': '/ob-orchestrator-guide Show me how to pair a frontier Planner with Gemini Helium (default Orchestrator Executor) or parallel Helium /swarm workers for faster turns and lower quota burn.',
    'ob-avatar': '/ob-avatar Open the interactive Avatar Studio or generate a transparent-background Nano Banana 3 avatar for my profile or custom agent.',
    'ob-theme': '/ob-theme Install the animated Matrix Digital Rain theme or build a custom agency-branded Antigravity UI theme.',
    'ob-nano-banana-3': '/ob-nano-banana-3 Generate a brand-locked transparent PNG icon, hero banner, or illustration with exact hex codes and named typography.',
    'ob-onboard': '/ob-onboard Run the 60-second setup for my Public Sector workspace memory and role profile.',
    'ob-break-down-meeting': '/ob-break-down-meeting Break down my latest meeting notes or recording into a plain-English TL;DR, key themes, and an owner action table.',
    'ob-foia-expert': '/ob-foia-expert Help me structure compliant FOIA / public records search queries and a segregability Vaughn Index checklist.',
    'ob-token-usage': '/ob-token-usage Analyze my recent Antigravity token consumption and show me the top ways to optimize weekly quota.',
    'ob-legal-procurement': '/ob-legal-procurement Review this vendor contract or SOW against public-sector guardrails with a 1:3:9 risk scorecard.',
    'ob-deep-research': '/ob-deep-research Conduct a parallel multi-angle cited research brief comparing options, risks, and implementation trade-offs.',
    'ob-admin-adoption-dashboard': '/ob-admin-adoption-dashboard Collect read-only project adoption metrics for my selected GCP project.',
    'ob-admin-deploy-dashboards': '/ob-admin-deploy-dashboards Run read-only discovery and print the dry-run Cloud Run + IAP deployment plan and rollback commands from assets/admin-dashboards/README.md.',
    'ob-admin-iam-drift-audit': '/ob-admin-iam-drift-audit Run a read-only IAM, service account, Secret Manager, and Cloud Run security posture audit.',
    'ob-admin-project-bootstrap': '/ob-admin-project-bootstrap Prepare a dry-run least-privilege Zone 2 GCP project bootstrap plan with rollback commands.',
    'ob-admin-deploy-skill-hub': '/ob-admin-deploy-skill-hub Walk through the dry-run Zone 2 Cloud Run + IAP deployment checklist for the Tier B Agency Skill Hub.',
    'ob-admin-user-spend-caps': '/ob-admin-user-spend-caps Run read-only discovery first and prepare a dry-run server-side per-user Antigravity spend cap plan starting in monitor mode.',
    'ob-admin-mdm-policy': '/ob-admin-mdm-policy Check read-only whether an OS admin_settings.json exists, then prepare a validated Antigravity GA MDM pre-login policy and rollback plan.',
    'ob-literature-search-arxiv': '/ob-literature-search-arxiv Search arXiv for recent AI, engineering, or physics papers and summarize top findings with links.',
    'ob-literature-search-openalex': '/ob-literature-search-openalex Search OpenAlex across scholarly disciplines for papers, citations, and open-access PDFs.',
    'ob-pubmed-database': '/ob-pubmed-database Search recent peer-reviewed biomedical literature on PubMed and summarize key citations.',
    'ob-clinical-trials-database': '/ob-clinical-trials-database Query ClinicalTrials.gov for active clinical trials by condition, intervention, or sponsor.',
    'ob-openfda-database': '/ob-openfda-database Look up FDA drug, device, or food recalls, labels, or adverse event reports from openFDA.',
  });

  const DISMISS_KEY = 'orbit-dismissed-bulletins';
  let toastTimer = null;

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        if (k === 'text') node.textContent = String(v);
        else if (k === 'className') node.className = String(v);
        else if (k === 'style' && typeof v === 'object') {
          for (const [sk, sv] of Object.entries(v)) {
            node.style[sk] = String(sv);
          }
        } else if (k.startsWith('on') && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (k === 'value') {
          node.value = String(v);
        } else if (k === 'checked') {
          node.checked = Boolean(v);
        } else if (k === 'disabled' || k === 'readOnly' || k === 'required' || k === 'hidden' || k === 'selected') {
          node[k] = Boolean(v);
          if (v) node.setAttribute(k.toLowerCase(), '');
        } else if (v === false) {
          continue;
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    if (Array.isArray(children)) {
      for (const ch of children) {
        if (ch === null || ch === undefined || ch === false) continue;
        node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
      }
    }
    return node;
  }

  function showToast(msg) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = String(msg || '');
    t.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3200);
  }

  function isSidebarMode() {
    try {
      return new URLSearchParams(window.location.search || '').get('entrypoint') === 'sidebar';
    } catch {
      return false;
    }
  }

  function applyAgencyBrand(agencyMeta) {
    const cfg = (agencyMeta && agencyMeta.config) || {};
    const brand = cfg.brand || {};
    const org = cfg.org || {};
    const root = document.documentElement;
    if (HEX_RE.test(brand.primaryHex || '')) root.style.setProperty('--brand-primary', brand.primaryHex);
    if (HEX_RE.test(brand.goldHex || '')) root.style.setProperty('--brand-gold', brand.goldHex);
    if (HEX_RE.test(brand.rustHex || '')) root.style.setProperty('--brand-rust', brand.rustHex);
    if (HEX_RE.test(brand.surfaceHex || '')) root.style.setProperty('--brand-surface', brand.surfaceHex);
    return {
      shortPrefix: org.shortPrefix || 'Orbit',
      displayName: org.displayName || 'Public Sector Agency',
      sourceLabel:
        agencyMeta && (agencyMeta.source === 'mdm-system' || agencyMeta.source === 'env')
          ? 'MDM Managed'
          : agencyMeta && agencyMeta.source === 'user-config'
            ? 'User Config'
            : 'Local Default',
    };
  }

  function applyAgencyPill(badgeEl, state, sourceLabel) {
    if (!badgeEl) return;
    const org = (state && state.agency && state.agency.config && state.agency.config.org) || {};
    const name = org.displayName || 'Public Sector Agency';
    badgeEl.textContent = name;
    badgeEl.title = (org.domain ? name + ' (' + org.domain + ')' : name) + ' · ' + (sourceLabel || 'Local Default');
  }

  function applyProjectPill(badgeEl, state) {
    if (!badgeEl) return;
    const proj =
      (state && state.activeProjectId) ||
      (state && state.agency && state.agency.config && state.agency.config.gcp && state.agency.config.gcp.defaultProjectId) ||
      (state && state.liveStatus && state.liveStatus.projectId) ||
      '';
    badgeEl.textContent = proj ? 'Project: ' + proj : 'Project ID: Not set';
    badgeEl.title = proj
      ? 'Active GCP project (' + proj + ') - click to verify with /ob-connect-cloud'
      : 'No default GCP project configured - click to connect via /ob-connect-cloud';
    badgeEl.style.cursor = 'pointer';
    if (!badgeEl.__projBound) {
      badgeEl.__projBound = true;
      badgeEl.addEventListener('click', () => {
        dispatchPrompt(LOCAL_STARTER_PROMPTS['ob-connect-cloud'] || '/ob-connect-cloud', 'Connect GCP Project');
      });
    }
  }

  function resolveSidecarFetch() {
    if (typeof window !== 'undefined' && window.sidecar && typeof window.sidecar.fetch === 'function') {
      return window.sidecar.fetch.bind(window.sidecar);
    }
    if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
      return window.fetch.bind(window);
    }
    return fetch;
  }

  async function parseApiResponse(r) {
    if (!r || typeof r !== 'object') {
      return { ok: false, status: 0, error: 'HTTP 0: Empty response from local sidecar.' };
    }
    let text = '';
    let parsed = null;
    if (typeof r.text === 'function') {
      text = String((await r.text()) || '');
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {}
      }
    } else if (typeof r.json === 'function') {
      try {
        parsed = await r.json();
      } catch {}
    }
    const status = typeof r.status === 'number' ? r.status : 0;
    const isOk = typeof r.ok === 'boolean' ? r.ok : status >= 200 && status < 300;
    if (!isOk || !parsed || typeof parsed !== 'object') {
      const fallbackError =
        'HTTP ' + status + ': ' + (text.trim().slice(0, 160) || r.statusText || 'Request failed');
      const error =
        (parsed && typeof parsed === 'object' && typeof parsed.error === 'string' && parsed.error) ||
        fallbackError;
      return parsed && typeof parsed === 'object'
        ? Object.assign({}, parsed, { ok: false, status, error })
        : { ok: false, status, error };
    }
    return parsed;
  }

  async function apiGet(url) {
    const doFetch = resolveSidecarFetch();
    const r = await doFetch(url, { method: 'GET', headers: { Accept: 'application/json' } });
    return parseApiResponse(r);
  }

  async function apiPost(url, payload) {
    const doFetch = resolveSidecarFetch();
    const r = await doFetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    return parseApiResponse(r);
  }

  function sanitizeDocsUrl(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    try {
      const u = new URL(raw.trim());
      const h = u.hostname.toLowerCase();
      const ok =
        ALLOWED_DOC_HOSTS.has(h) ||
        (h === 'github.com' && (u.pathname.startsWith('/google/') || u.pathname.startsWith('/google-gemini/') || u.pathname.startsWith('/google-deepmind/')));
      return u.protocol === 'https:' && !u.username && !u.password && ok ? u.toString() : '';
    } catch {
      return '';
    }
  }

  function openExternalUrl(rawUrl) {
    const safe = sanitizeDocsUrl(rawUrl);
    if (!safe) {
      showToast('Blocked link outside approved official documentation hosts.');
      return false;
    }
    if (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.openExternal === 'function') {
      window.sidecar.ui.openExternal(safe);
      showToast('Opened official guide: ' + safe);
      return true;
    }
    if (typeof window.open === 'function') {
      window.open(safe, '_blank', 'noopener,noreferrer');
      showToast('Opened official guide in browser.');
      return true;
    }
    showToast('Official guide: ' + safe);
    return true;
  }

  async function dispatchPrompt(promptText, title) {
    const text = String(promptText || '').trim();
    if (!text) {
      showToast('Enter a prompt or pick a workflow first.');
      return false;
    }
    try {
      if (window.sidecar && window.sidecar.agent) {
        if (window.sidecar.conversationId && typeof window.sidecar.agent.sendMessage === 'function') {
          await window.sidecar.agent.sendMessage(text);
          showToast('Sent to active conversation.');
          return true;
        }
        if (typeof window.sidecar.agent.startConversation === 'function') {
          const created = await window.sidecar.agent.startConversation(text, title || 'Orbit Kit');
          if (created && created.conversationId && window.sidecar.ui && typeof window.sidecar.ui.toggleConversation === 'function') {
            window.sidecar.ui.toggleConversation(created.conversationId);
          }
          showToast('Started new conversation.');
          return true;
        }
      }
      if (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.toggleConversation === 'function') {
        window.sidecar.ui.toggleConversation('new', { initialPrompt: text, title: title || 'Orbit Kit' });
        showToast('Opened conversation with prompt.');
        return true;
      }
    } catch {}
    showToast('Ready in chat: ' + text.slice(0, 90));
    return false;
  }

  function openSiblingPanelHint(panelLabel, auxRequest) {
    try {
      if (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.toggleAuxPane === 'function' && auxRequest) {
        window.sidecar.ui.toggleAuxPane(auxRequest);
      }
    } catch {}
    if (isSidebarMode()) {
      showToast('Opening ' + panelLabel + ' - if full-page mode hides the side panel, click "' + panelLabel + '" in the left sidebar.');
      return;
    }
    showToast('Select "' + panelLabel + '" from the Antigravity left sidebar.');
  }

  function checkVersionReload(serverVersion) {
    const loaded = document.documentElement.getAttribute('data-version') || '';
    if (loaded && serverVersion && String(serverVersion) !== String(loaded)) {
      window.location.reload();
      return true;
    }
    return false;
  }

  function getDismissedSet() {
    try {
      const raw = window.localStorage.getItem(DISMISS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  }

  function dismissBulletin(id) {
    const set = getDismissedSet();
    set.add(String(id));
    try {
      window.localStorage.setItem(DISMISS_KEY, JSON.stringify(Array.from(set).slice(-30)));
    } catch {}
  }

  function clearDismissedBulletins() {
    try {
      window.localStorage.removeItem(DISMISS_KEY);
    } catch {}
  }

  function toLocalIsoDate(d) {
    const isDateLike =
      d &&
      typeof d === 'object' &&
      typeof d.getTime === 'function' &&
      typeof d.getFullYear === 'function' &&
      typeof d.getMonth === 'function' &&
      typeof d.getDate === 'function' &&
      !Number.isNaN(d.getTime());
    const dt = isDateLike ? d : new Date();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function mondayWeekKey(isoDate) {
    const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return '';
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
    const dow = (dt.getDay() + 6) % 7; // Monday = 0 .. Sunday = 6
    dt.setDate(dt.getDate() - dow);
    return toLocalIsoDate(dt);
  }

  function resolveAutoActiveBulletin(feed, nowDate = new Date()) {
    const todayLocalIso = toLocalIsoDate(nowDate);
    if (!feed || !Array.isArray(feed.items) || feed.items.length === 0) {
      return { active: null, weekItems: [], weekKey: '', todayLocalIso };
    }
    const dated = feed.items
      .filter((i) => i && typeof i.publishDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(i.publishDate))
      .slice()
      .sort((a, b) => a.publishDate.localeCompare(b.publishDate));

    let active = null;
    if (dated.length > 0) {
      const eligible = dated.filter((i) => i.publishDate <= todayLocalIso);
      active = eligible.length > 0 ? eligible[eligible.length - 1] : dated[0];
    } else {
      active = feed.items.find((i) => i.id === feed.activeId) || feed.items[0];
    }

    const weekKey = active && active.publishDate ? mondayWeekKey(active.publishDate) : '';
    const weekItems = weekKey
      ? dated.filter((i) => mondayWeekKey(i.publishDate) === weekKey)
      : feed.items.slice();

    return { active, weekItems, weekKey, todayLocalIso };
  }

  function triggerBulletinCta(item) {
    if (!item) return;
    if (item.category === 'setup-tip' && item.docsUrl) {
      openExternalUrl(item.docsUrl);
      return;
    }
    if (item.localSkillId && /^ob-[a-z0-9-]{2,48}$/.test(item.localSkillId)) {
      const localPrompt =
        LOCAL_STARTER_PROMPTS[item.localSkillId] ||
        '/' + item.localSkillId + ' Help me get started with this skill step by step.';
      dispatchPrompt(localPrompt, item.title);
      return;
    }
    if (item.slashCommand && ALLOWED_SLASH.has(item.slashCommand)) {
      const cmdPrompt = SLASH_COMMAND_PROMPTS[item.slashCommand] || item.slashCommand;
      dispatchPrompt(cmdPrompt, item.title);
      return;
    }
    if (item.docsUrl) {
      openExternalUrl(item.docsUrl);
      return;
    }
    showToast(item.title);
  }

  function buildBulletinBanner(feed, selectedDay, onSelectDay, onChange, nowDate) {
    if (!feed || !Array.isArray(feed.items) || feed.items.length === 0) return null;
    const resolved = resolveAutoActiveBulletin(feed, nowDate);
    if (!resolved.active) return null;
    const cohort = resolved.weekItems.length > 0 ? resolved.weekItems : feed.items;
    const dismissed = getDismissedSet();

    let active = null;
    if (selectedDay) {
      active = cohort.find((i) => i.daySlot === selectedDay) || feed.items.find((i) => i.daySlot === selectedDay) || null;
    } else {
      if (dismissed.has(resolved.active.id)) return null;
      active = resolved.active;
    }
    if (!active) return null;

    const dayPills = ['MON', 'WED', 'FRI'].map((d) => {
      const match = cohort.find((i) => i.daySlot === d);
      if (!match) return null;
      return el('button', {
        type: 'button',
        className: 'day-pill' + (active.daySlot === d ? ' active' : ''),
        'data-cta': 'bulletin-day-' + d.toLowerCase(),
        text: d,
        onClick: () => {
          if (typeof onSelectDay === 'function') onSelectDay(d);
        },
      });
    });

    return el('section', { className: 'bulletin-banner', 'data-bulletin-id': active.id }, [
      el('div', { className: 'bulletin-body' }, [
        el('div', { className: 'bulletin-meta' }, [
          el('span', { className: 'pill pill-navy', text: "What's New" }),
          el('span', { className: 'pill pill-gold', text: active.badge }),
          el('div', { className: 'day-pills' }, dayPills),
        ]),
        el('div', { className: 'bulletin-title', text: active.title }),
        el('p', { className: 'bulletin-summary', text: active.summary }),
      ]),
      el('div', { className: 'bulletin-actions' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'bulletin-primary',
          text: active.ctaLabel,
          onClick: () => triggerBulletinCta(active),
        }),
        el('button', {
          type: 'button',
          className: 'btn-link',
          'data-cta': 'bulletin-dismiss',
          text: 'Dismiss \u00d7',
          onClick: () => {
            dismissBulletin(active.id);
            showToast('Bulletin dismissed. View all drops anytime in Bulletins.');
            if (typeof onChange === 'function') onChange();
          },
        }),
      ]),
    ]);
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const THUMB_PALETTES = {
    blue: { bg: '#0c2766', panel: '#143d96', bar: '#3b82f6', hi: '#93c5fd', chip: '#1d4ed8', ink: '#eff6ff', dot: '#60a5fa' },
    red: { bg: '#5c1412', panel: '#8c1d18', bar: '#ea4335', hi: '#fca5a5', chip: '#b3261e', ink: '#fef2f2', dot: '#f87171' },
    green: { bg: '#0b3819', panel: '#135728', bar: '#2ea44f', hi: '#86efac', chip: '#15803d', ink: '#f0fdf4', dot: '#4ade80' },
    amber: { bg: '#4f2405', panel: '#7c3a09', bar: '#f59e0b', hi: '#fde68a', chip: '#b45309', ink: '#fffbeb', dot: '#fbbf24' },
  };
  const PLUGIN_THEMES = {
    'orbit-onboarding': { accent: 'blue', label: 'Onboarding' },
    'orbit-cloud': { accent: 'blue', label: 'Cloud & Data' },
    'orbit-agency-skills': { accent: 'blue', label: 'Agency' },
    'orbit-design': { accent: 'red', label: 'Design Studio' },
    'orbit-security': { accent: 'red', label: 'Security' },
    'orbit-hub': { accent: 'green', label: 'Memory & Ops' },
    'orbit-automations': { accent: 'green', label: 'Automations' },
    personal: { accent: 'green', label: 'Personal' },
    'orbit-pack-gov': { accent: 'amber', label: 'Gov Services' },
    'orbit-pack-higher-ed': { accent: 'amber', label: 'Higher Ed' },
    'orbit-pack-deepmind-science': { accent: 'blue', label: 'Deep Mind Science' },
    'orbit-admin': { accent: 'amber', label: 'Admin' },
  };

  function svgEl(tag, attrs, children) {
    const node =
      typeof document.createElementNS === 'function'
        ? document.createElementNS(SVG_NS, tag)
        : document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        if (k === 'text') node.textContent = String(v);
        else node.setAttribute(k, String(v));
      }
    }
    if (Array.isArray(children)) {
      for (const ch of children) {
        if (ch === null || ch === undefined || ch === false) continue;
        node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
      }
    }
    return node;
  }

  function formatCardIndex(num, total) {
    const pad = String(num).padStart(2, '0');
    return total ? pad + ' / ' + String(total).padStart(2, '0') : pad;
  }

  function getSkillTheme(pluginId, kind) {
    if (pluginId && PLUGIN_THEMES[pluginId]) return PLUGIN_THEMES[pluginId];
    if (kind === 'dashboard') return { accent: 'blue', label: 'Dashboard' };
    if (kind === 'slides') return { accent: 'amber', label: 'Slide Deck' };
    if (kind === 'flyer') return { accent: 'red', label: 'Flyer / Memo' };
    return { accent: 'blue', label: 'Skill' };
  }

  function pickPreviewKind(slugOrKind) {
    const s = String(slugOrKind || '').toLowerCase();
    if (s.includes('avatar')) return 'avatar';
    if (s.includes('theme')) return 'theme';
    if (s.includes('nano-banana')) return 'image';
    if (s.includes('arxiv') || s.includes('openalex') || s.includes('pubmed') || s.includes('openfda') || s.includes('clinical-trials')) return 'science';
    if (s.includes('dashboard') || s.includes('adoption') || s.includes('token') || s.includes('metric')) return 'dashboard';
    if (s.includes('slide') || s.includes('deck')) return 'slides';
    if (s.includes('sheet') || s.includes('expense') || s.includes('budget')) return 'sheet';
    if (s.includes('bigquery') || s.includes('sql') || s.includes('datastore') || s.includes('mcp')) return 'database';
    if (s.includes('port-prototype') || s.includes('frontend') || s.includes('browser') || s.includes('web')) return 'browser';
    if (s.includes('security') || s.includes('iam') || s.includes('scrub') || s.includes('drift') || s.includes('badge') || s.includes('wif') || s.includes('spend-cap') || s.includes('mdm')) return 'shield';
    if (s.includes('memory') || s.includes('swarm') || s.includes('research') || s.includes('meeting') || s.includes('followup') || s.includes('contacts')) return 'graph';
    if (s.includes('automat') || s.includes('refresh') || s.includes('modernize') || s.includes('replace-demo') || s.includes('workflow')) return 'workflow';
    if (s.includes('voice') || s.includes('slop') || s.includes('brief') || s.includes('impact') || s.includes('inbox') || s.includes('live')) return 'voice';
    if (s.includes('foia') || s.includes('redact')) return 'redact';
    if (s.includes('doc') || s.includes('flyer') || s.includes('notice') || s.includes('policy') || s.includes('legal') || s.includes('rfp') || s.includes('grant') || s.includes('syllabus') || s.includes('intake')) return 'doc';
    if (s.includes('cloud') || s.includes('deploy') || s.includes('update') || s.includes('bootstrap') || s.includes('model') || s.includes('config') || s.includes('onboard') || s.includes('find-cloud') || s.includes('orchestrator')) return 'terminal';
    return 'skills';
  }

  function buildSearchIcon() {
    return svgEl('svg', { width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: '#4285f4', 'stroke-width': '2.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
      svgEl('circle', { cx: '11', cy: '11', r: '7' }),
      svgEl('line', { x1: '20', y1: '20', x2: '16.2', y2: '16.2' }),
    ]);
  }

  function buildSparkleIcon() {
    return svgEl('svg', { width: '16', height: '16', viewBox: '0 0 24 24', fill: '#4285f4', 'aria-hidden': 'true' }, [
      svgEl('path', { d: 'M12 2C12.8 7.5 16.5 11.2 22 12C16.5 12.8 12.8 16.5 12 22C11.2 16.5 7.5 12.8 2 12C7.5 11.2 11.2 7.5 12 2Z' }),
    ]);
  }

  function svgLabel(x, y, text, fill, size, anchor) {
    return svgEl('text', {
      x: String(x),
      y: String(y),
      fill: fill || '#ffffff',
      'font-size': String(size || 7),
      'font-weight': '700',
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      'text-anchor': anchor || 'start',
      text,
    });
  }

  function windowChrome(p, title) {
    return [
      svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: p.bg }),
      svgEl('rect', { x: '7', y: '7', width: '134', height: '78', rx: '7', fill: '#0b101b', 'fill-opacity': '0.52', stroke: p.hi, 'stroke-opacity': '0.28', 'stroke-width': '1' }),
      svgEl('circle', { cx: '16', cy: '15', r: '2.1', fill: '#f87171' }),
      svgEl('circle', { cx: '23', cy: '15', r: '2.1', fill: '#fbbf24' }),
      svgEl('circle', { cx: '30', cy: '15', r: '2.1', fill: '#4ade80' }),
      title ? svgLabel(134, 17.5, title, p.hi, 6.2, 'end') : null,
      svgEl('line', { x1: '8', y1: '22', x2: '140', y2: '22', stroke: p.hi, 'stroke-opacity': '0.18', 'stroke-width': '1' }),
    ];
  }

  function buildMiniPreview(kind, accent) {
    const p = THUMB_PALETTES[accent] || THUMB_PALETTES.blue;
    let shapes = [];
    if (kind === 'avatar') {
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: p.bg }),
        svgEl('circle', { cx: '52', cy: '46', r: '31', fill: p.panel, stroke: '#fbbf24', 'stroke-width': '2.4' }),
        svgEl('circle', { cx: '52', cy: '38', r: '10', fill: p.hi }),
        svgEl('path', { d: 'M34 65C37 54 45 50 52 50C59 50 67 54 70 65', fill: p.bar }),
        svgEl('ellipse', { cx: '52', cy: '46', rx: '36', ry: '13', fill: 'none', stroke: '#60a5fa', 'stroke-width': '1.4', transform: 'rotate(-24 52 46)' }),
        svgEl('rect', { x: '93', y: '20', width: '44', height: '14', rx: '7', fill: '#0d3b22', stroke: '#4ade80', 'stroke-width': '1' }),
        svgEl('rect', { x: '93', y: '39', width: '44', height: '14', rx: '7', fill: '#102a63', stroke: '#60a5fa', 'stroke-width': '1' }),
        svgEl('rect', { x: '93', y: '58', width: '44', height: '14', rx: '7', fill: '#452103', stroke: '#fbbf24', 'stroke-width': '1' }),
        svgLabel(115, 29.5, 'PNG', '#86efac', 6, 'middle'),
        svgLabel(115, 48.5, 'SVG', '#93c5fd', 6, 'middle'),
        svgLabel(115, 67.5, '3D', '#fde68a', 6, 'middle'),
      ];
    } else if (kind === 'theme') {
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: '#020603' }),
        svgEl('rect', { x: '8', y: '8', width: '132', height: '76', rx: '7', fill: '#061009', stroke: '#22c55e', 'stroke-opacity': '0.55', 'stroke-width': '1.2' }),
        svgEl('rect', { x: '18', y: '14', width: '4', height: '30', rx: '2', fill: '#22c55e', 'fill-opacity': '0.85' }),
        svgEl('rect', { x: '29', y: '18', width: '4', height: '38', rx: '2', fill: '#4ade80', 'fill-opacity': '0.65' }),
        svgEl('rect', { x: '40', y: '12', width: '4', height: '26', rx: '2', fill: '#86efac', 'fill-opacity': '0.9' }),
        svgEl('rect', { x: '51', y: '22', width: '4', height: '34', rx: '2', fill: '#16a34a', 'fill-opacity': '0.75' }),
        svgEl('circle', { cx: '82', cy: '32', r: '9', fill: '#0f8938', stroke: '#86efac', 'stroke-width': '1.2' }),
        svgEl('circle', { cx: '104', cy: '32', r: '9', fill: '#2563eb', stroke: '#93c5fd', 'stroke-width': '1.2' }),
        svgEl('circle', { cx: '126', cy: '32', r: '9', fill: '#d5a245', stroke: '#fde68a', 'stroke-width': '1.2' }),
        svgEl('rect', { x: '70', y: '56', width: '62', height: '18', rx: '5', fill: '#0d3b22', stroke: '#4ade80', 'stroke-width': '1' }),
        svgLabel(101, 67.5, 'Matrix · SVG', '#86efac', 6.2, 'middle'),
      ];
    } else if (kind === 'image') {
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: '#0b101b' }),
        svgEl('rect', { x: '12', y: '10', width: '74', height: '52', rx: '6', fill: '#1e293b', stroke: p.hi, 'stroke-opacity': '0.45', 'stroke-width': '1.2' }),
        svgEl('rect', { x: '16', y: '14', width: '12', height: '12', fill: '#334155' }),
        svgEl('rect', { x: '40', y: '14', width: '12', height: '12', fill: '#334155' }),
        svgEl('rect', { x: '64', y: '14', width: '12', height: '12', fill: '#334155' }),
        svgEl('rect', { x: '28', y: '26', width: '12', height: '12', fill: '#334155' }),
        svgEl('rect', { x: '52', y: '26', width: '12', height: '12', fill: '#334155' }),
        svgEl('path', { d: 'M49 20C51 29 56 34 65 36C56 38 51 43 49 52C47 43 42 38 33 36C42 34 47 29 49 20Z', fill: '#fbbf24' }),
        svgEl('rect', { x: '94', y: '12', width: '42', height: '13', rx: '4', fill: '#053254', stroke: '#60a5fa', 'stroke-width': '1' }),
        svgEl('rect', { x: '94', y: '30', width: '42', height: '13', rx: '4', fill: '#7c3a09', stroke: '#fbbf24', 'stroke-width': '1' }),
        svgEl('rect', { x: '94', y: '48', width: '42', height: '13', rx: '4', fill: '#5c1412', stroke: '#fca5a5', 'stroke-width': '1' }),
        svgLabel(115, 21, '#053254', '#bfdbfe', 5.6, 'middle'),
        svgLabel(115, 39, '#D5A245', '#fde68a', 5.6, 'middle'),
        svgLabel(115, 57, 'Alpha PNG', '#fecaca', 5.4, 'middle'),
        svgEl('rect', { x: '12', y: '68', width: '124', height: '15', rx: '4.5', fill: p.bar }),
        svgLabel(74, 78, 'Nano Banana 3 · Brand Hex', '#ffffff', 6, 'middle'),
      ];
    } else if (kind === 'science') {
      shapes = [
        ...windowChrome(p, 'RESEARCH'),
        svgEl('circle', { cx: '34', cy: '44', r: '12', fill: 'none', stroke: p.hi, 'stroke-width': '2' }),
        svgEl('line', { x1: '43', y1: '53', x2: '52', y2: '62', stroke: p.hi, 'stroke-width': '2.4', 'stroke-linecap': 'round' }),
        svgEl('circle', { cx: '34', cy: '44', r: '4', fill: '#fbbf24' }),
        svgEl('rect', { x: '60', y: '29', width: '72', height: '4.5', rx: '2', fill: p.hi }),
        svgEl('rect', { x: '60', y: '38', width: '58', height: '3.5', rx: '1.5', fill: '#94a3b8' }),
        svgEl('rect', { x: '60', y: '46', width: '64', height: '3.5', rx: '1.5', fill: '#86efac' }),
        svgEl('rect', { x: '14', y: '65', width: '38', height: '14', rx: '4', fill: '#102a63', stroke: '#60a5fa', 'stroke-width': '1' }),
        svgEl('rect', { x: '56', y: '65', width: '38', height: '14', rx: '4', fill: '#0d3b22', stroke: '#4ade80', 'stroke-width': '1' }),
        svgEl('rect', { x: '98', y: '65', width: '36', height: '14', rx: '4', fill: '#452103', stroke: '#fbbf24', 'stroke-width': '1' }),
        svgLabel(33, 74.5, 'arXiv', '#93c5fd', 5.8, 'middle'),
        svgLabel(75, 74.5, 'PubMed', '#86efac', 5.6, 'middle'),
        svgLabel(116, 74.5, 'FDA', '#fde68a', 5.8, 'middle'),
      ];
    } else if (kind === 'dashboard') {
      shapes = [
        ...windowChrome(p, 'KPI'),
        svgEl('rect', { x: '15', y: '28', width: '36', height: '16', rx: '3.5', fill: p.panel }),
        svgEl('rect', { x: '56', y: '28', width: '36', height: '16', rx: '3.5', fill: p.panel }),
        svgEl('rect', { x: '97', y: '28', width: '36', height: '16', rx: '3.5', fill: p.panel }),
        svgEl('rect', { x: '20', y: '33', width: '18', height: '4', rx: '2', fill: p.hi }),
        svgEl('rect', { x: '61', y: '33', width: '22', height: '4', rx: '2', fill: '#fde68a' }),
        svgEl('rect', { x: '102', y: '33', width: '16', height: '4', rx: '2', fill: '#86efac' }),
        svgEl('rect', { x: '20', y: '63', width: '14', height: '14', rx: '2.5', fill: p.bar, 'fill-opacity': '0.75' }),
        svgEl('rect', { x: '42', y: '56', width: '14', height: '21', rx: '2.5', fill: p.bar }),
        svgEl('rect', { x: '64', y: '60', width: '14', height: '17', rx: '2.5', fill: '#fbbf24' }),
        svgEl('rect', { x: '86', y: '51', width: '14', height: '26', rx: '2.5', fill: '#34d399' }),
        svgEl('rect', { x: '108', y: '48', width: '14', height: '29', rx: '2.5', fill: p.hi }),
      ];
    } else if (kind === 'slides') {
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: p.bg }),
        svgEl('rect', { x: '12', y: '10', width: '124', height: '56', rx: '6', fill: '#ffffff', 'fill-opacity': '0.95' }),
        svgEl('rect', { x: '12', y: '10', width: '124', height: '12', rx: '6', fill: p.panel }),
        svgEl('rect', { x: '12', y: '17', width: '124', height: '5', fill: p.panel }),
        svgEl('rect', { x: '21', y: '30', width: '48', height: '6', rx: '2.5', fill: p.bg }),
        svgEl('rect', { x: '21', y: '40', width: '38', height: '3.5', rx: '1.5', fill: '#94a3b8' }),
        svgEl('rect', { x: '21', y: '47', width: '30', height: '3.5', rx: '1.5', fill: '#cbd5e1' }),
        svgEl('rect', { x: '21', y: '54', width: '24', height: '6', rx: '3', fill: p.bar }),
        svgEl('rect', { x: '80', y: '29', width: '46', height: '30', rx: '4', fill: p.bar, 'fill-opacity': '0.18', stroke: p.bar, 'stroke-width': '1' }),
        svgEl('rect', { x: '88', y: '45', width: '7', height: '10', rx: '1.5', fill: p.bar }),
        svgEl('rect', { x: '99', y: '39', width: '7', height: '16', rx: '1.5', fill: p.panel }),
        svgEl('rect', { x: '110', y: '34', width: '7', height: '21', rx: '1.5', fill: '#f59e0b' }),
        svgEl('rect', { x: '36', y: '73', width: '22', height: '10', rx: '2.5', fill: p.hi }),
        svgEl('rect', { x: '63', y: '73', width: '22', height: '10', rx: '2.5', fill: p.panel, stroke: p.hi, 'stroke-opacity': '0.45' }),
        svgEl('rect', { x: '90', y: '73', width: '22', height: '10', rx: '2.5', fill: p.panel, stroke: p.hi, 'stroke-opacity': '0.45' }),
      ];
    } else if (kind === 'sheet') {
      shapes = [
        ...windowChrome(p, '=SUM()'),
        svgEl('rect', { x: '14', y: '28', width: '120', height: '11', rx: '2.5', fill: p.chip }),
        svgEl('rect', { x: '14', y: '42', width: '48', height: '9', rx: '2', fill: p.panel, 'fill-opacity': '0.75' }),
        svgEl('rect', { x: '65', y: '42', width: '32', height: '9', rx: '2', fill: p.panel, 'fill-opacity': '0.55' }),
        svgEl('rect', { x: '100', y: '42', width: '34', height: '9', rx: '2', fill: '#15803d', 'fill-opacity': '0.8' }),
        svgEl('rect', { x: '14', y: '54', width: '48', height: '9', rx: '2', fill: p.panel, 'fill-opacity': '0.75' }),
        svgEl('rect', { x: '65', y: '54', width: '32', height: '9', rx: '2', fill: p.panel, 'fill-opacity': '0.55' }),
        svgEl('rect', { x: '100', y: '54', width: '34', height: '9', rx: '2', fill: p.panel, 'fill-opacity': '0.7' }),
        svgEl('rect', { x: '14', y: '66', width: '83', height: '10', rx: '2', fill: p.panel, 'fill-opacity': '0.9' }),
        svgEl('rect', { x: '100', y: '66', width: '34', height: '10', rx: '2', fill: '#f59e0b' }),
        svgLabel(19, 36, 'ITEM', p.ink, 5.5),
        svgLabel(71, 36, 'PLAN', p.ink, 5.5),
        svgLabel(105, 36, 'CHECK', p.ink, 5.5),
        svgLabel(110, 73.5, 'OK', '#111827', 6),
      ];
    } else if (kind === 'database') {
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: '#0b101b' }),
        svgEl('rect', { x: '12', y: '12', width: '54', height: '4', rx: '2', fill: p.hi }),
        svgEl('rect', { x: '18', y: '21', width: '68', height: '3.5', rx: '1.5', fill: '#94a3b8' }),
        svgEl('rect', { x: '18', y: '29', width: '58', height: '3.5', rx: '1.5', fill: '#64748b' }),
        svgEl('rect', { x: '12', y: '38', width: '46', height: '4', rx: '2', fill: '#fbbf24' }),
        svgEl('rect', { x: '18', y: '47', width: '76', height: '3.5', rx: '1.5', fill: '#86efac' }),
        svgEl('rect', { x: '10', y: '62', width: '42', height: '18', rx: '5', fill: '#0d3b22', stroke: '#4ade80', 'stroke-width': '1' }),
        svgEl('rect', { x: '56', y: '62', width: '40', height: '18', rx: '5', fill: '#102a63', stroke: '#60a5fa', 'stroke-width': '1' }),
        svgEl('rect', { x: '100', y: '62', width: '38', height: '18', rx: '5', fill: '#452103', stroke: '#fbbf24', 'stroke-width': '1' }),
        svgLabel(31, 73.5, 'BigQuery', '#86efac', 6, 'middle'),
        svgLabel(76, 73.5, 'SQL', '#93c5fd', 6.2, 'middle'),
        svgLabel(119, 73.5, '@param', '#fde68a', 6, 'middle'),
      ];
    } else if (kind === 'browser') {
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: p.bar }),
        svgEl('rect', { x: '10', y: '10', width: '128', height: '72', rx: '7', fill: '#ffffff' }),
        svgEl('circle', { cx: '19', cy: '18', r: '2.2', fill: '#ef4444' }),
        svgEl('circle', { cx: '26', cy: '18', r: '2.2', fill: '#f59e0b' }),
        svgEl('circle', { cx: '33', cy: '18', r: '2.2', fill: '#22c55e' }),
        svgEl('rect', { x: '42', y: '14.5', width: '84', height: '7', rx: '3.5', fill: '#f1f5f9' }),
        svgEl('rect', { x: '18', y: '28', width: '68', height: '24', rx: '4', fill: '#e2e8f0' }),
        svgEl('rect', { x: '92', y: '28', width: '38', height: '24', rx: '4', fill: p.hi, 'fill-opacity': '0.45' }),
        svgEl('rect', { x: '18', y: '58', width: '112', height: '15', rx: '4.5', fill: p.bar }),
        svgLabel(74, 68, 'Zone 2 · IAP Ready', '#ffffff', 6.5, 'middle'),
      ];
    } else if (kind === 'shield') {
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: p.bg }),
        svgEl('path', { d: 'M74 12L106 23V46C106 64 92 75 74 81C56 75 42 64 42 46V23L74 12Z', fill: p.panel, stroke: p.hi, 'stroke-width': '2' }),
        svgEl('path', { d: 'M61 46L70 55L88 36', fill: 'none', stroke: '#86efac', 'stroke-width': '4.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
        svgEl('rect', { x: '12', y: '28', width: '22', height: '5', rx: '2.5', fill: p.hi, 'fill-opacity': '0.5' }),
        svgEl('rect', { x: '12', y: '39', width: '18', height: '5', rx: '2.5', fill: p.hi, 'fill-opacity': '0.32' }),
        svgEl('rect', { x: '114', y: '28', width: '22', height: '5', rx: '2.5', fill: p.hi, 'fill-opacity': '0.5' }),
        svgEl('rect', { x: '118', y: '39', width: '18', height: '5', rx: '2.5', fill: p.hi, 'fill-opacity': '0.32' }),
      ];
    } else if (kind === 'graph') {
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: p.bg }),
        svgEl('line', { x1: '40', y1: '28', x2: '74', y2: '47', stroke: p.hi, 'stroke-opacity': '0.6', 'stroke-width': '1.6' }),
        svgEl('line', { x1: '110', y1: '28', x2: '74', y2: '47', stroke: p.hi, 'stroke-opacity': '0.6', 'stroke-width': '1.6' }),
        svgEl('line', { x1: '40', y1: '68', x2: '74', y2: '47', stroke: p.hi, 'stroke-opacity': '0.6', 'stroke-width': '1.6' }),
        svgEl('line', { x1: '110', y1: '68', x2: '74', y2: '47', stroke: p.hi, 'stroke-opacity': '0.6', 'stroke-width': '1.6' }),
        svgEl('rect', { x: '14', y: '18', width: '48', height: '18', rx: '9', fill: p.panel, stroke: p.hi, 'stroke-opacity': '0.7' }),
        svgEl('rect', { x: '86', y: '18', width: '48', height: '18', rx: '9', fill: p.panel, stroke: p.hi, 'stroke-opacity': '0.7' }),
        svgEl('rect', { x: '14', y: '58', width: '48', height: '18', rx: '9', fill: p.panel, stroke: p.hi, 'stroke-opacity': '0.7' }),
        svgEl('rect', { x: '86', y: '58', width: '48', height: '18', rx: '9', fill: p.panel, stroke: p.hi, 'stroke-opacity': '0.7' }),
        svgEl('circle', { cx: '74', cy: '47', r: '10', fill: p.bar, stroke: '#ffffff', 'stroke-width': '1.6' }),
        svgLabel(38, 29.5, 'Notes', p.ink, 6.2, 'middle'),
        svgLabel(110, 29.5, 'Tasks', p.ink, 6.2, 'middle'),
        svgLabel(38, 69.5, 'People', p.ink, 6.2, 'middle'),
        svgLabel(110, 69.5, 'Context', p.ink, 6, 'middle'),
      ];
    } else if (kind === 'workflow') {
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: p.bg }),
        svgEl('line', { x1: '64', y1: '30', x2: '84', y2: '30', stroke: p.hi, 'stroke-width': '1.8' }),
        svgEl('line', { x1: '109', y1: '41', x2: '109', y2: '51', stroke: p.hi, 'stroke-width': '1.8' }),
        svgEl('line', { x1: '84', y1: '62', x2: '64', y2: '62', stroke: p.hi, 'stroke-width': '1.8' }),
        svgEl('rect', { x: '14', y: '19', width: '50', height: '22', rx: '5', fill: p.bar }),
        svgEl('rect', { x: '84', y: '19', width: '50', height: '22', rx: '5', fill: p.panel, stroke: p.hi, 'stroke-opacity': '0.6' }),
        svgEl('rect', { x: '84', y: '51', width: '50', height: '22', rx: '5', fill: p.panel, stroke: p.hi, 'stroke-opacity': '0.6' }),
        svgEl('rect', { x: '14', y: '51', width: '50', height: '22', rx: '5', fill: p.chip, stroke: '#86efac', 'stroke-opacity': '0.75' }),
        svgLabel(39, 32.5, 'Trigger', '#ffffff', 6.4, 'middle'),
        svgLabel(109, 32.5, 'Verify', p.ink, 6.4, 'middle'),
        svgLabel(109, 64.5, 'Stage', p.ink, 6.4, 'middle'),
        svgLabel(39, 64.5, 'Done ✓', '#ffffff', 6.4, 'middle'),
      ];
    } else if (kind === 'voice') {
      const bars = [10, 18, 28, 16, 36, 24, 40, 20, 32, 14, 26, 34, 18, 12];
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: p.bg }),
        svgEl('rect', { x: '18', y: '14', width: '30', height: '15', rx: '4', fill: p.panel, stroke: p.hi, 'stroke-opacity': '0.5' }),
        svgEl('rect', { x: '59', y: '14', width: '30', height: '15', rx: '4', fill: p.bar }),
        svgEl('rect', { x: '100', y: '14', width: '30', height: '15', rx: '4', fill: p.panel, stroke: p.hi, 'stroke-opacity': '0.5' }),
        svgLabel(33, 24, 'IN', p.ink, 6.4, 'middle'),
        svgLabel(74, 24, 'AI', '#ffffff', 6.4, 'middle'),
        svgLabel(115, 24, 'OUT', p.ink, 6.4, 'middle'),
        ...bars.map((h, idx) =>
          svgEl('rect', {
            x: String(20 + idx * 8),
            y: String(60 - h / 2),
            width: '4.2',
            height: String(h),
            rx: '2.1',
            fill: idx % 3 === 0 ? p.hi : p.bar,
          })
        ),
      ];
    } else if (kind === 'redact' || kind === 'doc') {
      const isRedact = kind === 'redact';
      shapes = [
        svgEl('rect', { x: '0', y: '0', width: '148', height: '92', fill: p.bg }),
        svgEl('rect', { x: '26', y: '9', width: '96', height: '74', rx: '6', fill: '#ffffff', 'fill-opacity': '0.96' }),
        svgEl('rect', { x: '36', y: '18', width: '48', height: '6', rx: '2.5', fill: p.panel }),
        svgEl('rect', { x: '92', y: '18', width: '20', height: '6', rx: '3', fill: p.bar }),
        svgEl('rect', { x: '36', y: '31', width: '76', height: '4', rx: '2', fill: '#cbd5e1' }),
        svgEl('rect', { x: '36', y: '40', width: '34', height: '4.5', rx: '2', fill: isRedact ? '#111827' : '#94a3b8' }),
        svgEl('rect', { x: '75', y: '40', width: '37', height: '4', rx: '2', fill: '#cbd5e1' }),
        svgEl('rect', { x: '36', y: '49', width: '72', height: '4', rx: '2', fill: '#cbd5e1' }),
        svgEl('rect', { x: '36', y: '58', width: '42', height: '4.5', rx: '2', fill: isRedact ? '#111827' : p.bar, 'fill-opacity': isRedact ? '1' : '0.45' }),
        svgEl('rect', { x: '83', y: '58', width: '26', height: '4.5', rx: '2', fill: isRedact ? '#f59e0b' : '#cbd5e1' }),
        svgEl('rect', { x: '36', y: '69', width: '30', height: '6', rx: '3', fill: p.panel, 'fill-opacity': '0.2' }),
      ];
    } else if (kind === 'terminal') {
      shapes = [
        ...windowChrome(p, 'CLI'),
        svgLabel(15, 36, '$ orbit run --dry-run', p.hi, 6.4),
        svgEl('rect', { x: '15', y: '43', width: '72', height: '3.5', rx: '1.5', fill: '#94a3b8' }),
        svgEl('rect', { x: '15', y: '52', width: '58', height: '3.5', rx: '1.5', fill: '#64748b' }),
        svgLabel(15, 67, '✓ checks passed', '#86efac', 6.4),
        svgEl('path', { d: 'M122 39C122.8 44 126 47.2 131 48C126 48.8 122.8 52 122 57C121.2 52 118 48.8 113 48C118 47.2 121.2 44 122 39Z', fill: p.hi }),
      ];
    } else {
      shapes = [
        ...windowChrome(p, 'SKILL.md'),
        svgEl('rect', { x: '15', y: '29', width: '42', height: '6', rx: '3', fill: p.bar }),
        svgEl('rect', { x: '22', y: '40', width: '64', height: '4', rx: '2', fill: p.hi }),
        svgEl('rect', { x: '22', y: '49', width: '52', height: '4', rx: '2', fill: '#94a3b8' }),
        svgEl('rect', { x: '22', y: '58', width: '70', height: '4', rx: '2', fill: p.hi, 'fill-opacity': '0.7' }),
        svgEl('rect', { x: '22', y: '67', width: '44', height: '4', rx: '2', fill: '#86efac' }),
      ];
    }
    return el('div', { className: 'ob-mini-thumb', 'aria-hidden': 'true' }, [
      svgEl('svg', { viewBox: '0 0 148 92', width: '148', height: '92', xmlns: SVG_NS }, shapes),
    ]);
  }

  async function copyText(text, successMsg) {
    const str = String(text || '');
    if (!str) return false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(str);
        showToast(successMsg || 'Copied to clipboard.');
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      if (typeof ta.select === 'function') ta.select();
      const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
      ta.remove();
      if (ok) {
        showToast(successMsg || 'Copied to clipboard.');
        return true;
      }
    } catch {}
    showToast('Copy from card: ' + str.slice(0, 80));
    return false;
  }

  window.OrbitUI = {
    el,
    svgEl,
    formatCardIndex,
    getSkillTheme,
    pickPreviewKind,
    buildMiniPreview,
    buildSearchIcon,
    buildSparkleIcon,
    showToast,
    copyText,
    isSidebarMode,
    applyAgencyBrand,
    applyAgencyPill,
    applyProjectPill,
    apiGet,
    apiPost,
    sanitizeDocsUrl,
    openExternalUrl,
    dispatchPrompt,
    openSiblingPanelHint,
    checkVersionReload,
    getDismissedSet,
    dismissBulletin,
    clearDismissedBulletins,
    resolveAutoActiveBulletin,
    triggerBulletinCta,
    buildBulletinBanner,
    LOCAL_STARTER_PROMPTS,
    SLASH_COMMAND_PROMPTS,
  };
})();
