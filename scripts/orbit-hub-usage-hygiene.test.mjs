#!/usr/bin/env node
/**
 * Unit & DOM tests for Orbit Hub 'Usage & Hygiene' (TokenEconomics) tab:
 *   1. Local transcript.jsonl scanning (5h window, prompt cache hit %, delegations, >150K heavy threads,
 *      explicit 'Local Transcript Estimate (not official billing)' label, zero BigQuery/tmp).
 *   2. Authoritative spendCapStatusUrl validation (rejects http/metadata/loopback) + >=80% amber & 100% red parsing + fail-open.
 *   3. Orbit Hub DOM rendering in Node VM: clean header (no running token counter), KPI cards, heavy thread /compact & Orchestrator tips,
 *      official quota reminder ('Model Selector -> View Usage'), and amber/red authoritative spend-cap banners.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  fetchAuthoritativeSpendCapStatus,
  scanLocalTranscripts,
} from '../layer1-core/orbit-hub/sidecars/orbit-hub/usage_hygiene.mjs';
import { sanitizeAgencyConfig } from '../layer1-core/shared/agency_config_loader.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function writeTranscript(rootDir, convId, steps) {
  const dir = path.join(rootDir, convId, '.system_generated', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  const lines = steps.map((s) => JSON.stringify(s)).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'transcript.jsonl'), lines, 'utf-8');
}

test('scanLocalTranscripts computes 5h window, cache hit %, delegations, heavy >150K threads, and non-billing label', async () => {
  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-hub-brain-'));
  try {
    const nowMs = Date.parse('2026-12-11T16:00:00Z');
    const twoHoursAgo = new Date(nowMs - 2 * 3600 * 1000).toISOString();
    const twoDaysAgo = new Date(nowMs - 48 * 3600 * 1000).toISOString();

    writeTranscript(tmpBrain, 'conv-heavy-1111', [
      { type: 'USER_INPUT', created_at: twoHoursAgo, content: 'Audit our 200-page grant guidance packet' },
      {
        type: 'PLANNER_RESPONSE',
        created_at: twoHoursAgo,
        input_tokens: 40000,
        cache_read_tokens: 140000,
        output_tokens: 4000,
        tool_calls: [{ name: 'invoke_subagent' }, { name: 'invoke_subagent' }],
      },
    ]);

    writeTranscript(tmpBrain, 'conv-light-2222', [
      { type: 'USER_INPUT', created_at: twoDaysAgo, content: 'Quick status summary' },
      {
        type: 'PLANNER_RESPONSE',
        created_at: twoDaysAgo,
        input_tokens: 5000,
        cache_read_tokens: 15000,
        output_tokens: 1000,
        tool_calls: [{ name: 'swarm' }],
      },
    ]);

    const res = await scanLocalTranscripts({ brainDirs: [tmpBrain], nowMs });
    assert.equal(res.conversationsScanned, 2);
    assert.equal(res.estimateLabel, 'Local Transcript Estimate (not official billing)');
    assert.equal(res.windows.last5h.totalTokens, 184000);
    assert.equal(res.windows.last5h.delegations, 2);
    assert.equal(res.windows.last5h.cacheHitPct, 77.8);
    assert.equal(res.windows.last7d.delegations, 3);
    assert.equal(res.windows.last7d.totalTokens, 205000);
    assert.equal(res.heavyThreads.length, 1);
    assert.equal(res.heavyThreads[0].convId, 'conv-heavy-1111');
    assert.equal(res.heavyThreads[0].peakContextTokens, 180000);
  } finally {
    fs.rmSync(tmpBrain, { recursive: true, force: true });
  }
});

test('fetchAuthoritativeSpendCapStatus & agency_config_loader validate https non-private URLs and parse 80%/100% severities', async () => {
  // Sanitizer accepts valid https spendCapStatusUrl and strips unsafe ones
  const okCfg = sanitizeAgencyConfig({
    schemaVersion: '1.0',
    guardrails: { spendCapStatusUrl: 'https://spend-cap.agency.example.gov/me' },
  });
  assert.equal(okCfg.guardrails.spendCapStatusUrl, 'https://spend-cap.agency.example.gov/me');

  for (const bad of [
    'http://spend-cap.agency.example.gov/me',
    'https://169.254.169.254/computeMetadata/v1/',
    'https://metadata.google.internal/me',
    'https://127.0.0.1/me',
    'https://10.0.0.5/me',
  ]) {
    const badCfg = sanitizeAgencyConfig({ schemaVersion: '1.0', guardrails: { spendCapStatusUrl: bad } });
    assert.equal(badCfg.guardrails.spendCapStatusUrl, '', `expected sanitized empty for ${bad}`);
    const badFetch = await fetchAuthoritativeSpendCapStatus(bad);
    assert.equal(badFetch.available, false);
  }

  // Warning (>=80%)
  const warnRes = await fetchAuthoritativeSpendCapStatus('https://spend-cap.agency.example.gov/me', {
    httpsGet: async () => Buffer.from(JSON.stringify({ user: 'a@x.gov', month: '2026-12', usd: 21.5, capUsd: 25, percent: 86, state: 'ok', mode: 'enforce', itContactEmail: 'it@x.gov' })),
  });
  assert.equal(warnRes.available, true);
  assert.equal(warnRes.severity, 'warning');
  assert.equal(warnRes.percent, 86);

  // Capped (100%)
  const capRes = await fetchAuthoritativeSpendCapStatus('https://spend-cap.agency.example.gov/me', {
    httpsGet: async () => Buffer.from(JSON.stringify({ user: 'a@x.gov', month: '2026-12', usd: 25.4, capUsd: 25, percent: 101.6, state: 'capped', mode: 'enforce', itContactEmail: 'it@x.gov' })),
  });
  assert.equal(capRes.available, true);
  assert.equal(capRes.severity, 'capped');

  // Fail-open on fetch error
  const errRes = await fetchAuthoritativeSpendCapStatus('https://spend-cap.agency.example.gov/me', {
    httpsGet: async () => { throw new Error('network unreachable'); },
  });
  assert.equal(errRes.configured, true);
  assert.equal(errRes.available, false);
});

function createHubDomHarness(usagePayload) {
  const hubDir = path.join(REPO_ROOT, 'layer1-core', 'orbit-hub', 'sidecars', 'orbit-hub');
  const html = fs.readFileSync(path.join(hubDir, 'index.html'), 'utf-8');
  const commonJs = fs.readFileSync(path.join(REPO_ROOT, 'layer1-core', 'shared', 'sidecar_common.js'), 'utf-8');
  const appJs = fs.readFileSync(path.join(hubDir, 'app.js'), 'utf-8');

  // Verify topbar header has NO running token counter
  const headerBlock = html.match(/<header[\s\S]*?<\/header>/i)?.[0] || '';
  assert.equal(/token/i.test(headerBlock), false, 'header bar must NOT contain a running token counter');

  class FakeClassList {
    constructor(node) { this.node = node; this.set = new Set(); }
    syncFrom(str) { this.set = new Set(String(str || '').split(/\s+/).filter(Boolean)); }
    add(...cls) { cls.forEach((c) => this.set.add(c)); this.node._className = [...this.set].join(' '); }
    remove(...cls) { cls.forEach((c) => this.set.delete(c)); this.node._className = [...this.set].join(' '); }
    toggle(c, force) { const on = force === undefined ? !this.set.has(c) : Boolean(force); if (on) this.add(c); else this.remove(c); return on; }
    contains(c) { return this.set.has(c); }
  }
  class FakeNode {
    constructor(tag) {
      this.tagName = String(tag || 'DIV').toUpperCase();
      this.id = ''; this.attrs = {}; this.dataset = {}; this._className = '';
      this.classList = new FakeClassList(this);
      this.style = { _props: {}, setProperty(k, v) { this._props[k] = String(v); } };
      this.children = []; this.listeners = {}; this.textContent = ''; this.value = '';
    }
    get className() { return this._className; }
    set className(v) { this._className = String(v || ''); this.classList.syncFrom(this._className); }
    setAttribute(k, v) {
      const s = String(v); this.attrs[k] = s;
      if (k === 'id') this.id = s;
      if (k === 'class') this.className = s;
      if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = s;
    }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    appendChild(ch) { if (ch) this.children.push(ch); return ch; }
    replaceChildren(...items) { this.children = []; items.forEach((i) => this.appendChild(i)); }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    click() { for (const fn of this.listeners.click || []) fn({ target: this, preventDefault() {} }); }
  }
  const collect = (root, pred, acc = []) => {
    if (pred(root)) acc.push(root);
    for (const c of root.children || []) collect(c, pred, acc);
    return acc;
  };
  const allText = (root) => {
    let s = root.textContent || '';
    for (const c of root.children || []) s += ' ' + allText(c);
    return s;
  };

  const rootEl = new FakeNode('html');
  const verMatch = html.match(/data-version=["']([^"']+)["']/);
  rootEl.setAttribute('data-version', verMatch ? verMatch[1] : '1.4.1');
  const body = new FakeNode('body');
  rootEl.appendChild(body);
  const byId = new Map();
  const tagRe = /<(button|div|h1|p|span|main|select)\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const n = new FakeNode(m[1]);
    for (const am of m[2].matchAll(/([a-z0-9-]+)=["']([^"']*)["']/gi)) n.setAttribute(am[1], am[2]);
    if (n.id) byId.set(n.id, n);
    body.appendChild(n);
  }

  const promptsDispatched = [];
  const doc = {
    documentElement: rootEl,
    body,
    createElement: (t) => new FakeNode(t),
    createTextNode: (t) => { const n = new FakeNode('#text'); n.textContent = String(t); return n; },
    getElementById: (id) => byId.get(id) || collect(body, (x) => x.id === id)[0] || null,
    querySelectorAll: (sel) => (sel.startsWith('.') ? collect(body, (x) => x.classList.contains(sel.slice(1))) : []),
  };
  const sandbox = {
    console, URL, URLSearchParams, setTimeout: () => 1, clearTimeout: () => {},
    document: doc,
    window: {
      location: { origin: 'https://sidecar.local', search: '?entrypoint=sidebar', reload: () => {} },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      sidecar: {
        agent: { startConversation: (p) => { promptsDispatched.push(String(p || '')); return Promise.resolve({ conversationId: 'c1' }); } },
        ui: { toggleConversation: () => {}, toggleAuxPane: () => {}, openExternal: () => {} },
      },
    },
    fetch: (url) => {
      const payload = String(url).includes('/api/usage/hygiene')
        ? usagePayload
        : {
            ok: true,
            suiteVersion: rootEl.getAttribute('data-version'),
            agency: { config: { org: { displayName: 'State DOT', shortPrefix: 'StateDOT', supportContact: 'it@dot.gov' }, brand: { primaryHex: '#053254', goldHex: '#D5A245', rustHex: '#C1452C', surfaceHex: '#F4F6F8' }, bulletins: { enabled: false }, guardrails: {} }, source: 'user-config' },
            bulletin: { feed: { items: [] }, source: 'bundled' },
            actionItems: [], openCount: 0, initiatives: [], contacts: [], skillCount: 57, skillsList: [], checklist: { completed: [], dismissed: false },
          };
      return {
        then(cb) {
          return Promise.resolve(
            cb({
              ok: true,
              status: 200,
              statusText: 'OK',
              text: () => Promise.resolve(JSON.stringify(payload)),
              json: () => ({ then(c2) { return Promise.resolve(c2(payload)); } }),
            })
          );
        },
      };
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(commonJs, ctx);
  vm.runInContext(appJs, ctx);

  return { doc, body, collect, allText, promptsDispatched };
}

const flush = () => new Promise((r) => setImmediate(() => setImmediate(() => setImmediate(r))));

test('Orbit Hub Usage & Hygiene tab renders KPIs, heavy-thread /compact & Orchestrator CTAs, and amber/red spend-cap banners', async () => {
  const baseUsage = {
    generatedAt: '2026-12-11T16:00:00Z',
    conversationsScanned: 4,
    heavyThresholdTokens: 150000,
    estimateLabel: 'Local Transcript Estimate (not official billing)',
    windows: {
      last5h: { turns: 8, delegations: 3, inputTokens: 40000, cacheReadTokens: 160000, outputTokens: 5000, totalTokens: 205000, estimatedUsd: 0.06, cacheHitPct: 80.0 },
      last7d: { turns: 22, delegations: 7, inputTokens: 100000, cacheReadTokens: 400000, outputTokens: 15000, totalTokens: 515000, estimatedUsd: 0.16, cacheHitPct: 80.0 },
      allTime: { turns: 22, delegations: 7, inputTokens: 100000, cacheReadTokens: 400000, outputTokens: 15000, totalTokens: 515000, estimatedUsd: 0.16, cacheHitPct: 80.0 },
    },
    heavyThreads: [
      { convId: 'conv-heavy-1234', shortId: 'conv-hea', turns: 8, peakContextTokens: 192000, totalTokens: 205000, previewPrompt: 'Long budget audit session' },
    ],
  };

  // Case A: Amber warning at 85%
  const hWarn = createHubDomHarness({
    ok: true,
    usage: baseUsage,
    spendCap: { configured: true, available: true, month: '2026-12', usd: 21.25, capUsd: 25, percent: 85, state: 'ok', mode: 'enforce', severity: 'warning', itContactEmail: 'it@dot.gov' },
  });
  await flush();
  const usageNav = hWarn.doc.querySelectorAll('.nav-pill').find((b) => b.dataset.tab === 'usage');
  assert.ok(usageNav, 'Usage & Hygiene nav pill must exist');
  usageNav.click();
  await flush();

  const textWarn = hWarn.allText(hWarn.doc.getElementById('view-root'));
  assert.match(textWarn, /Approaching monthly spend cap \(85% of \$25\.00\)/);
  assert.match(textWarn, /205\.0K tok/);
  assert.match(textWarn, /80%/);
  assert.match(textWarn, /3 \(5h\)/);
  assert.match(textWarn, /Local Transcript Estimate \(not official billing\)/);
  assert.match(textWarn, /Model Selector -> View Usage/);
  assert.match(textWarn, /Peak 192\.0K ctx/);

  const compactBtn = hWarn.collect(hWarn.body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'usage-compact-conv-hea')[0];
  assert.ok(compactBtn, 'Heavy thread /compact button must render');
  compactBtn.click();
  assert.ok(hWarn.promptsDispatched.some((p) => p.includes('/compact')));

  const orchBtn = hWarn.collect(hWarn.body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'usage-orch-conv-hea')[0];
  assert.ok(orchBtn, 'Heavy thread Orchestrator Tip button must render');
  orchBtn.click();
  assert.ok(hWarn.promptsDispatched.some((p) => p.includes('/ob-orchestrator-guide')));

  // Case B: Red banner at 100% capped
  const hCap = createHubDomHarness({
    ok: true,
    usage: baseUsage,
    spendCap: { configured: true, available: true, month: '2026-12', usd: 25.8, capUsd: 25, percent: 103.2, state: 'capped', mode: 'enforce', severity: 'capped', itContactEmail: 'it@dot.gov' },
  });
  await flush();
  hCap.doc.querySelectorAll('.nav-pill').find((b) => b.dataset.tab === 'usage').click();
  await flush();
  const textCap = hCap.allText(hCap.doc.getElementById('view-root'));
  assert.match(textCap, /Monthly cap reached - contact IT/);
});
