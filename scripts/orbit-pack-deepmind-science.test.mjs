#!/usr/bin/env node
/**
 * Unit & DOM Tests for Orbit Kit v1.6.2 Curated Deep Mind Science Pack (5 skills)
 * & New Layer 1 Visual/Orchestrator Skills (ob-avatar, ob-theme, ob-nano-banana-3, Gemini Helium):
 *   - Exactly 5 curated skills in orbit-pack-deepmind-science with valid ob-* frontmatter
 *   - Inline auditable uv & safe .env instructions (zero pipe-to-shell, zero dead ob-sci-* refs)
 *   - Upstream Apache-2.0 LICENSE, NOTICE, and trimmed SKILL_LICENSES.md preserved
 *   - New Layer 1 skills (ob-avatar, ob-theme, ob-nano-banana-3) + sanitized Matrix SVGs + Gemini Helium orchestrator guide
 *   - Orbit Skills sidecar DOM renders "Deep Mind Science" category and bespoke research/avatar/theme/image thumbnails
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { ALLOWED_VERTICAL_PACKS, sanitizeAgencyConfig } from '../layer1-core/shared/agency_config_loader.mjs';
import { LAYER2_PLUGINS, parseSkillFrontmatter } from '../layer1-core/shared/sidecar_helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PACK_DIR = path.join(REPO_ROOT, 'layer2-packs', 'orbit-pack-deepmind-science');
const SKILLS_DIR = path.join(PACK_DIR, 'skills');
const DESIGN_SKILLS_DIR = path.join(REPO_ROOT, 'layer1-core', 'orbit-design', 'skills');
const ONBOARD_SKILLS_DIR = path.join(REPO_ROOT, 'layer1-core', 'orbit-onboarding', 'skills');

const EXPECTED_SCIENCE_SKILLS = [
  'ob-clinical-trials-database',
  'ob-literature-search-arxiv',
  'ob-literature-search-openalex',
  'ob-openfda-database',
  'ob-pubmed-database',
];

test('orbit-pack-deepmind-science bundles exactly the 5 curated ob-* research/health skills with Apache-2.0 attribution', () => {
  for (const req of ['plugin.json', 'LICENSE', 'NOTICE', 'SKILL_LICENSES.md', 'assets/logo.svg']) {
    assert.ok(fs.existsSync(path.join(PACK_DIR, req)), `Missing required file: ${req}`);
  }
  const pj = JSON.parse(fs.readFileSync(path.join(PACK_DIR, 'plugin.json'), 'utf-8'));
  assert.equal(pj.name, 'orbit-pack-deepmind-science');
  assert.equal(pj.displayName, 'Orbit Pack - Deep Mind Science');
  assert.ok(Array.isArray(pj.suggestedPrompts) && pj.suggestedPrompts.length <= 3, 'suggestedPrompts must have <= 3 items');

  const dirs = fs.readdirSync(SKILLS_DIR).filter((d) => fs.lstatSync(path.join(SKILLS_DIR, d)).isDirectory()).sort();
  assert.deepEqual(dirs, EXPECTED_SCIENCE_SKILLS, `Expected 5 curated Deep Mind Science skills, found ${dirs.join(', ')}`);

  for (const slug of dirs) {
    const mdPath = path.join(SKILLS_DIR, slug, 'SKILL.md');
    assert.ok(fs.existsSync(mdPath), `Missing SKILL.md in ${slug}`);
    const raw = fs.readFileSync(mdPath, 'utf-8');
    const parsed = parseSkillFrontmatter(raw);
    assert.equal(parsed.name, slug, `Frontmatter name mismatch in ${slug}`);
    assert.ok(parsed.description.length >= 20, `Description too short in ${slug}`);
    assert.ok(!/^[>|][+-]?(\s|$)/.test(parsed.description), `Unstripped YAML folded scalar in ${slug}`);
  }
});

test('orbit-pack-deepmind-science inlines auditable uv & safe .env rules with zero dead cross-refs', () => {
  for (const slug of EXPECTED_SCIENCE_SKILLS) {
    const txt = fs.readFileSync(path.join(SKILLS_DIR, slug, 'SKILL.md'), 'utf-8');
    assert.ok(txt.includes('brew install uv') && txt.includes('winget install'), `Missing auditable uv install guidance in ${slug}`);
    assert.ok(!txt.includes('ob-sci-uv'), `Dead ob-sci-uv reference in ${slug}`);
    assert.ok(!txt.includes('ob-sci-credentials'), `Dead ob-sci-credentials reference in ${slug}`);
    assert.ok(!/Read the `uv` skill|the `uv` skill/i.test(txt), `Unrewritten uv skill reference in ${slug}`);
    assert.ok(!/the `credentials` skill|`credentials` skill/i.test(txt), `Unrewritten credentials skill reference in ${slug}`);
  }
  const licTable = fs.readFileSync(path.join(PACK_DIR, 'SKILL_LICENSES.md'), 'utf-8');
  for (const slug of EXPECTED_SCIENCE_SKILLS) {
    assert.ok(licTable.includes(slug), `SKILL_LICENSES.md missing ${slug}`);
  }
  assert.ok(!licTable.includes('ob-pymol') && !licTable.includes('ob-jaspar-database'), 'SKILL_LICENSES.md still lists dropped skills');
});

test('v1.6.2 Layer 1 additions (ob-avatar, ob-theme, ob-nano-banana-3) and Gemini Helium orchestrator guide are valid and sanitized', () => {
  for (const slug of ['ob-avatar', 'ob-theme', 'ob-nano-banana-3']) {
    const mdPath = path.join(DESIGN_SKILLS_DIR, slug, 'SKILL.md');
    assert.ok(fs.existsSync(mdPath), `Missing SKILL.md for ${slug}`);
    const parsed = parseSkillFrontmatter(fs.readFileSync(mdPath, 'utf-8'));
    assert.equal(parsed.name, slug);
    assert.ok(parsed.description.length >= 40);
  }

  // Verify ob-avatar offline template has zero unsafe DOM sinks and zero localStorage/sessionStorage
  const avatarTpl = fs.readFileSync(path.join(DESIGN_SKILLS_DIR, 'ob-avatar', 'assets', 'avatar-studio-template.html'), 'utf-8');
  assert.ok(!/\.(?:innerHTML|outerHTML)\s*=|\binsertAdjacentHTML\s*\(|\bdocument\.write\s*\(|\blocalStorage\b|\bsessionStorage\b/.test(avatarTpl),
    'avatar-studio-template.html must not use unsafe DOM sinks or browser storage');
  assert.ok(avatarTpl.includes('prefers-reduced-motion') && avatarTpl.includes('{{AVATAR_NAME}}'));

  // Verify ob-theme Matrix preset JSON + sanitized animated SVGs
  const matrixJson = JSON.parse(fs.readFileSync(path.join(DESIGN_SKILLS_DIR, 'ob-theme', 'references', 'matrix-rain.json'), 'utf-8'));
  assert.equal(matrixJson.id, 'matrix-digital-rain');
  assert.equal(matrixJson.seeds.background, '#020603');
  for (const svgName of ['matrix-home.svg', 'matrix-chat.svg', 'matrix-chat-column.svg']) {
    const svgPath = path.join(DESIGN_SKILLS_DIR, 'ob-theme', 'assets', svgName);
    assert.ok(fs.existsSync(svgPath), `Missing ob-theme asset ${svgName}`);
    const svgTxt = fs.readFileSync(svgPath, 'utf-8');
    assert.ok(svgTxt.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), `Invalid root svg in ${svgName}`);
    assert.ok(!/<script/i.test(svgTxt), `Forbidden <script> in ${svgName}`);
    assert.ok(!/pfisher|peterfisher/i.test(svgTxt), `Personal identifier leaked in ${svgName}`);
  }

  // Verify ob-orchestrator-guide and ob-model-guide highlight Gemini Helium
  const orchMd = fs.readFileSync(path.join(ONBOARD_SKILLS_DIR, 'ob-orchestrator-guide', 'SKILL.md'), 'utf-8');
  assert.ok(orchMd.includes('Gemini Helium') && orchMd.includes('Orchestrator Settings') && orchMd.includes('gemini-helium-xhigh'));
  const modelMd = fs.readFileSync(path.join(ONBOARD_SKILLS_DIR, 'ob-model-guide', 'SKILL.md'), 'utf-8');
  assert.ok(modelMd.includes('Gemini Helium') && modelMd.includes('gemini-helium-xhigh'));
});

test('Layer 2 allowlists and Layer 3 agency_config_loader accept orbit-pack-deepmind-science', () => {
  assert.ok(LAYER2_PLUGINS.has('orbit-pack-deepmind-science'));
  assert.ok(ALLOWED_VERTICAL_PACKS.has('orbit-pack-deepmind-science'));
  const validated = sanitizeAgencyConfig({
    schemaVersion: '1.0',
    packs: {
      verticalPacks: ['orbit-pack-gov', 'orbit-pack-deepmind-science', 'unknown-pack'],
    },
  });
  assert.deepEqual(validated.packs.verticalPacks, ['orbit-pack-gov', 'orbit-pack-deepmind-science']);
});

test('Orbit Skills sidecar renders Deep Mind Science category & bespoke preview kinds for avatar/theme/image/science', async () => {
  const skillsDir = path.join(REPO_ROOT, 'layer1-core', 'orbit-onboarding', 'sidecars', 'orbit-skills');
  const html = fs.readFileSync(path.join(skillsDir, 'index.html'), 'utf-8');
  const commonJs = fs.readFileSync(path.join(REPO_ROOT, 'layer1-core', 'shared', 'sidecar_common.js'), 'utf-8');
  const appJs = fs.readFileSync(path.join(skillsDir, 'app.js'), 'utf-8');
  const verMatch = html.match(/data-version=["']([^"']+)["']/);
  const suiteVersion = verMatch ? verMatch[1] : '1.6.2';

  class FakeClassList {
    constructor(n) { this.n = n; this.set = new Set(); }
    syncFrom(s) { this.set = new Set(String(s || '').split(/\s+/).filter(Boolean)); }
    add(...c) { c.forEach((x) => this.set.add(x)); this.n._className = [...this.set].join(' '); }
    remove(...c) { c.forEach((x) => this.set.delete(x)); this.n._className = [...this.set].join(' '); }
    toggle(c, f) { const on = f === undefined ? !this.set.has(c) : Boolean(f); if (on) this.add(c); else this.remove(c); return on; }
    contains(c) { return this.set.has(c); }
  }
  class FakeNode {
    constructor(tag) {
      this.tagName = String(tag || 'DIV').toUpperCase();
      this.id = '';
      this.attrs = {};
      this._className = '';
      this.classList = new FakeClassList(this);
      this.style = { _p: {}, setProperty(k, v) { this._p[k] = String(v); }, getPropertyValue(k) { return this._p[k] || ''; } };
      this.children = [];
      this.listeners = {};
      this.textContent = '';
      this.value = '';
      this.checked = false;
    }
    get className() { return this._className; }
    set className(v) { this._className = String(v || ''); this.classList.syncFrom(this._className); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); if (k === 'class') this.className = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    appendChild(ch) { if (ch) this.children.push(ch); return ch; }
    replaceChildren(...items) { this.children = []; items.forEach((i) => this.appendChild(i)); }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    dispatch(ev, payload) { for (const fn of this.listeners[ev] || []) fn(payload); }
  }
  function collect(root, pred, out = []) {
    if (pred(root)) out.push(root);
    for (const c of root.children || []) collect(c, pred, out);
    return out;
  }

  const rootEl = new FakeNode('html');
  rootEl.setAttribute('data-version', suiteVersion);
  const body = new FakeNode('body');
  rootEl.appendChild(body);
  const byId = new Map();
  for (const m of html.matchAll(/<(button|div|h1|p|span|main)\b([^>]*)>/gi)) {
    const n = new FakeNode(m[1]);
    for (const am of m[2].matchAll(/([a-z0-9-]+)=["']([^"']*)["']/gi)) n.setAttribute(am[1], am[2]);
    if (n.id) byId.set(n.id, n);
    body.appendChild(n);
  }

  const payload = {
    ok: true,
    suiteVersion,
    agency: { config: { org: { displayName: 'Research Lab', shortPrefix: 'Orbit' }, brand: { primaryHex: '#053254', goldHex: '#D5A245', rustHex: '#C1452C' } }, source: 'default' },
    skills: [
      { slug: 'ob-avatar', command: '/ob-avatar', description: 'AI Avatar Studio', plugin: 'orbit-design', layer: 'layer1', enabled: true },
      { slug: 'ob-theme', command: '/ob-theme', description: 'Custom Matrix & Agency Themes', plugin: 'orbit-design', layer: 'layer1', enabled: true },
      { slug: 'ob-nano-banana-3', command: '/ob-nano-banana-3', description: 'Nano Banana 3 Asset Studio', plugin: 'orbit-design', layer: 'layer1', enabled: true },
      { slug: 'ob-literature-search-arxiv', command: '/ob-literature-search-arxiv', description: 'arXiv literature search', plugin: 'orbit-pack-deepmind-science', layer: 'layer2', enabled: true },
      { slug: 'ob-openfda-database', command: '/ob-openfda-database', description: 'openFDA recalls and safety', plugin: 'orbit-pack-deepmind-science', layer: 'layer2', enabled: true },
    ],
    clawyMascotDataUri: '',
    liveStatus: { ready: false },
  };

  const doc = {
    documentElement: rootEl,
    body,
    activeElement: null,
    createElement: (t) => new FakeNode(t),
    createElementNS: (_ns, t) => new FakeNode(t),
    createTextNode: (t) => { const n = new FakeNode('#text'); n.textContent = String(t); return n; },
    getElementById: (id) => byId.get(id) || collect(body, (x) => x.id === id)[0] || null,
    querySelectorAll: () => [],
  };
  const ctx = vm.createContext({
    console,
    URL,
    URLSearchParams,
    setTimeout: () => 1,
    clearTimeout: () => {},
    document: doc,
    window: {
      location: { origin: 'https://sidecar.local', search: '?entrypoint=sidebar', reload() {} },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    },
    fetch: () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(payload)), json: () => Promise.resolve(payload) }),
  });

  vm.runInContext(commonJs, ctx);
  assert.equal(ctx.window.OrbitUI.pickPreviewKind('ob-avatar'), 'avatar');
  assert.equal(ctx.window.OrbitUI.pickPreviewKind('ob-theme'), 'theme');
  assert.equal(ctx.window.OrbitUI.pickPreviewKind('ob-nano-banana-3'), 'image');
  assert.equal(ctx.window.OrbitUI.pickPreviewKind('ob-openfda-database'), 'science');
  assert.equal(ctx.window.OrbitUI.pickPreviewKind('ob-clinical-trials-database'), 'science');
  assert.equal(ctx.window.OrbitUI.pickPreviewKind('ob-pubmed-database'), 'science');

  vm.runInContext(appJs, ctx);
  await new Promise((r) => setImmediate(() => setImmediate(r)));

  const headers = collect(body, (n) => n.tagName === 'H3' && n.classList.contains('section-title')).map((n) => n.textContent);
  assert.ok(headers.includes('Deep Mind Science'), `Expected "Deep Mind Science" section header, got: ${headers.join(', ')}`);

  const searchInput = doc.getElementById('skills-search-input');
  assert.ok(searchInput, 'Expected #skills-search-input');
  searchInput.dispatch('input', { target: { value: 'Deep Mind Science' } });
  const visibleCmds = collect(body, (n) => n.classList.contains('skill-cmd')).map((n) => n.textContent);
  assert.deepEqual(visibleCmds, ['/ob-literature-search-arxiv', '/ob-openfda-database']);
});
