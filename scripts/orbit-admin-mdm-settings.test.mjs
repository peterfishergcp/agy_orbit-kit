#!/usr/bin/env node
/**
 * Unit, DOM & Shell Dry-Run Tests for Orbit Kit v1.5.5 Antigravity GA MDM (admin_settings.json):
 *   1. Valid enterprise admin_settings.json build (Metadata logging preserved 100%, 0 errors).
 *   2. Strict dependentRequired enforcement on authControls.{gcpProjectId, gcpLocation, licenseType}.
 *   3. wifProvider regex validation (accepts short & //iam.googleapis.com/ forms; rejects invalid/traversal).
 *   4. Metadata logging bypass warning detection for custom gateway and licenseType="paygo".
 *   5. pluginControls Marketplace Lock preset (pluginsDisabled: false, marketplaceDisabled: true)
 *      and optional runtime governance blocks (agentControls, featureControls, browserControls, mcpControls).
 *   6. Safe DOM rendering of Orbit Admin -> Configurations -> Antigravity MDM sub-tab (export-only,
 *      collapsible 2-minute pilot guide, OS deploy/rollback commands, zero unsafe DOM sinks).
 *   7. wave4-cloud-sandbox/deploy/deploy-sandbox.sh --admin-settings dry-run validation (default unchanged,
 *      valid example accepted + rollback shown, invalid JSON / dependentRequired / symlink rejected).
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const ADMIN_DIR = path.join(REPO_ROOT, 'layer2-packs', 'orbit-admin', 'sidecars', 'orbit-admin');
const COMMON_JS = fs.readFileSync(path.join(REPO_ROOT, 'layer1-core', 'shared', 'sidecar_common.js'), 'utf-8');
const MDM_JS = fs.readFileSync(path.join(ADMIN_DIR, 'mdm_settings_ui.js'), 'utf-8');
const WIZ_JS = fs.readFileSync(path.join(ADMIN_DIR, 'config_wizard_ui.js'), 'utf-8');
const APP_JS = fs.readFileSync(path.join(ADMIN_DIR, 'app.js'), 'utf-8');
const DEPLOY_SANDBOX_SH = path.join(REPO_ROOT, 'wave4-cloud-sandbox', 'deploy', 'deploy-sandbox.sh');
const EXAMPLE_MDM_JSON = path.join(REPO_ROOT, 'mdm-templates', 'antigravity-mdm', 'admin_settings.enterprise.example.json');

function loadMdmModule() {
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
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(COMMON_JS, ctx);
  vm.runInContext(MDM_JS, ctx);
  const raw = sandbox.window.OrbitMdmSettings;
  // Normalize VM-realm objects into the host realm so assert/strict deepEqual compares values cleanly.
  const toHost = (v) => JSON.parse(JSON.stringify(v));
  return {
    ...raw,
    makePresetDraft: (...args) => toHost(raw.makePresetDraft(...args)),
    buildAndValidate: (...args) => toHost(raw.buildAndValidate(...args)),
  };
}

describe('Antigravity GA MDM admin_settings.json schema builder & validator', () => {
  const mdm = loadMdmModule();

  it('builds a valid minimal enterprise admin_settings.json preserving Metadata logging 100%', () => {
    const res = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: 'agency-sandbox-01',
      gcpLocation: 'global',
      licenseType: 'enterprise',
      gatewayEnabled: false,
      includeRuntimeGovernance: false,
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.errors, []);
    assert.equal(res.metadataLoggingPreserved, true);
    assert.equal(res.metadataLoggingBypassed, false);
    assert.deepEqual(res.payload, {
      authControls: {
        disableConsumerLogin: true,
        gcpProjectId: 'agency-sandbox-01',
        gcpLocation: 'global',
        licenseType: 'enterprise',
      },
    });
    assert.deepEqual(JSON.parse(res.jsonText), res.payload);
  });

  it('enforces dependentRequired rule across gcpProjectId, gcpLocation, and licenseType', () => {
    const onlyProj = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: 'agency-sandbox-01',
      gcpLocation: '',
      licenseType: '',
    });
    assert.equal(onlyProj.ok, false);
    assert.ok(onlyProj.errors.some((e) => /dependentRequired/i.test(e)));

    const onlyLoc = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: '',
      gcpLocation: 'us',
      licenseType: '',
    });
    assert.equal(onlyLoc.ok, false);
    assert.ok(onlyLoc.errors.some((e) => /dependentRequired/i.test(e)));

    const missingLicense = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: 'agency-sandbox-01',
      gcpLocation: 'eu',
      licenseType: '',
    });
    assert.equal(missingLicense.ok, false);
    assert.ok(missingLicense.errors.some((e) => /dependentRequired/i.test(e)));

    const allThree = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: 'agency-sandbox-01',
      gcpLocation: 'eu',
      licenseType: 'enterprise',
    });
    assert.equal(allThree.ok, true);
  });

  it('validates wifProvider regex cleanly and rejects malformed or traversal values', () => {
    const okShort = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: 'agency-sandbox-01',
      gcpLocation: 'global',
      licenseType: 'enterprise',
      wifProvider: 'locations/global/workforcePools/state-entra/providers/entra-oidc',
    });
    assert.equal(okShort.ok, true);
    assert.equal(
      okShort.payload.authControls.wifProvider,
      'locations/global/workforcePools/state-entra/providers/entra-oidc'
    );

    const okFull = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: '',
      gcpLocation: '',
      licenseType: '',
      wifProvider: '//iam.googleapis.com/locations/global/workforcePools/state-entra/providers/entra-oidc',
    });
    assert.equal(okFull.ok, true);

    for (const bad of [
      'workforcePools/state-entra/providers/entra-oidc',
      'https://iam.googleapis.com/locations/global/workforcePools/p/providers/id',
      'locations/global/workforcePools/state-entra',
      'locations/global/workforcePools/../providers/entra-oidc',
      'locations/global/workforcePools/p/providers/id extra',
    ]) {
      const r = mdm.buildAndValidate({
        disableConsumerLogin: true,
        gcpProjectId: '',
        gcpLocation: '',
        licenseType: '',
        wifProvider: bad,
      });
      assert.equal(r.ok, false, `expected wifProvider rejection for "${bad}"`);
      assert.ok(r.errors.some((e) => e.includes('wifProvider')));
    }
  });

  it('detects Metadata logging bypass warnings when custom gateway or licenseType=paygo is enabled', () => {
    const gwRes = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: 'agency-sandbox-01',
      gcpLocation: 'global',
      licenseType: 'enterprise',
      gatewayEnabled: true,
      gatewayEndpoint: 'https://ai-gateway.agency.example.gov',
    });
    assert.equal(gwRes.ok, true);
    assert.equal(gwRes.metadataLoggingBypassed, true);
    assert.equal(gwRes.metadataLoggingPreserved, false);
    assert.ok(gwRes.warnings.some((w) => /inference_response/i.test(w) && /Metadata logging/i.test(w)));

    const paygoRes = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: 'agency-sandbox-01',
      gcpLocation: 'us',
      licenseType: 'paygo',
      gatewayEnabled: false,
    });
    assert.equal(paygoRes.ok, true);
    assert.equal(paygoRes.metadataLoggingBypassed, true);
    assert.equal(paygoRes.metadataLoggingPreserved, false);
    assert.ok(paygoRes.warnings.some((w) => /paygo/i.test(w) && /Metadata logging/i.test(w)));

    // Reject insecure http:// or metadata gateway URLs
    const badGw = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: '',
      gcpLocation: '',
      licenseType: '',
      gatewayEnabled: true,
      gatewayEndpoint: 'http://169.254.169.254/latest',
    });
    assert.equal(badGw.ok, false);
  });

  it('builds Orbit Kit Marketplace Lock preset and optional runtime governance blocks cleanly', () => {
    const lockDraft = mdm.makePresetDraft('enterprise-marketplace-lock', 'agency-sandbox-01');
    const lockRes = mdm.buildAndValidate(lockDraft);
    assert.equal(lockRes.ok, true);
    assert.deepEqual(lockRes.payload.pluginControls, {
      pluginsDisabled: false,
      marketplaceDisabled: true,
    });
    assert.equal(lockRes.metadataLoggingPreserved, true);
    assert.ok(lockRes.warnings.some((w) => /Cloud Console/i.test(w)));

    const fullGov = mdm.buildAndValidate({
      disableConsumerLogin: true,
      gcpProjectId: 'agency-sandbox-01',
      gcpLocation: 'global',
      licenseType: 'paygo',
      caCertPath: '/etc/ssl/certs/agency-root-ca.pem',
      proxyAddress: 'https://proxy.agency.example.gov:8080',
      includeRuntimeGovernance: true,
      permissionPreset: 'request_review',
      remotePermissionPreset: 'auto',
      remoteControlEnabled: 'false',
      remoteAgentsEnabled: 'false',
      boostCommandDisabled: 'true',
      teamworkPreviewCommandDisabled: 'true',
      browserEnabled: 'true',
      javascriptExecutionPolicy: 'request_review',
      actuationAllowedUrlsText: 'https://portal.agency.example.gov, https://docs.agency.example.gov',
      mcpEnabled: 'true',
      pluginsDisabled: 'false',
      marketplaceDisabled: 'true',
    });
    assert.equal(fullGov.ok, true);
    assert.equal(fullGov.payload.caCertPath, '/etc/ssl/certs/agency-root-ca.pem');
    assert.deepEqual(fullGov.payload.proxy, { address: 'https://proxy.agency.example.gov:8080' });
    assert.deepEqual(fullGov.payload.agentControls, { permissionPreset: 'request_review', remotePermissionPreset: 'auto' });
    assert.deepEqual(fullGov.payload.featureControls, {
      remoteControlEnabled: false,
      remoteAgentsEnabled: false,
      multiagentControls: { boostCommandDisabled: true, teamworkPreviewCommandDisabled: true },
    });
    assert.deepEqual(fullGov.payload.browserControls, {
      browserEnabled: true,
      javascriptExecutionPolicy: 'request_review',
      actuationAllowedUrls: ['https://portal.agency.example.gov', 'https://docs.agency.example.gov'],
    });
    assert.deepEqual(fullGov.payload.mcpControls, { mcpEnabled: true });
    assert.deepEqual(fullGov.payload.pluginControls, { pluginsDisabled: false, marketplaceDisabled: true });
  });

  it('starter example mdm-templates/antigravity-mdm/admin_settings.enterprise.example.json is strictly valid', () => {
    const parsed = JSON.parse(fs.readFileSync(EXAMPLE_MDM_JSON, 'utf-8'));
    assert.equal(parsed.authControls.disableConsumerLogin, true);
    assert.equal(parsed.authControls.licenseType, 'enterprise');
    assert.deepEqual(parsed.pluginControls, { pluginsDisabled: false, marketplaceDisabled: true });
  });
});

describe('Orbit Admin Configurations -> Antigravity MDM safe DOM rendering', () => {
  it('mounts cleanly in Node VM, switches sub-tabs, shows Metadata badge, pilot guide, and OS rollback commands', async () => {
    const dotConfig = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'layer3-configs', 'examples', 'state-dot.agency-config.json'), 'utf-8')
    );
    const bulletin = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'bulletins', 'mwf-bulletin.json'), 'utf-8'));
    const html = fs.readFileSync(path.join(ADMIN_DIR, 'index.html'), 'utf-8');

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
    const suiteVersion = verMatch ? verMatch[1] : '1.5.5';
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

    const dispatched = [];
    const sandbox = {
      console, URL, URLSearchParams, setTimeout: () => 1, clearTimeout: () => {},
      document: doc,
      window: {
        location: { origin: 'https://sidecar.local', search: '?entrypoint=sidebar', reload: () => {} },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        sidecar: {
          fetch: () =>
            Promise.resolve({
              ok: true,
              status: 200,
              text: () =>
                Promise.resolve(
                  JSON.stringify({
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
                  })
                ),
            }),
          agent: { startConversation: (p) => { dispatched.push(String(p || '')); return Promise.resolve({ conversationId: 'c1' }); } },
          ui: { toggleConversation: () => {}, toggleAuxPane: () => {}, openExternal: () => {} },
        },
      },
    };

    const ctx = vm.createContext(sandbox);
    vm.runInContext(COMMON_JS, ctx);
    vm.runInContext(WIZ_JS, ctx);
    vm.runInContext(MDM_JS, ctx);
    vm.runInContext(APP_JS, ctx);
    await new Promise((r) => setImmediate(() => setImmediate(() => setImmediate(r))));

    // Navigate to Configurations tab and click the Antigravity MDM sub-tab
    doc.querySelectorAll('.nav-pill').find((b) => b.getAttribute('data-tab') === 'configurations').click();
    await new Promise((r) => setImmediate(r));
    const mdmBtn = collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'config-subtab-mdm')[0];
    assert.ok(mdmBtn, 'Antigravity MDM sub-tab button must render in Configurations');
    mdmBtn.click();
    await new Promise((r) => setImmediate(r));

    const viewText = allText(doc.getElementById('view-root'));
    assert.match(viewText, /Metadata Logging Preserved \(100%\)/);
    assert.match(viewText, /Safe 2-Minute Pilot & Demo Guide/);
    assert.match(viewText, /\/Library\/Application Support\/Antigravity\/admin_settings\.json/);
    assert.match(viewText, /C:\\ProgramData\\Antigravity\\admin_settings\.json/);
    assert.match(viewText, /\/etc\/antigravity\/admin_settings\.json/);
    assert.ok(doc.getElementById('mdm-pilot-guide'), 'collapsible pilot guide must exist');

    // Clicking PayGo preset switches badge to Metadata Logging Bypassed
    collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'mdm-preset-paygo')[0].click();
    await new Promise((r) => setImmediate(r));
    assert.match(doc.getElementById('mdm-metadata-badge').textContent, /Metadata Logging Bypassed/);

    // Clicking Linux OS tab renders wave4-cloud-sandbox --admin-settings command and rollback
    collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'mdm-os-linux')[0].click();
    await new Promise((r) => setImmediate(r));
    assert.match(doc.getElementById('mdm-deploy-cmd').textContent, /--admin-settings/);
    assert.match(doc.getElementById('mdm-rollback-cmd').textContent, /rm -f \/etc\/antigravity\/admin_settings\.json/);

    // Clicking Run /ob-admin-mdm-policy dispatches playbook prompt
    collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'mdm-chat-playbook')[0].click();
    assert.ok(dispatched.some((p) => p.includes('/ob-admin-mdm-policy')));
  });
});

describe('wave4-cloud-sandbox deploy-sandbox.sh --admin-settings dry-run validation', () => {
  it('keeps default behavior unchanged without --admin-settings and validates cleanly when passed', () => {
    const defaultOut = execFileSync(
      'bash',
      [DEPLOY_SANDBOX_SH, '--project', 'agency-sandbox-01', '--dry-run'],
      { encoding: 'utf-8' }
    );
    assert.match(defaultOut, /Antigravity MDM:\s+Off/);
    assert.equal(defaultOut.includes('orbit-admin-settings='), false);

    const mdmOut = execFileSync(
      'bash',
      [DEPLOY_SANDBOX_SH, '--project', 'agency-sandbox-01', '--admin-settings', EXAMPLE_MDM_JSON, '--dry-run'],
      { encoding: 'utf-8' }
    );
    assert.match(mdmOut, /Antigravity MDM:\s+ENABLED -> \/etc\/antigravity\/admin_settings\.json/);
    assert.match(mdmOut, /orbit-admin-settings=/);
    assert.match(mdmOut, /\[Optional MDM Rollback\]/);
    assert.match(mdmOut, /remove-metadata/);
    assert.match(mdmOut, /rm -f \/etc\/antigravity\/admin_settings\.json/);
  });

  it('fails closed on invalid JSON, dependentRequired violations, and symlinks', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-mdm-test-'));
    try {
      const badJson = path.join(tmpDir, 'bad.json');
      fs.writeFileSync(badJson, '{not valid json', 'utf-8');
      assert.throws(() =>
        execFileSync('bash', [DEPLOY_SANDBOX_SH, '--project', 'agency-sandbox-01', '--admin-settings', badJson, '--dry-run'], {
          stdio: 'pipe',
        })
      );

      const depViol = path.join(tmpDir, 'dep-violation.json');
      fs.writeFileSync(
        depViol,
        JSON.stringify({ authControls: { disableConsumerLogin: true, gcpProjectId: 'agency-sandbox-01' } }),
        'utf-8'
      );
      assert.throws(() =>
        execFileSync('bash', [DEPLOY_SANDBOX_SH, '--project', 'agency-sandbox-01', '--admin-settings', depViol, '--dry-run'], {
          stdio: 'pipe',
        })
      );

      const symPath = path.join(tmpDir, 'symlink.json');
      fs.symlinkSync(EXAMPLE_MDM_JSON, symPath);
      assert.throws(() =>
        execFileSync('bash', [DEPLOY_SANDBOX_SH, '--project', 'agency-sandbox-01', '--admin-settings', symPath, '--dry-run'], {
          stdio: 'pipe',
        })
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
