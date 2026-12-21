#!/usr/bin/env node
/**
 * Unit & DOM Tests for Orbit Kit v1.6.1 Deep Mind Science Layer 2 Pack (`orbit-pack-deepmind-science`):
 *   - All 40 skills present with valid ob-* YAML frontmatter & parseSkillFrontmatter parity
 *   - Security hardening checks: zero pipe-to-shell in ob-sci-uv, zero --bind 0.0.0.0 in ob-predictingthepast,
 *     umask 077 / chmod 600 in ob-sci-credentials, and zero un-prefixed `uv` / `credentials` skill refs
 *   - Upstream Apache-2.0 LICENSE, NOTICE, and SKILL_LICENSES.md preserved
 *   - Layer 3 agency_config_loader accepts `orbit-pack-deepmind-science` in `packs.verticalPacks`
 *   - Orbit Skills sidecar DOM renders the "Deep Mind Science" category bar & supports searching "Deep Mind Science"
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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

test('orbit-pack-deepmind-science bundles 40 valid ob-* skills with Apache-2.0 attribution files', () => {
  for (const req of ['plugin.json', 'LICENSE', 'NOTICE', 'SKILL_LICENSES.md', 'assets/logo.svg']) {
    assert.ok(fs.existsSync(path.join(PACK_DIR, req)), `Missing required file: ${req}`);
  }
  const pj = JSON.parse(fs.readFileSync(path.join(PACK_DIR, 'plugin.json'), 'utf-8'));
  assert.equal(pj.name, 'orbit-pack-deepmind-science');
  assert.equal(pj.displayName, 'Orbit Pack - Deep Mind Science');

  const dirs = fs.readdirSync(SKILLS_DIR).filter((d) => fs.lstatSync(path.join(SKILLS_DIR, d)).isDirectory()).sort();
  assert.equal(dirs.length, 40, `Expected 40 Deep Mind Science skills, found ${dirs.length}`);

  for (const slug of dirs) {
    assert.ok(slug.startsWith('ob-'), `Skill slug missing ob- prefix: ${slug}`);
    const mdPath = path.join(SKILLS_DIR, slug, 'SKILL.md');
    assert.ok(fs.existsSync(mdPath), `Missing SKILL.md in ${slug}`);
    const raw = fs.readFileSync(mdPath, 'utf-8');
    const parsed = parseSkillFrontmatter(raw);
    assert.equal(parsed.name, slug, `Frontmatter name mismatch in ${slug}`);
    assert.ok(parsed.description.length >= 20, `Description too short in ${slug}`);
    assert.ok(!/^[>|][+-]?(\s|$)/.test(parsed.description), `Unstripped YAML folded scalar in ${slug}`);
  }
});

test('orbit-pack-deepmind-science enforces Orbit security hardening patches and rewritten cross-refs', () => {
  const uvMd = fs.readFileSync(path.join(SKILLS_DIR, 'ob-sci-uv', 'SKILL.md'), 'utf-8');
  assert.ok(!/(?:curl|wget)[^\n`|]*\|\s*(?:ba|z)?sh/i.test(uvMd), 'ob-sci-uv must not recommend curl | sh');
  assert.ok(!/\birm\b[^\n`|]*\|\s*iex\b/i.test(uvMd), 'ob-sci-uv must not recommend irm | iex');
  assert.ok(uvMd.includes('brew install uv') && uvMd.includes('winget install'), 'ob-sci-uv should recommend auditable package managers');

  const ptpMd = fs.readFileSync(path.join(SKILLS_DIR, 'ob-predictingthepast', 'SKILL.md'), 'utf-8');
  assert.ok(!ptpMd.includes('--bind 0.0.0.0'), 'ob-predictingthepast must not expose http.server on 0.0.0.0');
  assert.ok(ptpMd.includes('Orbit Preview') && ptpMd.includes('127.0.0.1'), 'ob-predictingthepast must prefer Orbit Preview and loopback 127.0.0.1');

  const credMd = fs.readFileSync(path.join(SKILLS_DIR, 'ob-sci-credentials', 'SKILL.md'), 'utf-8');
  assert.ok(credMd.includes('umask 077') && credMd.includes('chmod 600'), 'ob-sci-credentials must enforce 0600 permissions on ~/.env');

  const mmseqsPy = path.join(SKILLS_DIR, 'ob-protein-sequence-similarity-search', 'scripts', 'mmseqs2_search.py');
  const mmseqsSrc = fs.readFileSync(mmseqsPy, 'utf-8');
  assert.ok(mmseqsSrc.includes('def extract_safe_a3m_members('), 'mmseqs2_search.py must define extract_safe_a3m_members()');
  assert.ok(!mmseqsSrc.includes('tar.extract('), 'mmseqs2_search.py must not call unfiltered tar.extract()');

  for (const slug of fs.readdirSync(SKILLS_DIR).sort()) {
    const mdPath = path.join(SKILLS_DIR, slug, 'SKILL.md');
    if (!fs.existsSync(mdPath)) continue;
    const txt = fs.readFileSync(mdPath, 'utf-8');
    assert.ok(!/Read the `uv` skill|the `uv` skill/i.test(txt), `Unrewritten uv skill reference in ${slug}`);
    assert.ok(!/the `credentials` skill|`credentials` skill/i.test(txt), `Unrewritten credentials skill reference in ${slug}`);
  }
});

test('mmseqs2_search.py extract_safe_a3m_members blocks symlink pivots, hardlinks, traversal, and non-a3m files', () => {
  const mmseqsPy = path.join(SKILLS_DIR, 'ob-protein-sequence-similarity-search', 'scripts', 'mmseqs2_search.py');
  execFileSync('python3', ['-m', 'py_compile', mmseqsPy], { stdio: 'pipe' });

  const pyTest = `
import importlib.util, io, os, sys, tarfile, tempfile, types

# Stub polite_http so mmseqs2_search imports cleanly under stdlib-only python3
fake_mod = types.ModuleType("polite_http")
fake_client_mod = types.ModuleType("polite_http.http_client")
class _DummyClient:
    def __init__(self, *a, **kw): pass
fake_client_mod.HttpClient = _DummyClient
fake_client_mod.HttpError = RuntimeError
fake_mod.http_client = fake_client_mod
sys.modules["polite_http"] = fake_mod
sys.modules["polite_http.http_client"] = fake_client_mod

spec = importlib.util.spec_from_file_location("mmseqs2_search", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

with tempfile.TemporaryDirectory() as outer:
    dest = os.path.join(outer, "extract")
    os.makedirs(dest)
    tar_path = os.path.join(outer, "crafted.tar.gz")
    outside_probe = os.path.join(outer, "pwned.a3m")

    def add_bytes(tf, name, data):
        ti = tarfile.TarInfo(name=name)
        ti.size = len(data)
        tf.addfile(ti, io.BytesIO(data))

    with tarfile.open(tar_path, "w:gz") as tf:
        # 1. Legitimate ColabFold regular files (including leading ./)
        add_bytes(tf, "uniref.a3m", b">q\\nMKT\\n")
        add_bytes(tf, "./bfd.mgnify30.metaeuk30.smag30.a3m", b">q\\nMKT\\n")
        # 2. Malicious symlink pivot + follow-up write
        sym = tarfile.TarInfo(name="pivot")
        sym.type = tarfile.SYMTYPE
        sym.linkname = outer
        tf.addfile(sym)
        add_bytes(tf, "pivot/pwned.a3m", b"BAD")
        # 3. Direct symlink masquerading as .a3m
        sym2 = tarfile.TarInfo(name="evil.a3m")
        sym2.type = tarfile.SYMTYPE
        sym2.linkname = "/etc/passwd"
        tf.addfile(sym2)
        # 4. Hardlink
        hl = tarfile.TarInfo(name="hard.a3m")
        hl.type = tarfile.LNKTYPE
        hl.linkname = "uniref.a3m"
        tf.addfile(hl)
        # 5. Traversal, absolute, backslash, Windows drive, non-.a3m
        add_bytes(tf, "../escape.a3m", b"BAD")
        add_bytes(tf, "sub/../../escape2.a3m", b"BAD")
        add_bytes(tf, "/tmp/abs.a3m", b"BAD")
        add_bytes(tf, "dir\\\\win.a3m", b"BAD")
        add_bytes(tf, "C:drive.a3m", b"BAD")
        add_bytes(tf, "payload.sh", b"#!/bin/sh\\n")

    extracted = mod.extract_safe_a3m_members(tar_path, dest)
    names = sorted(os.path.relpath(p, dest) for p in extracted)
    # Note: pivot/pwned.a3m is a regular file under a non-symlink subdir created inside dest (pivot symlink was never created!)
    assert not os.path.exists(outside_probe), "Symlink pivot wrote outside dest!"
    assert not os.path.exists(os.path.join(dest, "evil.a3m")), "Symlink .a3m must be skipped"
    assert not os.path.exists(os.path.join(dest, "hard.a3m")), "Hardlink .a3m must be skipped"
    assert not os.path.exists(os.path.join(dest, "payload.sh")), "Non-.a3m file must be skipped"
    assert "uniref.a3m" in names, f"Expected uniref.a3m, got {names}"
    assert "bfd.mgnify30.metaeuk30.smag30.a3m" in names, f"Expected bfd file, got {names}"
    assert not any("escape" in n or "abs" in n or "win" in n or "drive" in n for n in names), f"Unsafe entry extracted: {names}"
print("TAR_SECURITY_TEST_OK")
`;
  const out = execFileSync('python3', ['-c', pyTest, mmseqsPy], { encoding: 'utf-8' });
  assert.ok(out.includes('TAR_SECURITY_TEST_OK'));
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

test('Orbit Skills sidecar renders the Deep Mind Science category and supports searching by category name', async () => {
  const skillsDir = path.join(REPO_ROOT, 'layer1-core', 'orbit-onboarding', 'sidecars', 'orbit-skills');
  const html = fs.readFileSync(path.join(skillsDir, 'index.html'), 'utf-8');
  const commonJs = fs.readFileSync(path.join(REPO_ROOT, 'layer1-core', 'shared', 'sidecar_common.js'), 'utf-8');
  const appJs = fs.readFileSync(path.join(skillsDir, 'app.js'), 'utf-8');
  const verMatch = html.match(/data-version=["']([^"']+)["']/);
  const suiteVersion = verMatch ? verMatch[1] : '1.6.1';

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
      { slug: 'ob-daily-brief', command: '/ob-daily-brief', description: 'Morning brief', plugin: 'orbit-onboarding', layer: 'layer1', enabled: true },
      { slug: 'ob-alphafold-database-fetch-and-analyze', command: '/ob-alphafold-database-fetch-and-analyze', description: 'AlphaFold structure analysis', plugin: 'orbit-pack-deepmind-science', layer: 'layer2', enabled: true },
      { slug: 'ob-pubmed-database', command: '/ob-pubmed-database', description: 'PubMed literature search', plugin: 'orbit-pack-deepmind-science', layer: 'layer2', enabled: true },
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
  vm.runInContext(appJs, ctx);
  await new Promise((r) => setImmediate(() => setImmediate(r)));

  const headers = collect(body, (n) => n.tagName === 'H3' && n.classList.contains('section-title')).map((n) => n.textContent);
  assert.ok(headers.includes('Deep Mind Science'), `Expected "Deep Mind Science" section header, got: ${headers.join(', ')}`);

  // Verify searching "Deep Mind Science" filters strictly to the Deep Mind Science skills
  const searchInput = doc.getElementById('skills-search-input');
  assert.ok(searchInput, 'Expected #skills-search-input');
  searchInput.dispatch('input', { target: { value: 'Deep Mind Science' } });
  const visibleCmds = collect(body, (n) => n.classList.contains('skill-cmd')).map((n) => n.textContent);
  assert.deepEqual(visibleCmds, ['/ob-alphafold-database-fetch-and-analyze', '/ob-pubmed-database']);
});
