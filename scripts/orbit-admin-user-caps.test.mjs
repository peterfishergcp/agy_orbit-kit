import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  formatBillingMonthTz,
  parseRatev2PooledQuota,
  parseUserCapsDocuments,
  parseUserCapsStatusDoc,
} from '../layer2-packs/orbit-admin/sidecars/orbit-admin/hub_client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const ADMIN_DIR = path.join(REPO_ROOT, 'layer2-packs', 'orbit-admin', 'sidecars', 'orbit-admin');

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(() => setImmediate(() => setImmediate(resolve))));
}

class FakeClassList {
  constructor(node) {
    this.node = node;
    this.set = new Set();
  }
  syncFrom(str) {
    this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
  }
  add(...cls) {
    cls.forEach((c) => this.set.add(c));
    this.node._className = [...this.set].join(' ');
  }
  remove(...cls) {
    cls.forEach((c) => this.set.delete(c));
    this.node._className = [...this.set].join(' ');
  }
  toggle(c, force) {
    const on = force === undefined ? !this.set.has(c) : Boolean(force);
    if (on) this.add(c);
    else this.remove(c);
    return on;
  }
  contains(c) {
    return this.set.has(c);
  }
}

class FakeNode {
  constructor(tag, id = '') {
    this.tagName = String(tag || 'DIV').toUpperCase();
    this.id = id;
    this.attrs = {};
    this.dataset = {};
    this._className = '';
    this.classList = new FakeClassList(this);
    this.style = {
      _props: {},
      setProperty(k, v) {
        this._props[k] = String(v);
      },
      getPropertyValue(k) {
        return this._props[k] || '';
      },
    };
    this.children = [];
    this.listeners = {};
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.parentNode = null;
  }
  get className() {
    return this._className;
  }
  set className(v) {
    this._className = String(v || '');
    this.classList.syncFrom(this._className);
  }
  setAttribute(k, v) {
    const s = String(v);
    this.attrs[k] = s;
    if (k === 'id') this.id = s;
    if (k === 'class') this.className = s;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = s;
    }
  }
  getAttribute(k) {
    return k in this.attrs ? this.attrs[k] : null;
  }
  appendChild(ch) {
    if (!ch) return ch;
    ch.parentNode = this;
    this.children.push(ch);
    return ch;
  }
  replaceChildren(...items) {
    this.children = [];
    items.forEach((i) => this.appendChild(i));
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    }
  }
  addEventListener(ev, fn) {
    if (!this.listeners[ev]) this.listeners[ev] = [];
    this.listeners[ev].push(fn);
  }
  click() {
    if (this.disabled || 'disabled' in this.attrs) return;
    for (const fn of this.listeners.click || []) fn({ target: this, preventDefault() {} });
  }
}

function collect(root, pred, acc = []) {
  if (pred(root)) acc.push(root);
  for (const c of root.children || []) collect(c, pred, acc);
  return acc;
}

function textOf(node) {
  if (!node) return '';
  const parts = [];
  if (node.textContent) parts.push(node.textContent);
  for (const c of node.children || []) parts.push(textOf(c));
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

async function mountOrbitAdminTokenomics(dashboardPayload) {
  const dotConfig = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'layer3-configs', 'examples', 'state-dot.agency-config.json'), 'utf-8')
  );
  const bulletin = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'bulletins', 'mwf-bulletin.json'), 'utf-8'));
  const html = fs.readFileSync(path.join(ADMIN_DIR, 'index.html'), 'utf-8');
  const commonJs = fs.readFileSync(path.join(REPO_ROOT, 'layer1-core', 'shared', 'sidecar_common.js'), 'utf-8');
  const wizJs = fs.readFileSync(path.join(ADMIN_DIR, 'config_wizard_ui.js'), 'utf-8');
  const appJs = fs.readFileSync(path.join(ADMIN_DIR, 'app.js'), 'utf-8');

  const rootEl = new FakeNode('html');
  const verMatch = html.match(/data-version=["']([^"']+)["']/);
  const suiteVersion = verMatch ? verMatch[1] : '1.6.3';
  rootEl.setAttribute('data-version', suiteVersion);
  const body = new FakeNode('body');
  rootEl.appendChild(body);

  const byId = new Map();
  const tagRe = /<(button|div|h1|p|span|main|select)\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const n = new FakeNode(m[1]);
    for (const am of m[2].matchAll(/([a-z0-9-]+)=["']([^"']*)["']/gi)) {
      n.setAttribute(am[1], am[2]);
    }
    if (n.id) byId.set(n.id, n);
    body.appendChild(n);
  }

  const dispatchedPrompts = [];
  const storage = new Map();
  const document = {
    documentElement: rootEl,
    body,
    createElement: (t) => new FakeNode(t),
    createTextNode: (t) => {
      const n = new FakeNode('#text');
      n.textContent = String(t);
      return n;
    },
    getElementById: (id) => byId.get(id) || collect(body, (x) => x.id === id)[0] || null,
    querySelectorAll: (sel) => {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return collect(body, (x) => x.classList.contains(cls));
      }
      return [];
    },
  };

  const sandbox = {
    console,
    URL,
    URLSearchParams,
    setTimeout: () => 1,
    clearTimeout: () => {},
    document,
    window: {
      location: { origin: 'https://sidecar.local', search: '?entrypoint=sidebar', reload: () => {} },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      sidecar: {
        agent: {
          startConversation: (text) => {
            dispatchedPrompts.push(typeof text === 'string' ? text : String((text && text.prompt) || ''));
            return Promise.resolve({ conversationId: 'conv-test' });
          },
        },
        ui: {
          toggleConversation: (_mode, opts) => {
            if (opts && opts.initialPrompt) dispatchedPrompts.push(String(opts.initialPrompt));
          },
          toggleAuxPane: () => {},
          openExternal: () => {},
        },
      },
    },
    fetch: (url) => {
      let payload;
      if (String(url).includes('/api/project/dashboards')) {
        payload = dashboardPayload;
      } else {
        payload = {
          ok: true,
          suiteVersion,
          activeProjectId: 'state-dot-ai-prod',
          localProjects: ['state-dot-ai-prod'],
          agency: { config: dotConfig, source: 'mdm-system', managed: true },
          hubConfig: { enabled: false, canCallProgrammatic: false },
          bulletin: { feed: bulletin, source: 'bundled' },
          playbooks: [],
          auditLog: '',
          snapshot: null,
        };
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: () => Promise.resolve(JSON.stringify(payload)),
        json: () => Promise.resolve(payload),
      });
    },
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(commonJs, ctx);
  vm.runInContext(wizJs, ctx);
  vm.runInContext(appJs, ctx);
  await flushMicrotasks();

  const tokNav = document.querySelectorAll('.nav-pill').find((b) => b.getAttribute('data-tab') === 'tokenomics');
  assert.ok(tokNav, 'tokenomics nav pill should exist');
  tokNav.click();
  await flushMicrotasks();

  return { document, body, dispatchedPrompts };
}

function makeDashboardPayload({
  userCaps,
  pooledQuota = null,
  spendCaps = { available: false, status: 'permission-denied', aiPlatformCap: null, cloudRunCap: null, projectBudgets: [] },
  baicUsers = [],
  currentMonth = new Date().toISOString().slice(0, 7),
} = {}) {
  return {
    ok: true,
    projectId: 'state-dot-ai-prod',
    windowDays: 30,
    checkedAt: new Date().toISOString(),
    sources: {
      discoveryEngine: true,
      cloudRun: true,
      iamPolicy: true,
      billing: true,
      traceBigQuery: false,
      traceDataset: 'trace_link',
      perUserTokenLogs: baicUsers.length > 0,
      perUserTokenMode: baicUsers.length > 0 ? 'bq-sink' : 'unconfigured',
      spendCaps: Boolean(spendCaps && spendCaps.available),
      pooledQuota: Boolean(pooledQuota && pooledQuota.available),
      userCaps: Boolean(userCaps && userCaps.available),
      userCapsMode: userCaps && userCaps.available ? userCaps.mode : 'not-set-up',
      userCapsStale: Boolean(userCaps && userCaps.stale),
    },
    sections: {
      adoption: {
        available: true,
        provisionedSeats: 100,
        paidSeats: 100,
        trialSeats: 0,
        assignedSeats: 80,
        active30dUsers: 50,
        active90dUsers: 65,
        activationPct: 80,
        cloudRunServiceCount: 2,
      },
      spend: {
        available: true,
        billingEnabled: true,
        billingAccount: '012345-ABCDEF-678901',
        activeSeats: 100,
        paidSeats: 100,
        trialSeats: 0,
        activeLicenseConfigs: 1,
        maximumBytesBilled: 1073741824,
        cloudRunServiceCount: 2,
        iapEnabledCount: 2,
        defaultComputeSaCount: 0,
        licenseConfigs: [],
        spendCaps,
        pooledQuota,
        userCaps,
      },
      tokenomics: {
        windowDays: 30,
        billingEnabled: true,
        billingAccount: '012345-ABCDEF-678901',
        seats: { provisioned: 100, paid: 100, trial: 0, allTrial: false, activeConfigs: 1 },
        baic: {
          available: baicUsers.length > 0,
          mode: baicUsers.length > 0 ? 'bq-sink' : 'unconfigured',
          tableRef: baicUsers.length > 0 ? 'ai_token_analytics.businessaicode_googleapis_com_inference_response' : '',
          summary: { totalTokens: 0, cacheHitPct: 0, estCacheSavingsUsd: 0, totalEstPaygUsd: 0, thirdPartyCalls: 0, thirdPartySpendUsd: 0, thirdPartyTokens: 0 },
          perUserBreakdown: baicUsers,
          baicModels: [],
        },
        ge: { available: false, totalCalls: 0, totalInputTokens: 0, totalOutputTokens: 0, totalTokens: 0, models: [] },
        unifiedModels: [],
        combinedTotalTokens: 0,
        spendCaps,
        pooledQuota,
        userCaps: userCaps || {
          available: false,
          status: 'not-set-up',
          database: 'agy-spend-caps',
          collection: 'usage',
          currentMonth,
          mode: 'unknown',
          monthlyCapUsd: null,
          velocityCapUsd: null,
          costBasis: '',
          updatedAt: '',
          stale: false,
          serviceStatusAvailable: false,
          rows: [],
          summary: { month: currentMonth, totalUsers: 0, totalUsd: 0, cappedCount: 0, cooldownCount: 0 },
        },
      },
    },
  };
}

describe('Firestore User Caps parsers (hub_client.mjs)', () => {
  it('decodes integerValue cap ("25") and monitor/enforce status cleanly, plus stale detection (>15m)', () => {
    const nowMs = Date.parse('2026-12-10T21:00:00Z');
    const fresh = parseUserCapsStatusDoc(
      {
        ok: true,
        status: 200,
        data: {
          fields: {
            mode: { stringValue: 'monitor' },
            monthlyCapUsd: { integerValue: '25' },
            velocityCapUsd: { integerValue: '0' },
            costBasis: { stringValue: 'estimated' },
            updatedAt: { timestampValue: '2026-12-10T20:55:00Z' },
          },
        },
      },
      nowMs
    );
    assert.equal(fresh.available, true);
    assert.equal(fresh.mode, 'monitor');
    assert.equal(fresh.monthlyCapUsd, 25);
    assert.equal(typeof fresh.monthlyCapUsd, 'number');
    assert.equal(fresh.stale, false);

    const stale = parseUserCapsStatusDoc(
      {
        ok: true,
        status: 200,
        data: {
          fields: {
            mode: { stringValue: 'enforce' },
            monthlyCapUsd: { doubleValue: 25.5 },
            updatedAt: { timestampValue: '2026-12-10T20:40:00Z' },
          },
        },
      },
      nowMs
    );
    assert.equal(stale.mode, 'enforce');
    assert.equal(stale.monthlyCapUsd, 25.5);
    assert.equal(stale.stale, true);

    const missing = parseUserCapsStatusDoc({ ok: false, status: 404, error: 'HTTP 404' }, nowMs);
    assert.equal(missing.available, false);
    assert.equal(missing.mode, 'unknown');
    assert.equal(missing.monthlyCapUsd, null);
    assert.equal(missing.stale, false);
  });

  it('filters usage documents strictly to current UTC month and decodes integerValue/doubleValue fields', () => {
    const rows = parseUserCapsDocuments(
      {
        ok: true,
        status: 200,
        data: {
          documents: [
            {
              name: 'projects/p/databases/agy-spend-caps/documents/usage/2026-12_alice@agency.gov',
              fields: {
                user: { stringValue: 'alice@agency.gov' },
                month: { stringValue: '2026-12' },
                usd: { doubleValue: 3.2 },
                wtu: { integerValue: '15000' },
                tokens: { integerValue: '120000' },
                calls: { integerValue: '9' },
                state: { stringValue: 'ok' },
                updatedAt: { timestampValue: '2026-12-10T20:55:00Z' },
              },
            },
            {
              name: 'projects/p/databases/agy-spend-caps/documents/usage/2026-11_old@agency.gov',
              fields: {
                user: { stringValue: 'old@agency.gov' },
                month: { stringValue: '2026-11' },
                usd: { doubleValue: 99.5 },
                wtu: { integerValue: '500000' },
                tokens: { integerValue: '900000' },
                calls: { integerValue: '50' },
                state: { stringValue: 'capped' },
              },
            },
          ],
        },
      },
      '2026-12'
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user, 'alice@agency.gov');
    assert.equal(rows[0].usd, 3.2);
    assert.equal(rows[0].wtu, 15000);
    assert.equal(rows[0].calls, 9);
  });
});

describe('Orbit Admin Tokenomics User Caps DOM rendering', () => {
  const nowMonth = new Date().toISOString().slice(0, 7);
  const prevMonth = '2025-11';
  const freshIso = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  const staleIso = new Date(Date.now() - 20 * 60 * 1000).toISOString();

  it('monitor mode + integerValue cap ("25") + previous-month row excluded + fallback when log rows empty', async () => {
    const statusParsed = parseUserCapsStatusDoc({
      ok: true,
      status: 200,
      data: {
        fields: {
          mode: { stringValue: 'monitor' },
          monthlyCapUsd: { integerValue: '25' },
          updatedAt: { timestampValue: freshIso },
        },
      },
    });
    const payload = makeDashboardPayload({
      currentMonth: nowMonth,
      baicUsers: [],
      userCaps: {
        available: true,
        status: 'configured',
        currentMonth: nowMonth,
        mode: statusParsed.mode,
        monthlyCapUsd: statusParsed.monthlyCapUsd,
        updatedAt: statusParsed.updatedAt,
        stale: statusParsed.stale,
        serviceStatusAvailable: true,
        rows: [
          { user: 'alice@dot.state.gov', month: nowMonth, usd: 3.2, wtu: 15000, tokens: 120000, calls: 9, state: 'ok', updatedAt: freshIso },
          { user: 'prior@dot.state.gov', month: prevMonth, usd: 88.0, wtu: 400000, tokens: 800000, calls: 42, state: 'capped', updatedAt: freshIso },
        ],
      },
    });

    const { document, body, dispatchedPrompts } = await mountOrbitAdminTokenomics(payload);
    const card = document.getElementById('user-caps-leaderboard');
    assert.ok(card, 'User Caps card should render when log-based rows are empty');

    const modeBadges = collect(body, (n) => n.id === 'user-caps-mode-badge');
    assert.equal(modeBadges.length, 1, 'mode badge must be shown ONCE for the whole service');
    assert.match(modeBadges[0].textContent, /metering only/i);
    assert.match(modeBadges[0].textContent, /nobody is blocked/i);
    assert.equal(document.getElementById('user-caps-stale-badge'), null);

    const cardText = textOf(card);
    assert.match(cardText, /Spend vs default cap/i, 'header must say default cap');
    assert.match(cardText, /\$3\.20 of \$25/, 'spend cell must format integerValue cap as "$3.20 of $25"');
    assert.match(cardText, /alice@dot\.state\.gov/);
    assert.ok(!cardText.includes('prior@dot.state.gov'), 'previous-month row must be excluded');
    assert.match(document.getElementById('user-caps-mtd-badge').textContent, /\$3\.20 MTD/);
    assert.ok(!document.getElementById('user-caps-mtd-badge').textContent.includes('capped'), 'prior-month capped row must not enter MTD total');

    const tbody = collect(card, (n) => n.tagName === 'TBODY')[0];
    assert.ok(!/enforced/i.test(textOf(tbody)), 'must not render per-user enforced badge');

    const projLine = document.getElementById('kpi-project-cap-val');
    const ucLine = document.getElementById('kpi-user-caps-line');
    assert.ok(projLine && ucLine, 'project cap status and user caps must be separate lines');
    assert.match(ucLine.textContent, /metering only - nobody is blocked/i);
    assert.ok(!/protected/i.test(ucLine.textContent), 'must never word monitor mode as protection');

    // Reseller / permission-needed pointer button on Spend Caps card
    const ptrBtn = document.getElementById('btn-reseller-user-spend-caps');
    assert.ok(ptrBtn, 'Spend Caps card should point to /ob-admin-user-spend-caps on permission-denied');
    ptrBtn.click();
    await flushMicrotasks();
    assert.ok(dispatchedPrompts.some((p) => p.includes('/ob-admin-user-spend-caps')));
  });

  it('enforce mode shows "Blocking is on" once and no per-user enforced badge', async () => {
    const payload = makeDashboardPayload({
      currentMonth: nowMonth,
      userCaps: {
        available: true,
        status: 'configured',
        currentMonth: nowMonth,
        mode: 'enforce',
        monthlyCapUsd: 25,
        updatedAt: freshIso,
        stale: false,
        serviceStatusAvailable: true,
        rows: [
          { user: 'bob@dot.state.gov', month: nowMonth, usd: 26.1, wtu: 120000, tokens: 900000, calls: 30, state: 'capped', updatedAt: freshIso },
        ],
      },
    });
    const { document, body } = await mountOrbitAdminTokenomics(payload);
    const badge = document.getElementById('user-caps-mode-badge');
    assert.ok(badge);
    assert.equal(badge.textContent, 'Blocking is on');
    assert.match(document.getElementById('kpi-user-caps-line').textContent, /blocking is on/i);
    const tbody = collect(document.getElementById('user-caps-leaderboard'), (n) => n.tagName === 'TBODY')[0];
    assert.ok(!/enforced/i.test(textOf(tbody)));
    assert.equal(collect(body, (n) => n.id === 'user-caps-mode-badge').length, 1);
  });

  it('missing status/service doc (404) shows mode unknown', async () => {
    const missingStatus = parseUserCapsStatusDoc({ ok: false, status: 404, error: 'HTTP 404' });
    const payload = makeDashboardPayload({
      currentMonth: nowMonth,
      userCaps: {
        available: true,
        status: 'configured',
        currentMonth: nowMonth,
        mode: missingStatus.mode,
        monthlyCapUsd: missingStatus.monthlyCapUsd,
        updatedAt: '',
        stale: false,
        serviceStatusAvailable: false,
        rows: [
          { user: 'carol@dot.state.gov', month: nowMonth, usd: 4.5, wtu: 10000, tokens: 80000, calls: 4, state: 'ok', updatedAt: freshIso },
        ],
      },
    });
    const { document } = await mountOrbitAdminTokenomics(payload);
    assert.equal(document.getElementById('user-caps-mode-badge').textContent, 'Mode unknown');
    assert.match(textOf(document.getElementById('user-caps-leaderboard')), /\$4\.50 \(default cap unknown\)/);
  });

  it('stale updatedAt (>15 minutes) shows "Service not reporting"', async () => {
    const payload = makeDashboardPayload({
      currentMonth: nowMonth,
      userCaps: {
        available: true,
        status: 'configured',
        currentMonth: nowMonth,
        mode: 'enforce',
        monthlyCapUsd: 25,
        updatedAt: staleIso,
        stale: true,
        serviceStatusAvailable: true,
        rows: [],
      },
    });
    const { document } = await mountOrbitAdminTokenomics(payload);
    const staleBadge = document.getElementById('user-caps-stale-badge');
    assert.ok(staleBadge, 'stale badge should appear when updatedAt > 15 min old');
    assert.match(staleBadge.textContent, /service not reporting/i);
    assert.match(document.getElementById('kpi-user-caps-line').textContent, /service not reporting/i);
  });

  it('404 or permission error on usage read shows setup pill and zero error banners', async () => {
    const payload = makeDashboardPayload({
      currentMonth: nowMonth,
      spendCaps: { available: false, status: 'no-billing', aiPlatformCap: null, cloudRunCap: null, projectBudgets: [] },
      userCaps: {
        available: false,
        status: 'not-set-up',
        currentMonth: nowMonth,
        mode: 'unknown',
        monthlyCapUsd: null,
        updatedAt: '',
        stale: false,
        serviceStatusAvailable: false,
        rows: [],
      },
    });
    const { document, body } = await mountOrbitAdminTokenomics(payload);
    const setupCard = document.getElementById('user-caps-setup-pill');
    assert.ok(setupCard, 'setup pill card should render when user caps are not configured');
    assert.match(textOf(setupCard), /Setup: User Caps/);
    assert.equal(collect(body, (n) => n.classList.contains('hub-notice-err')).length, 0, 'must never show an error banner on 404/403');
  });

  it('setup prompt keeps project monthly spend cap guidance and adds reseller /ob-admin-user-spend-caps branch', async () => {
    const payload = makeDashboardPayload({
      currentMonth: nowMonth,
      spendCaps: { available: false, status: 'permission-denied', aiPlatformCap: null, cloudRunCap: null, projectBudgets: [] },
    });
    const { body, dispatchedPrompts } = await mountOrbitAdminTokenomics(payload);
    const setupBtn = collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'setup-tokenomics-telemetry')[0];
    assert.ok(setupBtn, 'setup-tokenomics-telemetry button should exist');
    setupBtn.click();
    await flushMicrotasks();
    assert.equal(dispatchedPrompts.length, 1);
    const prompt = dispatchedPrompts[0];
    assert.match(prompt, /Project monthly spend limit/i);
    assert.match(prompt, /billingbudgets\.googleapis\.com/);
    assert.match(prompt, /reseller or channel-billed/i);
    assert.match(prompt, /\/ob-admin-user-spend-caps/);
    assert.ok(!/zero[- ]pii|hard[- ]?(spend )?cap/i.test(prompt), 'setup prompt must follow wording rules');
  });

  it('shows both log-based per-user table and User Caps table when both sources have rows', async () => {
    const payload = makeDashboardPayload({
      currentMonth: nowMonth,
      baicUsers: [
        {
          user: 'alice@dot.state.gov',
          provider: 'Google',
          isThirdParty: false,
          topModel: 'gemini-3.8-flash',
          models: ['gemini-3.8-flash'],
          calls: 9,
          sessions: 2,
          inputTokens: 100000,
          cachedTokens: 60000,
          cacheHitPct: 60,
          outputTokens: 20000,
          thoughtsTokens: 0,
          totalTokens: 120000,
          wtu: 15000,
          estPaygUsd: 3.2,
          quotaTypes: ['REGULAR_QUOTA'],
        },
      ],
      userCaps: {
        available: true,
        status: 'configured',
        currentMonth: nowMonth,
        mode: 'enforce',
        monthlyCapUsd: 25,
        updatedAt: freshIso,
        stale: false,
        serviceStatusAvailable: true,
        rows: [
          { user: 'alice@dot.state.gov', month: nowMonth, usd: 3.2, wtu: 15000, tokens: 120000, calls: 9, state: 'ok', updatedAt: freshIso },
        ],
      },
    });
    const { document, body } = await mountOrbitAdminTokenomics(payload);
    assert.ok(document.getElementById('user-caps-leaderboard'), 'User Caps card should render alongside log-based table');
    assert.match(textOf(body), /Per-User Token, WTU & Est\. PayGo Cost/);
    assert.match(textOf(document.getElementById('user-caps-leaderboard')), /\$3\.20 of \$25/);
  });

  it('renders live ratev2 Org Pooled WTU % & floating 7-day reset clock in Tokenomics and Dashboards -> Usage & Spend, plus v1.5.3 cycle-scoped reset & weekly/3P columns', async () => {
    const nowMs = Date.parse('2026-12-17T21:00:00Z');
    const expiredStart = Math.floor(Date.parse('2026-12-09T20:00:00Z') / 1000);
    const activeStart = Math.floor(Date.parse('2026-12-14T16:37:14Z') / 1000);
    const parsedQuota = parseRatev2PooledQuota(
      [
        {
          tierId: 'enterprise_plus',
          tierLabel: 'Enterprise Plus',
          usageRes: {
            ok: true,
            status: 200,
            data: {
              timeSeries: [
                {
                  metric: { labels: { window_size: '7d', window_start_time: String(expiredStart), regional_location: 'global', limit_name: 'AgenticWtuTierEnterprisePlusPPWeeklyRegional' } },
                  points: [{ interval: { endTime: '2026-12-16T20:00:00Z' }, value: { int64Value: '9999999' } }],
                },
                {
                  metric: { labels: { window_size: '7d', window_start_time: String(activeStart), regional_location: 'global', limit_name: 'AgenticWtuTierEnterprisePlusPPWeeklyRegional' } },
                  points: [{ interval: { endTime: '2026-12-17T21:00:00Z' }, value: { int64Value: '15000000' } }],
                },
                {
                  metric: { labels: { window_size: '7d', window_start_time: String(activeStart + 1), regional_location: 'global', limit_name: 'AgenticWtuTierEnterprisePlusPPWeeklyRegional' } },
                  points: [{ interval: { endTime: '2026-12-17T21:00:00Z' }, value: { int64Value: '500000' } }],
                },
              ],
            },
          },
          limitRes: {
            ok: true,
            status: 200,
            data: {
              timeSeries: [
                {
                  metric: { labels: { window_size: '7d', regional_location: 'global', limit_name: 'AgenticWtuTierEnterprisePlusPPWeeklyRegional' } },
                  points: [{ interval: { endTime: '2026-12-14T20:00:00Z' }, value: { int64Value: '75000000' } }],
                },
              ],
            },
          },
        },
        {
          tierId: 'enterprise_standard',
          tierLabel: 'Enterprise Standard',
          usageRes: { ok: true, status: 200, data: { timeSeries: [] } },
          limitRes: {
            ok: true,
            status: 200,
            data: {
              timeSeries: [
                {
                  metric: { labels: { window_size: '7d', regional_location: 'global', limit_name: 'AgenticWtuTierEnterpriseStandardPPWeeklyRegional' } },
                  points: [{ interval: { endTime: '2026-12-14T20:00:00Z' }, value: { int64Value: '10000000' } }],
                },
              ],
            },
          },
        },
      ],
      nowMs
    );
    assert.equal(parsedQuota.available, true);
    assert.equal(parsedQuota.tiers.length, 2);
    assert.equal(parsedQuota.tiers[0].netUsage, 15500000);
    assert.equal(parsedQuota.tiers[0].limit, 75000000);
    assert.equal(parsedQuota.tiers[0].utilizationPct, 20.67);
    assert.equal(parsedQuota.tiers[0].windowResetAt, '2026-12-21T16:37:14.000Z');
    assert.equal(parsedQuota.tiers[1].windowState, 'idle');
    assert.equal(parsedQuota.tiers[1].limit, 10000000);

    // Also verify PT billing month formatter & v1.5.3 Firestore field decoding
    assert.equal(formatBillingMonthTz(Date.parse('2027-01-01T07:59:59Z'), 'America/Los_Angeles'), '2026-12');
    assert.equal(formatBillingMonthTz(Date.parse('2027-01-01T08:00:00Z'), 'America/Los_Angeles'), '2027-01');
    const parsedRows = parseUserCapsDocuments(
      {
        ok: true,
        status: 200,
        data: {
          documents: [
            {
              name: `projects/p/databases/agy-spend-caps/documents/usage/${nowMonth}_dana@dot.state.gov`,
              fields: {
                user: { stringValue: 'dana@dot.state.gov' },
                month: { stringValue: nowMonth },
                usd: { doubleValue: 26.4 },
                inQuotaUsd: { doubleValue: 18.0 },
                overageUsd: { doubleValue: 8.4 },
                thirdPartyUsd: { doubleValue: 8.4 },
                weeklyInQuotaUsd: { doubleValue: 18.0 },
                weekKey: { stringValue: 'w_20261214' },
                resetOffsetMonthlyUsd: { doubleValue: 26.4 },
                resetOffsetMonth: { stringValue: nowMonth },
                state: { stringValue: 'ok' },
                updatedAt: { timestampValue: freshIso },
              },
            },
            {
              name: `projects/p/databases/agy-spend-caps/documents/usage/${nowMonth}_erin@dot.state.gov`,
              fields: {
                user: { stringValue: 'erin@dot.state.gov' },
                month: { stringValue: nowMonth },
                usd: { doubleValue: 12.0 },
                inQuotaUsd: { doubleValue: 12.0 },
                weeklyInQuotaUsd: { doubleValue: 12.0 },
                weekKey: { stringValue: 'w_20261214' },
                resetOffsetMonthlyUsd: { doubleValue: 10.0 },
                resetOffsetMonth: { stringValue: '2025-11' }, // stale prior-month offset MUST be ignored
                state: { stringValue: 'capped' },
                capReason: { stringValue: 'weekly' },
                updatedAt: { timestampValue: freshIso },
              },
            },
          ],
        },
      },
      nowMonth,
      'w_20261214'
    );
    assert.equal(parsedRows.length, 2);
    assert.equal(parsedRows[0].effectiveMonthlyUsd, 0);
    assert.equal(parsedRows[0].resetOffsetMonthlyUsd, 26.4);
    assert.equal(parsedRows[0].thirdPartyUsd, 8.4);
    assert.equal(parsedRows[1].effectiveMonthlyUsd, 12);
    assert.equal(parsedRows[1].resetOffsetMonthlyUsd, 0);
    assert.equal(parsedRows[1].capReason, 'weekly');

    const payload = makeDashboardPayload({
      currentMonth: nowMonth,
      pooledQuota: parsedQuota,
      userCaps: {
        available: true,
        status: 'configured',
        currentMonth: nowMonth,
        billingTimezone: 'America/Los_Angeles',
        mode: 'enforce',
        monthlyCapUsd: 25,
        weeklyQuotaCapUsd: 10,
        updatedAt: freshIso,
        stale: false,
        serviceStatusAvailable: true,
        rows: parsedRows,
      },
    });

    const { document, body } = await mountOrbitAdminTokenomics(payload);
    const tokQuotaCard = document.getElementById('pooled-quota-tokenomics-card');
    assert.ok(tokQuotaCard, 'Pooled WTU Quota card should render in Tokenomics');
    const tokQuotaTxt = textOf(tokQuotaCard);
    assert.match(tokQuotaTxt, /Org Pooled WTU Quota & Floating 7-Day Reset Clock/i);
    assert.match(tokQuotaTxt, /Enterprise Plus/);
    assert.match(tokQuotaTxt, /20\.7% used/);
    assert.match(tokQuotaTxt, /Floating 7d window resets in/i);

    const ucText = textOf(document.getElementById('user-caps-leaderboard'));
    assert.match(ucText, /America\/Los_Angeles/);
    assert.match(ucText, /Weekly pool cap \$10/);
    assert.match(ucText, /\$0\.00 of \$25/);
    assert.match(ucText, /Hist: \$26\.40 · Reset -\$26\.40/);
    assert.match(ucText, /3P \$8\.40/);
    assert.match(ucText, /weekly/);

    // Switch to Dashboards -> Usage & Spend and confirm ratev2 panel renders there too!
    const dashNav = document.querySelectorAll('.nav-pill').find((b) => b.getAttribute('data-tab') === 'dashboards');
    dashNav.click();
    await flushMicrotasks();
    const spendChip = collect(body, (n) => n.tagName === 'BUTTON' && n.textContent.includes('Usage & Spend'))[0];
    assert.ok(spendChip, 'Usage & Spend sub-tab chip should exist');
    spendChip.click();
    await flushMicrotasks();
    const spendQuotaPanel = document.getElementById('pooled-quota-spend-panel');
    assert.ok(spendQuotaPanel, 'Pooled WTU Quota panel should render in Dashboards -> Usage & Spend');
    assert.match(textOf(spendQuotaPanel), /Enterprise Plus/);
  });
});
