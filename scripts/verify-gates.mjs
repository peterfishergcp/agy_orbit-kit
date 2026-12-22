#!/usr/bin/env node
/**
 * 12-Gate Deterministic Verification Suite (`scripts/verify-gates.mjs`)
 */

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CHECK_TAG_BUMP = process.argv.includes('--check-tag-bump');
const EXPECTED_VERSION = '1.6.3';
const EXPECTED_TAG = 'orbit-v1.6.3';

const BINARY_EXTS = new Set(['.exe', '.dll', '.so', '.dylib', '.pyd', '.bin', '.node', '.wasm']);
const TEXT_EXTS = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.js', '.mjs', '.css', '.html', '.svg', '.ps1', '.sh', '.sql']);
const PLUGIN_DIRS = [
  'layer1-core/orbit-hub',
  'layer1-core/orbit-onboarding',
  'layer1-core/orbit-design',
  'layer1-core/orbit-cloud',
  'layer1-core/orbit-security',
  'layer1-core/orbit-automations',
  'layer2-packs/orbit-pack-gov',
  'layer2-packs/orbit-pack-higher-ed',
  'layer2-packs/orbit-pack-deepmind-science',
  'layer2-packs/orbit-admin',
];
const SIDECARS = [
  { name: 'Orbit Hub', dir: 'layer1-core/orbit-hub/sidecars/orbit-hub' },
  { name: 'Orbit Skills', dir: 'layer1-core/orbit-onboarding/sidecars/orbit-skills' },
  { name: 'Orbit Preview', dir: 'layer1-core/orbit-design/sidecars/orbit-preview' },
  { name: 'Orbit Admin', dir: 'layer2-packs/orbit-admin/sidecars/orbit-admin' },
];

function walk(dir, { skipDirs = new Set(['.git', 'node_modules', 'dist']) } = {}) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(ent.name) || ent.isSymbolicLink()) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(full, { skipDirs }));
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

const results = [];
async function gate(id, title, fn) {
  try {
    const detail = await fn();
    results.push({ id, title, pass: true, detail: detail || 'ok' });
    console.log(`[PASS] ${id} - ${title}${detail ? `: ${detail}` : ''}`);
  } catch (err) {
    results.push({ id, title, pass: false, detail: err.message });
    console.error(`[FAIL] ${id} - ${title}: ${err.message}`);
  }
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

const allRepoFiles = walk(REPO_ROOT);

// G01: Required layout, Apache 2.0 disclaimer, zero compiled binaries (including inside dist/*.zip)
gate('G01', 'Repo layout, Apache-2.0 files & zero compiled binaries', () => {
  for (const req of ['LICENSE', 'SECURITY.md', 'README.md', 'catalog-manifest.json', 'docs/ARCHITECTURE.md', 'docs/ROADMAP.md']) {
    if (!fs.existsSync(path.join(REPO_ROOT, req))) throw new Error(`Missing required file: ${req}`);
  }
  const lic = fs.readFileSync(path.join(REPO_ROOT, 'LICENSE'), 'utf-8');
  if (!lic.includes('Apache License')) throw new Error('LICENSE missing Apache License text');
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf-8');
  if (!readme.includes('Not an officially supported Google product')) throw new Error('README missing Apache-2.0 disclaimer');
  for (const f of allRepoFiles) {
    if (BINARY_EXTS.has(path.extname(f).toLowerCase())) {
      throw new Error(`Compiled binary found: ${path.relative(REPO_ROOT, f)}`);
    }
  }
  const zipCheck = execFileSync(
    'python3',
    [
      '-c',
      'import glob, os, sys, zipfile\nbad = {".exe",".dll",".so",".dylib",".pyd",".bin",".node",".wasm"}\nfor z in sorted(glob.glob(sys.argv[1])):\n  with zipfile.ZipFile(z) as zf:\n    for n in zf.namelist():\n      if os.path.splitext(n)[1].lower() in bad:\n        raise SystemExit(f"Binary in {z}: {n}")\nprint("zips-clean")',
      path.join(REPO_ROOT, 'dist', '*.zip'),
    ],
    { encoding: 'utf-8' }
  ).trim();
  if (zipCheck !== 'zips-clean') throw new Error('Zip binary inspection failed');
  return '0 binaries in tree and dist/*.zip';
});

// G02: JSON validation for layer3-configs and bulletins (forbid executable prompt keys)
gate('G02', 'Layer 3 config & display-only bulletin JSON validation', () => {
  const cfgFiles = walk(path.join(REPO_ROOT, 'layer3-configs')).filter((f) => f.endsWith('.json'));
  const bulFiles = walk(path.join(REPO_ROOT, 'bulletins')).filter((f) => f.endsWith('.json'));
  const hexRe = /^#[0-9a-fA-F]{6}$/;
  const forbiddenKeys = new Set(['actionPrompt', 'ctaPrompt', 'prompt', 'command']);
  for (const f of [...cfgFiles, ...bulFiles]) {
    const obj = JSON.parse(fs.readFileSync(f, 'utf-8'));
    if (f.endsWith('.agency-config.json')) {
      if (obj.schemaVersion !== '1.0') throw new Error(`Bad schemaVersion in ${f}`);
      if (obj.gcp && obj.gcp.createServiceAccountIfMissing !== false) throw new Error(`createServiceAccountIfMissing must be false in ${f}`);
      for (const k of ['primaryHex', 'goldHex', 'rustHex', 'surfaceHex']) {
        if (!hexRe.test(obj.brand[k])) throw new Error(`Bad hex ${k} in ${f}`);
      }
    }
    if (path.basename(f) === 'mwf-bulletin.json') {
      if (!Array.isArray(obj.items) || obj.items.length < 3) throw new Error('mwf-bulletin.json must include M-W-F items');
      for (const it of obj.items) {
        for (const fk of forbiddenKeys) {
          if (fk in it) throw new Error(`Forbidden prompt key "${fk}" in mwf-bulletin.json`);
        }
      }
    }
  }
  return `${cfgFiles.length} config JSONs, ${bulFiles.length} bulletin JSONs valid`;
});

// G03: Zero unsafe DOM sinks across .js / .mjs files
gate('G03', 'Zero unsafe DOM sinks or dynamic eval in JS/MJS', () => {
  const sinkRe = /\.(?:innerHTML|outerHTML)\s*=|\binsertAdjacentHTML\s*\(|\bdocument\.write\s*\(|\bnew\s+Function\s*\(|\beval\s*\(/;
  const ignore = new Set([
    'tier-b-agency-hub/src/scanner.mjs',
    'tier-b-agency-hub/test/hub.test.mjs',
    'scripts/verify-gates.mjs',
  ]);
  const jsFiles = allRepoFiles.filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));
  const hits = [];
  for (const f of jsFiles) {
    const rel = path.relative(REPO_ROOT, f).split(path.sep).join('/');
    if (ignore.has(rel)) continue;
    const text = fs.readFileSync(f, 'utf-8');
    // Skip regex literal rule files (e.g., ported outbound scrub scanner definitions)
    const stripped = text.replace(/\/(?:\\.|[^/\r\n])+\/[gimsuy]*/g, '');
    if (sinkRe.test(stripped)) hits.push(rel);
  }
  if (hits.length > 0) throw new Error(`Unsafe sink detected in: ${hits.join(', ')}`);
  return `${jsFiles.length} JS/MJS files scanned clean`;
});

// G04: Strict subprocess confinement in sync/sidecars & zero pipe-to-shell
gate('G04', 'Strict subprocess confinement in sync/sidecars & zero pipe-to-shell', () => {
  const targets = [
    path.join(REPO_ROOT, 'scripts', 'incremental-sync.mjs'),
    path.join(REPO_ROOT, 'layer1-core', 'orbit-onboarding', 'skills', 'ob-update', 'scripts', 'incremental-sync.mjs'),
    path.join(REPO_ROOT, 'layer2-packs', 'orbit-admin', 'skills', 'ob-admin-update', 'scripts', 'incremental-sync.mjs'),
    ...walk(path.join(REPO_ROOT, 'layer1-core', 'shared')).filter((f) => f.endsWith('.mjs') || f.endsWith('.js')),
    ...SIDECARS.flatMap((s) => walk(path.join(REPO_ROOT, s.dir)).filter((f) => f.endsWith('.mjs') || f.endsWith('.js'))),
  ];
  const cpRe = /\b(?:node:child_process|child_process|execSync|execFileSync|spawnSync|spawn\s*\(|exec\s*\()/;
  const liveBridgeRels = new Set([
    'layer1-core/orbit-onboarding/sidecars/orbit-skills/vertex_live_bridge.mjs',
    'layer1-core/orbit-hub/sidecars/orbit-hub/vertex_live_bridge.mjs',
    'layer2-packs/orbit-admin/sidecars/orbit-admin/hub_client.mjs',
  ]);
  const updaterSyncRels = new Set([
    'scripts/incremental-sync.mjs',
    'layer1-core/orbit-onboarding/skills/ob-update/scripts/incremental-sync.mjs',
    'layer2-packs/orbit-admin/skills/ob-admin-update/scripts/incremental-sync.mjs',
  ]);
  for (const f of targets) {
    const rel = path.relative(REPO_ROOT, f).split(path.sep).join('/');
    const txt = fs.readFileSync(f, 'utf-8');
    // Ignore comments mentioning the guarantee
    const noComments = txt.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    if (liveBridgeRels.has(rel)) {
      if (/(?<!\.)\b(?:execSync|execFileSync|spawnSync|spawn\s*\(|exec\s*\()/.test(noComments) || /shell\s*:\s*true/.test(noComments)) {
        throw new Error(`Unsafe subprocess option in ${rel}`);
      }
      if (rel.endsWith('/hub_client.mjs')) {
        const calls = noComments.match(/\bexecFile\s*\([^\n;]{0,160}/g) || [];
        if (calls.length === 0 || !/execFile\(gcloudBin,\s*args,\s*\{\s*shell:\s*false/.test(noComments)) {
          throw new Error(`${rel} must restrict execFile strictly to resolved gcloudBin with shell: false`);
        }
        for (const c of calls) {
          if (!/execFile\((?:gcloudBin|winPyExec),\s*(?:args|\[winPy\.gcloudPy,\s*\.\.\.args\]),\s*\{\s*shell:\s*false/.test(c)) {
            throw new Error(`Disallowed execFile call in ${rel}: ${c}`);
          }
        }
      } else if (!/execFile\('gcloud',\s*args,\s*\{\s*shell:\s*false/.test(noComments)) {
        throw new Error(`vertex_live_bridge.mjs must restrict execFile strictly to gcloud with shell: false`);
      }
      continue;
    }
    if (updaterSyncRels.has(rel)) {
      if (/(?<!\.)\b(?:execSync|execFileSync|spawnSync|spawn\s*\(|exec\s*\()/.test(noComments) || /shell\s*:\s*true/.test(noComments)) {
        throw new Error(`Unsafe subprocess option in ${rel}`);
      }
      const execFileCalls = noComments.match(/\bexecFile\s*\(/g) || [];
      if (execFileCalls.length !== 1 || !/execFile\('gh',\s*\['auth',\s*'token'\],\s*\{\s*shell:\s*false/.test(noComments)) {
        throw new Error(`${rel} must restrict execFile strictly to a single gh auth token call with shell: false`);
      }
      continue;
    }
    if (cpRe.test(noComments)) {
      throw new Error(`Disallowed process API in ${rel}`);
    }
  }
  const pipeRe = /(?:curl|wget)[^\n`|]{0,200}\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/i;
  for (const rel of ['README.md', 'docs/ARCHITECTURE.md', 'docs/ROADMAP.md', 'scripts/install-orbit-kit.sh']) {
    const txt = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8');
    if (pipeRe.test(txt)) throw new Error(`Pipe-to-shell pattern in ${rel}`);
  }
  return `${targets.length} runtime files clean`;
});

// G05: Zero secrets, internal corporate links, or workstation hostnames
gate('G05', 'Zero secrets, internal links, or workstation hostnames', () => {
  const patterns = [
    { name: 'private-key', re: new RegExp('-----BEGIN (?:RSA |EC |OPENSSH |DSA )?' + 'PRIVATE KEY-----') },
    { name: 'gcp-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    { name: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/ },
    { name: 'corp-link', re: /\bhttps?:\/\/(?:goto|go|moma|b|cl)\.corp\.google\.com\b/i },
    { name: 'bare-go-link', re: /(?<![a-zA-Z0-9_./:-])\b(?:go|b|cl)\/[a-z0-9][a-z0-9_-]{3,}\b/ },
    { name: 'google-email', re: /\b[a-z0-9._%+-]+@google\.com\b/i },
    { name: 'workstation-host', re: /\b[a-z0-9-]+\.c\.googlers\.com\b/i },
    { name: 'dead-link', re: /antigravity\.google\/ide\/extensions/i },
  ];
  const ignore = new Set([
    'tier-b-agency-hub/src/scanner.mjs',
    'scripts/verify-gates.mjs',
  ]);
  const hits = [];
  for (const f of allRepoFiles) {
    const rel = path.relative(REPO_ROOT, f).split(path.sep).join('/');
    if (ignore.has(rel) || !TEXT_EXTS.has(path.extname(f).toLowerCase())) continue;
    // Skip ported outbound scrub scanner definition files that intentionally contain detection regex labels
    if (rel.endsWith('scrub_and_slop_scanner.mjs') || rel.endsWith('security-patterns.md')) continue;
    const txt = fs.readFileSync(f, 'utf-8');
    for (const p of patterns) {
      if (p.re.test(txt)) {
        const m = txt.match(p.re);
        hits.push(`${rel} [${p.name}: ${m[0]}]`);
      }
    }
  }
  if (hits.length > 0) throw new Error(hits.slice(0, 8).join('; '));
  return '0 leaks across repository text files';
});

// G06: Brand & namespace isolation (zero WV strings, zero agy-* legacy plugin/skill IDs)
gate('G06', 'Brand & namespace isolation (zero WV or legacy agy-* leaks)', () => {
  const badRe = /\bWest Virginia\b|\bwv-(?:antigravity|dashboard|update|admin|v\d|hub|skills|preview|sheets-pro)\b|\bagy-(?:design-studio|engineering-cloud|onboarding|second-brain|security|twin-automations|public-workflows|admin-center|sheets-pro|dashboard|update|onboard|badge)\b|\bgeneric-agy-(?:plugin|admin-suite)\b|\bmy-antigravity\b|\bpubsec-(?:hub|skills|preview|admin|design|cloud|onboarding|security|automations|pack-gov|pack-higher-ed|kit)\b|\bagyapp-runtime\b/i;
  const ignore = new Set(['scripts/verify-gates.mjs']);
  const hits = [];
  for (const f of allRepoFiles) {
    const rel = path.relative(REPO_ROOT, f).split(path.sep).join('/');
    if (ignore.has(rel) || !TEXT_EXTS.has(path.extname(f).toLowerCase())) continue;
    const txt = fs.readFileSync(f, 'utf-8');
    const m = txt.match(badRe);
    if (m) hits.push(`${rel} [${m[0]}]`);
  }
  if (hits.length > 0) throw new Error(hits.slice(0, 8).join('; '));
  return '0 namespace/brand collisions';
});

// G07: Valid plugin.json (strict Marketplace schema), README.md, sidecar.json, and SKILL.md frontmatter across 10 plugins / 68 skills, 0 .disabled
gate('G07', 'Plugin manifests, sidecar descriptors & SKILL.md frontmatter', () => {
  const disabled = allRepoFiles.filter((f) => f.endsWith('.disabled'));
  if (disabled.length > 0) throw new Error(`Found .disabled files: ${disabled.join(', ')}`);
  const ALLOWED_MANIFEST_KEYS = new Set([
    '$schema', 'name', 'displayName', 'display_name', 'description', 'version',
    'disabled', 'logo', 'suggestedPrompts', 'suggested_prompts', 'skills',
    'author', 'homepage', 'repository', 'license',
  ]);
  const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  let skillCount = 0;
  const seenSkills = new Set();
  for (const relPlugin of PLUGIN_DIRS) {
    const pDir = path.join(REPO_ROOT, relPlugin);
    const pName = path.basename(pDir);
    const pj = JSON.parse(fs.readFileSync(path.join(pDir, 'plugin.json'), 'utf-8'));
    if (pj.name !== pName || pj.version !== EXPECTED_VERSION) {
      throw new Error(`Manifest mismatch in ${relPlugin}`);
    }
    if (!KEBAB_RE.test(pj.name)) throw new Error(`Plugin name must be kebab-case in ${relPlugin}: ${pj.name}`);
    if (pj.$schema !== 'https://antigravity.google/schemas/v1/plugin.json') {
      throw new Error(`Missing official $schema in ${relPlugin}/plugin.json`);
    }
    const extraKeys = Object.keys(pj).filter((k) => !ALLOWED_MANIFEST_KEYS.has(k));
    if (extraKeys.length > 0) {
      throw new Error(`Disallowed strict-schema keys in ${relPlugin}/plugin.json: ${extraKeys.join(', ')}`);
    }
    if (!Array.isArray(pj.suggestedPrompts) || pj.suggestedPrompts.length < 1 || pj.suggestedPrompts.length > 3) {
      throw new Error(`suggestedPrompts must have 1-3 entries in ${relPlugin}/plugin.json`);
    }
    if (!fs.existsSync(path.join(pDir, 'README.md'))) {
      throw new Error(`Missing pre-install README.md in ${relPlugin}`);
    }
    if (!fs.existsSync(path.join(pDir, pj.logo))) throw new Error(`Missing logo in ${relPlugin}`);
    const sDir = path.join(pDir, 'skills');
    for (const slug of fs.readdirSync(sDir).sort()) {
      const full = path.join(sDir, slug);
      if (!fs.lstatSync(full).isDirectory()) continue;
      if (!slug.startsWith('ob-')) throw new Error(`Skill slug missing ps- prefix: ${slug}`);
      if (seenSkills.has(slug)) throw new Error(`Duplicate skill slug: ${slug}`);
      seenSkills.add(slug);
      const md = fs.readFileSync(path.join(full, 'SKILL.md'), 'utf-8');
      const fm = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (!fm) throw new Error(`Missing YAML frontmatter in ${relPlugin}/skills/${slug}/SKILL.md`);
      const nameMatch = fm[1].match(/^name:\s*['"]?([^\r\n'"]+)['"]?\s*$/m);
      if (!nameMatch || nameMatch[1].trim() !== slug) {
        throw new Error(`Frontmatter name mismatch in ${slug}: got ${nameMatch ? nameMatch[1] : 'none'}`);
      }
      if (!/^description:/m.test(fm[1])) throw new Error(`Missing description in ${slug}`);
      skillCount++;
    }
  }
  for (const sc of SIDECARS) {
    const sj = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, sc.dir, 'sidecar.json'), 'utf-8'));
    if (!sj.has_web_ui || !sj.ui_config || !Array.isArray(sj.ui_config.views) || sj.ui_config.views.length < 2) {
      throw new Error(`Invalid sidecar.json in ${sc.dir}`);
    }
  }
  if (PLUGIN_DIRS.length !== 10 || skillCount !== 68) {
    throw new Error(`Expected 10 plugins and 68 skills, found ${PLUGIN_DIRS.length} plugins and ${skillCount} skills`);
  }
  return '10 plugins, 4 sidecars, 68 skills verified (0 .disabled)';
});

// G08: node --check syntax validation on every .js and .mjs file
gate('G08', 'Node syntax check (node --check) across all JS/MJS', () => {
  const jsFiles = allRepoFiles.filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));
  for (const f of jsFiles) {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  }
  return `${jsFiles.length} JS/MJS files parsed cleanly`;
});

// G09: Node VM FakeNode DOM render + ?entrypoint=sidebar click contract across ALL 4 sidecars
await gate('G09', 'VM FakeNode DOM render & sidebar click-contract across 4 sidecars', async () => {
  const dotConfig = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'layer3-configs', 'examples', 'state-dot.agency-config.json'), 'utf-8')
  );
  const bulletin = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'bulletins', 'mwf-bulletin.json'), 'utf-8'));
  const commonJs = fs.readFileSync(path.join(REPO_ROOT, 'layer1-core', 'shared', 'sidecar_common.js'), 'utf-8');

  class FakeClassList {
    constructor(node) {
      this.node = node;
      this.set = new Set();
    }
    syncFrom(str) {
      this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...cls) { cls.forEach((c) => this.set.add(c)); this.node._className = [...this.set].join(' '); }
    remove(...cls) { cls.forEach((c) => this.set.delete(c)); this.node._className = [...this.set].join(' '); }
    toggle(c, force) {
      const on = force === undefined ? !this.set.has(c) : Boolean(force);
      if (on) this.add(c); else this.remove(c);
      return on;
    }
    contains(c) { return this.set.has(c); }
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
        setProperty(k, v) { this._props[k] = String(v); },
        getPropertyValue(k) { return this._props[k] || ''; },
      };
      this.children = [];
      this.listeners = {};
      this.textContent = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.parentNode = null;
    }
    get className() { return this._className; }
    set className(v) { this._className = String(v || ''); this.classList.syncFrom(this._className); }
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
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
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

  const verifiedSummary = [];
  for (const sc of SIDECARS) {
    const dir = path.join(REPO_ROOT, sc.dir);
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf-8');
    const appJs = fs.readFileSync(path.join(dir, 'app.js'), 'utf-8');

    const rootEl = new FakeNode('html');
    const verMatch = html.match(/data-version=["']([^"']+)["']/);
    if (!verMatch || verMatch[1] !== EXPECTED_VERSION) throw new Error(`${sc.name}: missing data-version="${EXPECTED_VERSION}"`);
    rootEl.setAttribute('data-version', verMatch[1]);
    const body = new FakeNode('body');
    rootEl.appendChild(body);

    const byId = new Map();
    const tagRe = /<(button|div|h1|p|span|main|select)\b([^>]*)>/gi;
    let m;
    while ((m = tagRe.exec(html))) {
      const attrsStr = m[2];
      const n = new FakeNode(m[1]);
      for (const am of attrsStr.matchAll(/([a-z0-9-]+)=["']([^"']*)["']/gi)) {
        n.setAttribute(am[1], am[2]);
      }
      if (n.id) byId.set(n.id, n);
      body.appendChild(n);
    }

    const storage = new Map();
    const events = { prompt: 0, apiPost: 0, openExternal: 0, toggleAuxPane: 0, reload: 0, print: 0 };
    let currentServerVersion = EXPECTED_VERSION;

    const mockState = () => ({
      ok: true,
      suiteVersion: currentServerVersion,
      memoryRoot: '/mock/orbit-kit/memory',
      exportsRoot: '/mock/orbit-kit/exports',
      deliverablesRoot: '/mock/orbit-kit/deliverables',
      auditLogPath: '/mock/orbit-kit/admin/admin_audit_log.md',
      agency: { config: dotConfig, source: 'mdm-system', managed: true },
      bulletin: { feed: bulletin, source: 'bundled' },
      actionItems: [],
      openCount: 0,
      initiatives: [],
      contacts: [],
      skillCount: 100,
      skills: [
        { slug: 'ob-sheets-pro', command: '/ob-sheets-pro', description: 'Audit spreadsheets', plugin: 'orbit-design', layer: 'layer1', enabled: true, isNew: true },
        { slug: 'ob-port-prototype', command: '/ob-port-prototype', description: 'Port prototypes', plugin: 'orbit-cloud', layer: 'layer1', enabled: true, isNew: true },
        { slug: 'ob-alphafold-database-fetch-and-analyze', command: '/ob-alphafold-database-fetch-and-analyze', description: 'Fetch and analyze AlphaFold structures', plugin: 'orbit-pack-deepmind-science', layer: 'layer2', enabled: true, isNew: false },
      ],
      playbooks: [
        { slug: 'ob-admin-iam-drift-audit', command: '/ob-admin-iam-drift-audit', description: 'Audit IAM drift', plugin: 'orbit-admin', layer: 'admin', enabled: true },
      ],
      checklist: { completed: [], dismissed: false },
      clawyMascotDataUri: '',
      liveStatus: { ready: false, projectId: '', prefs: { location: 'us-central1', model: 'gemini-3.8-live', voiceName: 'Kore' } },
      files: [{ id: '0123456789abcdef01234567', name: 'sample.html', title: 'Sample Dashboard', kind: 'dashboard', source: 'Artifact', bytes: 2048, updatedIso: '2026-12-07T12:00:00Z' }],
      auditLog: '',
      snapshot: null,
    });

    const document = {
      documentElement: rootEl,
      body,
      createElement: (t) => new FakeNode(t),
      createTextNode: (t) => { const n = new FakeNode('#text'); n.textContent = String(t); return n; },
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
      Blob: class Blob { constructor(parts) { this.parts = parts; } },
      setTimeout: () => 1,
      clearTimeout: () => {},
      document,
      window: null,
      fetch: (url, opts) => {
        const method = ((opts && opts.method) || 'GET').toUpperCase();
        if (method === 'POST') events.apiPost++;
        let payload = mockState();
        if (String(url).includes('/api/usage/hygiene')) {
          payload = {
            ok: true,
            usage: {
              generatedAt: '2026-12-11T16:00:00Z',
              conversationsScanned: 2,
              heavyThresholdTokens: 150000,
              estimateLabel: 'Local Transcript Estimate (not official billing)',
              windows: {
                last5h: { turns: 4, delegations: 1, inputTokens: 20000, cacheReadTokens: 80000, outputTokens: 2000, totalTokens: 102000, estimatedUsd: 0.03, cacheHitPct: 80.0 },
                last7d: { turns: 10, delegations: 2, inputTokens: 50000, cacheReadTokens: 200000, outputTokens: 5000, totalTokens: 255000, estimatedUsd: 0.07, cacheHitPct: 80.0 },
                allTime: { turns: 10, delegations: 2, inputTokens: 50000, cacheReadTokens: 200000, outputTokens: 5000, totalTokens: 255000, estimatedUsd: 0.07, cacheHitPct: 80.0 },
              },
              heavyThreads: [],
            },
            spendCap: { configured: false, available: false },
          };
        } else if (String(url).includes('/api/deliverable/read')) {
          payload = { ok: true, name: 'sample.html', html: '<html><body>ok</body></html>' };
        } else if (String(url).includes('/api/save-download')) {
          events.saveDownload = (events.saveDownload || 0) + 1;
          payload = { ok: true, savedPath: '/tmp/Downloads/sample.html', fileName: 'sample.html' };
        } else if (String(url).includes('/api/sandboxes/control')) {
          events.sandboxControl = (events.sandboxControl || 0) + 1;
          payload = { ok: true, result: { operationName: 'op-mock-1', operationStatus: 'RUNNING' }, auditLog: '# mock audit' };
        } else if (String(url).includes('/api/sandboxes/fleet')) {
          payload = {
            ok: true,
            projectId: 'state-dot-ai-prod',
            windowHours: 24,
            checkedAt: '2026-12-09T02:10:00Z',
            summary: {
              totalSandboxes: 1,
              runningCount: 0,
              parkedCount: 1,
              posturePassedCount: 1,
              scheduledCount: 1,
              iapEventsCount: 2,
              uniqueIapPrincipals: 1,
              auditEventsCount: 4,
              tamperAlertCount: 0,
              integrityPassCount: 1,
              integrityFailCount: 0,
              natDestinationsCount: 1,
              currentBurnHourlyUsd: 0,
              monthly24x7Usd: 98,
              monthlyParkedEstUsd: 23,
              monthlySavingsEstUsd: 75,
            },
            instances: [
              {
                id: '1001',
                name: 'orbit-cloud-sandbox',
                zone: 'us-east4-a',
                region: 'us-east4',
                status: 'TERMINATED',
                machineType: 'e2-standard-4',
                privateIp: '10.240.0.2',
                publicIp: null,
                serviceAccount: 'orbit-sandbox-sa@state-dot-ai-prod.iam.gserviceaccount.com',
                idleMinutes: 60,
                schedules: [{ name: 'orbit-sandbox-auto-stop', vmStopSchedule: '0 19 * * *', timeZone: 'America/Los_Angeles' }],
                posture: { noPublicIp: true, shieldedVm: true, osLogin: true, dedicatedSa: true, cmek: false, confidentialCompute: false, hasSchedule: true, passed: true },
                metrics: { cpuPct: 1.5, memPct: 7.0, diskPct: 9.5, sampledAt: '2026-12-09T02:00:00Z' },
                cost: { hourlyUsd: 0.134, currentHourlyUsd: 0, monthly24x7Usd: 98, monthlyParkedEstUsd: 23 },
              },
            ],
            schedules: [{ name: 'orbit-sandbox-auto-stop', region: 'us-east4', status: 'ACTIVE', vmStopSchedule: '0 19 * * *', vmStartSchedule: '', timeZone: 'America/Los_Angeles' }],
            iapSessions: [{ timestamp: '2026-12-09 01:00:00', principal: 'analyst@dot.state.gov', method: 'SSH over IAP', target: 'orbit-cloud-sandbox', severity: 'INFO' }],
            auditEvents: [{ timestamp: '2026-12-09 01:05:00', stream: 'integrity', instanceId: '1001', severity: 'NOTICE', message: 'Shielded VM boot attestation: early=PASS, late=PASS' }],
            natTopDestinations: [{ destIp: '151.101.2.232', destPort: '443', connections: 3 }],
            warnings: [],
          };
        }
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
    let allowPopup = true;
    const openedUrls = [];
    sandbox.window = {
      location: {
        origin: 'https://sidecar.local',
        search: '?entrypoint=sidebar',
        reload: () => { events.reload++; },
      },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      sidecar: {
        agent: {
          startConversation: () => { events.prompt++; return Promise.resolve({ conversationId: 'conv-1' }); },
        },
        ui: {
          toggleConversation: () => { events.prompt++; },
          toggleAuxPane: () => { events.toggleAuxPane++; },
          openExternal: () => { events.openExternal++; },
        },
      },
      open: (u) => {
        events.openExternal++;
        openedUrls.push(String(u || ''));
        return allowPopup ? { opener: true } : null;
      },
      print: () => { events.print++; },
    };
    sandbox.URL = Object.assign(URL, { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} });

    const ctx = vm.createContext(sandbox);
    vm.runInContext(commonJs, ctx);
    for (const extraScript of ['clawy_live_ui.js', 'config_wizard_ui.js', 'mdm_settings_ui.js']) {
      const extraPath = path.join(dir, extraScript);
      if (fs.existsSync(extraPath)) {
        vm.runInContext(fs.readFileSync(extraPath, 'utf-8'), ctx);
      }
    }
    vm.runInContext(appJs, ctx);
    await flushMicrotasks();

    const headerTitle = document.getElementById('header-title').textContent;
    if (!headerTitle.includes(dotConfig.org.shortPrefix)) {
      throw new Error(`${sc.name}: expected dynamic prefix "${dotConfig.org.shortPrefix}", got "${headerTitle}"`);
    }
    if (rootEl.style.getPropertyValue('--brand-primary') !== dotConfig.brand.primaryHex) {
      throw new Error(`${sc.name}: Layer 3 --brand-primary override not applied`);
    }

    const ctaButtons = collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta'));
    let clicked = 0;
    for (const btn of ctaButtons) {
      const ctaId = btn.getAttribute('data-cta');
      if (ctaId === 'toggle-theme' || ctaId === 'refresh') continue;
      // Already-selected day/layer pills stay active when re-clicked; toggle others and re-click is verified below.
      if (btn.classList.contains('active') || btn.classList.contains('btn-primary')) continue;
      const snapState = () =>
        JSON.stringify(events) +
        '|' +
        document.getElementById('toast').textContent +
        '|' +
        document.getElementById('view-root').children.length +
        '|' +
        (document.getElementById('modal-root') ? document.getElementById('modal-root').className : '') +
        '|' +
        collect(body, (x) => x.getAttribute('data-bulletin-id')).map((x) => x.getAttribute('data-bulletin-id')).join(',') +
        '|' +
        collect(body, (x) => x.classList.contains('active') || x.classList.contains('btn-primary')).map((x) => x.getAttribute('data-cta') || x.textContent).join(',');
      const before = snapState();
      btn.click();
      await flushMicrotasks();
      const after = snapState();
      if (before === after) {
        throw new Error(`${sc.name}: CTA "${ctaId}" produced a silent no-op in sidebar mode`);
      }
      // If a checklist/overview CTA navigated to another tab, return to the first nav pill so remaining initial CTAs stay mounted in view.
      const firstNav = document.querySelectorAll('.nav-pill')[0];
      if (firstNav && !firstNav.classList.contains('active')) {
        firstNav.click();
        await flushMicrotasks();
      }
      clicked++;
    }
    if (events.toggleAuxPane < 1) {
      throw new Error(`${sc.name}: expected toggleAuxPane() cross-panel attempt with toast fallback`);
    }

    // Verify Orbit Preview unsandboxed browser download + Desktop popup-blocked fallback
    if (sc.name === 'Orbit Preview') {
      openedUrls.length = 0;
      events.saveDownload = 0;
      allowPopup = true;
      const dlBtn = collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'download-html')[0];
      if (!dlBtn) throw new Error('Orbit Preview: missing download-html button');
      dlBtn.click();
      await flushMicrotasks();
      if (!openedUrls.some((u) => u.includes('/download?id=0123456789abcdef01234567'))) {
        throw new Error(`Orbit Preview: Download HTML did not open unsandboxed /download?id=... helper (opened: ${openedUrls.join(', ')})`);
      }
      if (events.saveDownload !== 0) {
        throw new Error('Orbit Preview: browser download mode should not clutter host ~/Downloads automatically');
      }
      const saveHostBtn = collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'save-host-downloads')[0];
      if (!saveHostBtn) throw new Error('Orbit Preview: missing optional Save to Host ~/Downloads button in browser banner');
      saveHostBtn.click();
      await flushMicrotasks();
      if (events.saveDownload !== 1) {
        throw new Error('Orbit Preview: Save to Host ~/Downloads button did not POST /api/save-download');
      }
      // Now test Antigravity Desktop fallback (window.open returns null)
      allowPopup = false;
      const dlBtn2 = collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'download-html')[0];
      dlBtn2.click();
      await flushMicrotasks();
      if (events.saveDownload !== 2) {
        throw new Error('Orbit Preview: popup-blocked Desktop fallback did not POST /api/save-download');
      }
      allowPopup = true;
    }

    // Verify Orbit Admin Sandbox Fleet 2-step Wake/Park confirmation button is clickable (never disabled="false")
    if (sc.name === 'Orbit Admin') {
      const sbNav = document.querySelectorAll('.nav-pill').find((b) => b.getAttribute('data-tab') === 'sandboxes');
      if (!sbNav) throw new Error('Orbit Admin: missing sandboxes nav pill');
      sbNav.click();
      await flushMicrotasks();
      const wakeBtn = collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'wake-sandbox-orbit-cloud-sandbox')[0];
      if (!wakeBtn) throw new Error('Orbit Admin: missing wake-sandbox CTA in Sandbox Fleet');
      wakeBtn.click();
      await flushMicrotasks();
      const confirmBtn = collect(body, (n) => n.tagName === 'BUTTON' && n.getAttribute('data-cta') === 'confirm-sandbox-action')[0];
      if (!confirmBtn) throw new Error('Orbit Admin: missing confirm-sandbox-action button after clicking Wake VM');
      if (confirmBtn.disabled || confirmBtn.getAttribute('disabled') !== null) {
        throw new Error('Orbit Admin: confirm-sandbox-action button was erroneously disabled (disabled="false" regression)');
      }
      confirmBtn.click();
      await flushMicrotasks();
      if ((events.sandboxControl || 0) < 1) {
        throw new Error('Orbit Admin: clicking confirm-sandbox-action did not POST /api/sandboxes/control');
      }
    }

    // Verify smart version-aware Refresh reload trigger
    currentServerVersion = EXPECTED_VERSION + '-next';
    document.getElementById('btn-refresh').click();
    await flushMicrotasks();
    if (events.reload < 1) {
      throw new Error(`${sc.name}: Refresh did not call window.location.reload() on version bump`);
    }

    verifiedSummary.push(`${sc.name}(${clicked} CTAs)`);
  }

  // Real Node execution of buildState() across all 4 sidecar main.mjs modules + YAML folded-scalar check
  const stubUrl = 'orbit-stub:///sidecar_sdk';
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'sidecar_sdk') return { shortCircuit: true, url: stubUrl };
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === stubUrl) {
        return {
          shortCircuit: true,
          format: 'module',
          source: 'export class SidecarApp { page() {} api() {} async run() {} }\nexport class Response { constructor(body, opts) { this.body = body; this.opts = opts; } }\n',
        };
      }
      return nextLoad(url, context);
    },
  });

  const { parseSkillFrontmatter } = await import(pathToFileURL(path.join(REPO_ROOT, 'layer1-core', 'shared', 'sidecar_helpers.mjs')).href);
  const foldedTest = parseSkillFrontmatter('---\nname: test-folded\ndescription: >-\n  Audits spreadsheets cleanly.\n---\n');
  if (foldedTest.description !== 'Audits spreadsheets cleanly.') {
    throw new Error(`parseSkillFrontmatter failed to trim YAML >- indicator: got "${foldedTest.description}"`);
  }
  for (const relPlugin of PLUGIN_DIRS) {
    const sDir = path.join(REPO_ROOT, relPlugin, 'skills');
    for (const slug of fs.readdirSync(sDir).sort()) {
      const skFile = path.join(sDir, slug, 'SKILL.md');
      if (!fs.existsSync(skFile)) continue;
      const parsed = parseSkillFrontmatter(fs.readFileSync(skFile, 'utf-8'));
      if (/^[>|][+-]?(\s|$)/.test(parsed.description)) {
        throw new Error(`Unstripped YAML block indicator in parsed description for ${slug}: "${parsed.description.slice(0, 40)}"`);
      }
    }
  }
  for (const sc of SIDECARS) {
    const mod = await import(pathToFileURL(path.join(REPO_ROOT, sc.dir, 'main.mjs')).href);
    if (typeof mod.buildState !== 'function') {
      throw new Error(`${sc.name}: main.mjs must export buildState() for CI verification`);
    }
    const st = mod.buildState();
    if (!st || st.ok !== true || st.suiteVersion !== EXPECTED_VERSION || !st.agency || !st.agency.config) {
      throw new Error(`${sc.name}: buildState() failed validation (ok=${st && st.ok}, ver=${st && st.suiteVersion})`);
    }
    if (sc.name === 'Orbit Preview') {
      const helper = mod.buildDownloadHelperPage();
      if (!helper || !helper.html.includes('/api/download?id=') || !helper.headers['Content-Security-Policy'].includes("script-src 'sha256-")) {
        throw new Error('Orbit Preview: buildDownloadHelperPage() missing strict SHA-256 CSP or /api/download bridge');
      }
      const dlHeaders = mod.buildDownloadResponseHeaders(mod.sanitizeExportFilename('../bad name/report', 'Report'));
      if (dlHeaders['Content-Disposition'] !== 'attachment; filename="report.html"' || dlHeaders['X-Content-Type-Options'] !== 'nosniff') {
        throw new Error(`Orbit Preview: hardened download headers check failed (${JSON.stringify(dlHeaders)})`);
      }
    }
  }
  return verifiedSummary.join(', ') + ' + 4/4 buildState() ok';
});

// G10: Tier B Agency Hub security invariants
await gate('G10', 'Tier B Agency Hub security invariants', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tier-b-agency-hub', 'package.json'), 'utf-8'));
  if (Object.keys(pkg.dependencies || {}).length !== 0) throw new Error('tier-b-agency-hub must have 0 npm runtime dependencies');
  const srv = fs.readFileSync(path.join(REPO_ROOT, 'tier-b-agency-hub', 'src', 'server.mjs'), 'utf-8');
  if (!srv.includes("|| '127.0.0.1'")) throw new Error('server.mjs must default BIND_HOST to 127.0.0.1');
  if (srv.includes('express.static') || srv.includes('SimpleHTTPRequestHandler')) throw new Error('Whole-dir static handler forbidden');
  const df = fs.readFileSync(path.join(REPO_ROOT, 'tier-b-agency-hub', 'Dockerfile'), 'utf-8');
  if (!/^USER node$/m.test(df)) throw new Error('Dockerfile must drop root via USER node');
  for (const ig of ['.dockerignore', '.gcloudignore']) {
    const txt = fs.readFileSync(path.join(REPO_ROOT, 'tier-b-agency-hub', ig), 'utf-8');
    if (!txt.includes('.env')) throw new Error(`${ig} must exclude .env files`);
  }
  const dep = fs.readFileSync(path.join(REPO_ROOT, 'tier-b-agency-hub', 'deploy', 'deploy-cloudrun.sh'), 'utf-8');
  if (!dep.includes('--no-allow-unauthenticated') || !dep.includes('-compute@developer.gserviceaccount.com')) {
    throw new Error('deploy-cloudrun.sh missing IAP/SA guardrails');
  }
  return '0 deps, 127.0.0.1 default, USER node, ignore files & deploy guardrails ok';
});

// G11: catalog-manifest.json & dist/*.zip + .sha256 digest integrity
await gate('G11', 'catalog-manifest.json & dist/*.zip SHA-256 integrity', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'catalog-manifest.json'), 'utf-8'));
  if (manifest.releaseTag !== EXPECTED_TAG) throw new Error(`Expected releaseTag ${EXPECTED_TAG}`);
  if (manifest.bundles.length !== 5) throw new Error('Expected 5 modular bundles in dist/');
  const sumsPath = path.join(REPO_ROOT, 'dist', 'SHA256SUMS.txt');
  if (!fs.existsSync(sumsPath)) throw new Error('Missing dist/SHA256SUMS.txt');
  const sumsLines = fs.readFileSync(sumsPath, 'utf-8').trim().split(/\r?\n/).filter(Boolean);
  if (sumsLines.length !== manifest.bundles.length) {
    throw new Error(`Expected ${manifest.bundles.length} lines in dist/SHA256SUMS.txt, got ${sumsLines.length}`);
  }
  for (const b of manifest.bundles) {
    const zp = path.join(REPO_ROOT, b.file);
    const sp = `${zp}.sha256`;
    if (!fs.existsSync(zp) || !fs.existsSync(sp)) throw new Error(`Missing bundle or .sha256: ${b.file}`);
    const actual = crypto.createHash('sha256').update(fs.readFileSync(zp)).digest('hex');
    const sidecarHash = fs.readFileSync(sp, 'utf-8').trim().split(/\s+/)[0];
    if (actual !== b.sha256 || actual !== sidecarHash) throw new Error(`Digest mismatch for ${b.file}`);
    if (!sumsLines.includes(`${actual}  ${path.basename(b.file)}`)) {
      throw new Error(`dist/SHA256SUMS.txt missing verified entry for ${path.basename(b.file)}`);
    }
  }
  // Confirm shared files match canonical layer1-core/shared copies across all 4 sidecars
  const sharedDir = path.join(REPO_ROOT, 'layer1-core', 'shared');
  for (const f of fs.readdirSync(sharedDir)) {
    const canonical = crypto.createHash('sha256').update(fs.readFileSync(path.join(sharedDir, f))).digest('hex');
    for (const sc of SIDECARS) {
      const copy = path.join(REPO_ROOT, sc.dir, f);
      const copyHash = crypto.createHash('sha256').update(fs.readFileSync(copy)).digest('hex');
      if (copyHash !== canonical) throw new Error(`Out-of-sync shared file ${f} in ${sc.dir}; run build-release.mjs`);
    }
  }
  return `5 bundles & ${manifest.pluginCount} plugin manifests digest-verified`;
});

// G12: Git tag-bump guard
await gate('G12', 'Release tag-bump immutability guard', () => {
  if (!fs.existsSync(path.join(REPO_ROOT, '.git'))) {
    return 'skipped cleanly (repo not yet git-initialized)';
  }
  let tagExists = false;
  try {
    execFileSync('git', ['rev-parse', '-q', '--verify', `refs/tags/${EXPECTED_TAG}`], { cwd: REPO_ROOT, stdio: 'pipe' });
    tagExists = true;
  } catch {}
  if (!tagExists) {
    return `tag ${EXPECTED_TAG} not yet present (clean release slot)`;
  }
  const diff = execFileSync('git', ['diff', '--name-only', EXPECTED_TAG, 'HEAD', '--', 'layer1-core', 'layer2-packs'], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
  }).trim();
  if (diff && CHECK_TAG_BUMP) {
    throw new Error(`layer1-core/ or layer2-packs/ changed since pinned tag ${EXPECTED_TAG}; bump version & tag first:\n${diff}`);
  }
  return diff ? `note: changes exist since ${EXPECTED_TAG} (pass --check-tag-bump in CI to enforce)` : `matches tag ${EXPECTED_TAG}`;
});

const failed = results.filter((r) => !r.pass);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} gates passed.`);
if (failed.length > 0) process.exit(1);
