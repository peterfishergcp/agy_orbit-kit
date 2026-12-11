#!/usr/bin/env node
/**
 * Unit tests for Orbit Kit v1.4.1 fixes:
 *   1. sidecar_common.js: apiGet/apiPost prefer window.sidecar.fetch (sends X-Sidecar-Token),
 *      fall back to window.fetch, and parse non-JSON / non-2xx responses defensively without throwing SyntaxError.
 *   2. orbit-admin/app.js: catch (err) blocks in refreshHubOverview, refreshLiveTelemetry,
 *      refreshProjectDashboards, refreshSandboxFleet, and executeSandboxControl surface err.message + reload hint.
 *   3. hub_client.mjs: buildSandboxLogQueries separates shielded_vm_integrity (pageSize:10) from chatty
 *      orbit_auditd (pageSize:50), and parseSandboxHostAndIntegrityLogs counts only entries with
 *      earlyBootReportEvent or lateBootReportEvent (skipping blank informational entries).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  buildSandboxLogQueries,
  parseSandboxHostAndIntegrityLogs,
} from '../layer2-packs/orbit-admin/sidecars/orbit-admin/hub_client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const COMMON_JS = fs.readFileSync(path.join(REPO_ROOT, 'layer1-core', 'shared', 'sidecar_common.js'), 'utf-8');
const ADMIN_DIR = path.join(REPO_ROOT, 'layer2-packs', 'orbit-admin', 'sidecars', 'orbit-admin');

function loadOrbitUI({ sidecarFetch = null, windowFetch = null } = {}) {
  const sandbox = {
    console,
    URL,
    URLSearchParams,
    setTimeout: () => 1,
    clearTimeout: () => {},
    document: {
      documentElement: { getAttribute: () => '', style: { setProperty: () => {} } },
      getElementById: () => null,
      createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {}, addEventListener: () => {} }),
      createTextNode: (t) => ({ textContent: String(t) }),
    },
    window: {
      location: { origin: 'https://sidecar.local', search: '', reload: () => {} },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      sidecar: sidecarFetch ? { fetch: sidecarFetch } : {},
      ...(windowFetch ? { fetch: windowFetch } : {}),
    },
    ...(windowFetch ? { fetch: windowFetch } : {}),
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(COMMON_JS, ctx);
  return sandbox.window.OrbitUI;
}

describe('sidecar_common.js apiGet / apiPost auth & defensive HTTP error parsing', () => {
  it('prefers window.sidecar.fetch over window.fetch on both GET and POST', async () => {
    const calls = [];
    let windowFetchCalled = 0;
    const ui = loadOrbitUI({
      sidecarFetch(url, opts) {
        calls.push({ url, method: opts.method, body: opts.body, boundThis: this });
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: 'OK',
          text: () => Promise.resolve(JSON.stringify({ ok: true, via: 'sidecar' })),
        });
      },
      windowFetch() {
        windowFetchCalled += 1;
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(JSON.stringify({ ok: true, via: 'window' })),
        });
      },
    });

    const g = await ui.apiGet('/api/state');
    const p = await ui.apiPost('/api/sandboxes/control', { action: 'start' });
    assert.equal(g.ok, true);
    assert.equal(g.via, 'sidecar');
    assert.equal(p.ok, true);
    assert.equal(p.via, 'sidecar');
    assert.equal(windowFetchCalled, 0, 'must not bypass window.sidecar.fetch');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].url, '/api/sandboxes/control');
  });

  it('falls back to window.fetch when window.sidecar.fetch is unavailable', async () => {
    const calls = [];
    const ui = loadOrbitUI({
      windowFetch(url, opts) {
        calls.push({ url, method: opts.method });
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(JSON.stringify({ ok: true, via: 'window' })),
        });
      },
    });

    const p = await ui.apiPost('/api/sandboxes/fleet', { projectId: 'demo-proj' });
    assert.equal(p.ok, true);
    assert.equal(p.via, 'window');
    assert.deepEqual(calls, [{ url: '/api/sandboxes/fleet', method: 'POST' }]);
  });

  it('surfaces non-JSON HTTP error bodies cleanly without throwing SyntaxError', async () => {
    const ui = loadOrbitUI({
      sidecarFetch: () =>
        Promise.resolve({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          text: () => Promise.resolve('<html><body>Missing X-Sidecar-Token</body></html>'),
        }),
    });

    const res = await ui.apiPost('/api/sandboxes/control', { action: 'stop' });
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
    assert.match(res.error, /^HTTP 403:/);
    assert.match(res.error, /Missing X-Sidecar-Token/);
  });

  it('preserves structured JSON error message on !r.ok responses and catches non-JSON 200 bodies', async () => {
    const uiJsonErr = loadOrbitUI({
      sidecarFetch: () =>
        Promise.resolve({
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
          text: () => Promise.resolve(JSON.stringify({ ok: false, error: 'Session expired: run gcloud auth login' })),
        }),
    });
    const rErr = await uiJsonErr.apiGet('/api/hub/overview');
    assert.equal(rErr.ok, false);
    assert.equal(rErr.status, 401);
    assert.equal(rErr.error, 'Session expired: run gcloud auth login');

    const uiHtml200 = loadOrbitUI({
      sidecarFetch: () =>
        Promise.resolve({
          ok: true,
          status: 200,
          statusText: 'OK',
          text: () => Promise.resolve('not-json-body'),
        }),
    });
    const rBad = await uiHtml200.apiPost('/api/project/dashboards', {});
    assert.equal(rBad.ok, false);
    assert.equal(rBad.status, 200);
    assert.equal(rBad.error, 'HTTP 200: not-json-body');
  });
});

describe('orbit-admin/app.js real error surfacing on sidecar bridge failures', () => {
  it('surfaces real HTTP/network error details + reload hint on sandbox control and fleet failures', async () => {
    const dotConfig = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'layer3-configs', 'examples', 'state-dot.agency-config.json'), 'utf-8')
    );
    const bulletin = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'bulletins', 'mwf-bulletin.json'), 'utf-8'));
    const html = fs.readFileSync(path.join(ADMIN_DIR, 'index.html'), 'utf-8');
    const wizJs = fs.readFileSync(path.join(ADMIN_DIR, 'config_wizard_ui.js'), 'utf-8');
    const appJs = fs.readFileSync(path.join(ADMIN_DIR, 'app.js'), 'utf-8');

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
        this.children = []; this.listeners = {}; this.textContent = ''; this.value = ''; this.disabled = false;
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
      click() { if (!this.disabled) for (const fn of this.listeners.click || []) fn({ target: this, preventDefault() {} }); }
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
    const suiteVersion = verMatch ? verMatch[1] : '1.4.1';
    rootEl.setAttribute('data-version', suiteVersion);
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
          fetch: (url) => {
            if (String(url).includes('/api/sandboxes/fleet')) {
              return Promise.reject(new Error('socket hang up ECONNRESET'));
            }
            const payload = {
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
            return Promise.resolve({
              ok: true,
              status: 200,
              text: () => Promise.resolve(JSON.stringify(payload)),
            });
          },
          agent: { startConversation: () => Promise.resolve({ conversationId: 'c1' }) },
          ui: { toggleConversation: () => {}, toggleAuxPane: () => {}, openExternal: () => {} },
        },
      },
    };

    const ctx = vm.createContext(sandbox);
    vm.runInContext(COMMON_JS, ctx);
    vm.runInContext(wizJs, ctx);
    vm.runInContext(appJs, ctx);
    await new Promise((r) => setImmediate(() => setImmediate(() => setImmediate(r))));

    const sbNav = doc.querySelectorAll('.nav-pill').find((b) => b.getAttribute('data-tab') === 'sandboxes');
    sbNav.click();
    await new Promise((r) => setImmediate(() => setImmediate(() => setImmediate(r))));

    const rendered = allText(doc.getElementById('view-root'));
    assert.match(rendered, /socket hang up ECONNRESET/, 'must surface real err.message instead of generic fallback');
    assert.match(rendered, /reload/i, 'must include reload hint on bridge failure');
  });
});

describe('hub_client.mjs Shielded VM integrity log separation & blank entry skipping', () => {
  it('separates shielded_vm_integrity into a dedicated pageSize:10 query out of the pageSize:50 host query', () => {
    const q = buildSandboxLogQueries('state-dot-ai-prod', '2026-12-10T00:00:00.000Z');
    assert.equal(q.hostQuery.pageSize, 50);
    assert.equal(q.hostQuery.filter.includes('shielded_vm_integrity'), false, 'shared host query must not include shielded_vm_integrity');
    assert.match(q.hostQuery.filter, /orbit_auditd/);

    assert.equal(q.integrityQuery.pageSize, 10);
    assert.equal(
      q.integrityQuery.filter,
      'logName:"shielded_vm_integrity" AND timestamp>="2026-12-10T00:00:00.000Z"'
    );
  });

  it('keeps Shielded boot PASS/FAIL counts accurate despite 50 chatty auditd entries and skips blank informational entries', () => {
    const auditEntries = Array.from({ length: 50 }, (_, i) => ({
      logName: 'projects/state-dot-ai-prod/logs/orbit_auditd',
      insertId: `audit-${i}`,
      timestamp: `2026-12-11T15:${String(59 - Math.floor(i / 2)).padStart(2, '0')}:${String((59 - i) % 60).padStart(2, '0')}Z`,
      severity: 'INFO',
      resource: { labels: { instance_id: '1001' } },
      textPayload: `type=SYSCALL msg=audit(1700000000.${i}) proctitle=6c73002d6c`,
    }));

    const integrityEntries = [
      // Valid early+late PASS
      {
        logName: 'projects/state-dot-ai-prod/logs/compute.googleapis.com%2Fshielded_vm_integrity',
        insertId: 'int-1',
        timestamp: '2026-12-11T10:00:00Z',
        severity: 'NOTICE',
        resource: { labels: { instance_id: '1001' } },
        jsonPayload: {
          earlyBootReportEvent: { policyEvaluationPassed: true },
          lateBootReportEvent: { policyEvaluationPassed: true },
        },
      },
      // Valid early-only PASS
      {
        logName: 'projects/state-dot-ai-prod/logs/compute.googleapis.com%2Fshielded_vm_integrity',
        insertId: 'int-2',
        timestamp: '2026-12-11T09:00:00Z',
        severity: 'NOTICE',
        resource: { labels: { instance_id: '1001' } },
        jsonPayload: {
          earlyBootReportEvent: { policyEvaluationPassed: true },
        },
      },
      // Valid late FAIL
      {
        logName: 'projects/state-dot-ai-prod/logs/compute.googleapis.com%2Fshielded_vm_integrity',
        insertId: 'int-3',
        timestamp: '2026-12-11T08:00:00Z',
        severity: 'ERROR',
        resource: { labels: { instance_id: '1001' } },
        jsonPayload: {
          lateBootReportEvent: { policyEvaluationPassed: false },
        },
      },
      // Blank informational entry with NEITHER earlyBootReportEvent nor lateBootReportEvent -> MUST BE SKIPPED
      {
        logName: 'projects/state-dot-ai-prod/logs/compute.googleapis.com%2Fshielded_vm_integrity',
        insertId: 'int-blank',
        timestamp: '2026-12-11T07:00:00Z',
        severity: 'INFO',
        resource: { labels: { instance_id: '1001' } },
        jsonPayload: {
          message: 'Shielded VM integrity monitoring enabled',
        },
      },
    ];

    const parsed = parseSandboxHostAndIntegrityLogs(
      { ok: true, data: { entries: auditEntries } },
      { ok: true, data: { entries: integrityEntries } }
    );

    assert.equal(parsed.integrityPassCount, 2, 'must count exactly 2 PASS boot attestation reports');
    assert.equal(parsed.integrityFailCount, 1, 'must count exactly 1 FAIL boot attestation report');
    assert.equal(parsed.auditEvents.length, 53, '50 auditd + 3 real integrity reports (1 blank informational skipped)');
    const intEvents = parsed.auditEvents.filter((e) => e.stream === 'integrity');
    assert.equal(intEvents.length, 3);
    assert.match(intEvents[0].message, /early=PASS, late=PASS/);
    assert.match(intEvents[1].message, /early=PASS/);
    assert.match(intEvents[2].message, /late=FAIL/);
  });
});
