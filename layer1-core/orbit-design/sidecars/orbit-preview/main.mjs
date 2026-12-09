#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import { loadAgencyConfig } from './agency_config_loader.mjs';
import { buildInlinedSidecarHtml } from './sidecar_html_inliner.mjs';
import { getConfigRoot, getDataRoot, isNonSymlinkDir, isNonSymlinkFile, readPluginVersion, resolveActiveProjectId } from './sidecar_helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const DELIVERABLES_ROOT = path.join(getDataRoot(), 'deliverables');
const REGISTRY_FILE = path.join(getConfigRoot(), 'plugin_data', 'orbit-design', 'deliverables.json');
const SAFE_ID_RE = /^[a-f0-9]{24}$/;
const MAX_HTML_BYTES = 15 * 1024 * 1024;
const MAX_ITEMS = 80;
const SKIP_FILES = new Set(['preview_panel_demo.html', 'twin_vault_skills_preview.html']);
const SCRATCH_HTML_RE = /(standalone|deck|flyer|preview|dashboard)\.html$/i;
const GENERIC_TITLES = new Set(['', 'document', 'dashboard', 'dashboard studio', 'slides', 'presentation', 'untitled', 'preview']);

function decodeEntities(str) {
  return String(str || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;|&#8212;/gi, ' - ')
    .replace(/&ndash;|&#8211;/gi, '-')
    .replace(/&middot;|&#183;/gi, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
}

function humanizeName(fileName) {
  const base = path.basename(fileName, '.html')
    .replace(/_(dashboard|slides|flyer|ttx|field_ops)?_?preview$/i, '')
    .replace(/-standalone$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!base) return 'HTML Deliverable';
  return base.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function readHead(filePath, maxBytes = 24576) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(maxBytes);
    const n = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, n).toString('utf-8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function classifyAndTitle(filePath) {
  const name = path.basename(filePath);
  const lower = name.toLowerCase();
  const head = readHead(filePath);
  const headLower = head.toLowerCase();
  let title = '';
  if (headLower.includes('id="initial-data"')) {
    const cfgMatch = head.match(/"title"\s*:\s*"([^"]{3,160})"/);
    if (cfgMatch && cfgMatch[1]) {
      const cand = decodeEntities(cfgMatch[1]);
      if (!GENERIC_TITLES.has(cand.toLowerCase())) title = cand;
    }
  }
  if (!title) {
    const tm = head.match(/<title[^>]*>([\s\S]{1,180}?)<\/title>/i);
    if (tm) {
      const candidate = decodeEntities(tm[1]);
      if (!GENERIC_TITLES.has(candidate.toLowerCase())) title = candidate;
    }
  }
  if (!title) title = humanizeName(name);

  let kind = 'other';
  if (lower.includes('slide') || lower.includes('deck') || headLower.includes('speaker notes')) {
    kind = 'slides';
  } else if (
    lower.includes('dash') ||
    lower.includes('command') ||
    lower.includes('portfolio') ||
    lower.includes('kpi') ||
    lower.includes('tracker') ||
    lower.includes('metric') ||
    lower.includes('ops_kit') ||
    lower.includes('ops-kit') ||
    headLower.includes('id="initial-data"') ||
    headLower.includes('customize layout')
  ) {
    kind = 'dashboard';
  } else if (lower.includes('flyer') || lower.includes('memo') || lower.includes('brief') || lower.includes('notice')) {
    kind = 'flyer';
  }
  return { title: title.slice(0, 120), kind };
}

function getBrainRoots() {
  const candidates = [];
  if (process.env.ANTIGRAVITY_BRAIN_DIR && process.env.ANTIGRAVITY_BRAIN_DIR.trim()) {
    candidates.push(process.env.ANTIGRAVITY_BRAIN_DIR.trim());
  }
  const execDataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '';
  if (execDataDir) {
    const marker = path.sep + 'sidecar_data' + path.sep;
    const idx = execDataDir.indexOf(marker);
    if (idx > 0) {
      candidates.push(path.join(execDataDir.slice(0, idx), 'brain'));
    } else {
      candidates.push(path.join(path.resolve(execDataDir, '..', '..', '..', '..'), 'brain'));
      candidates.push(path.join(path.resolve(execDataDir, '..', '..', '..'), 'brain'));
    }
  }
  if (process.env.ANTIGRAVITY_APP_DATA_DIR && process.env.ANTIGRAVITY_APP_DATA_DIR.trim()) {
    candidates.push(path.join(process.env.ANTIGRAVITY_APP_DATA_DIR.trim(), 'brain'));
  }
  if (process.env.ANTIGRAVITY_BRAIN_ISOLATED !== '1') {
    const home = os.homedir();
    candidates.push(path.join(home, '.gemini', 'antigravity', 'brain'));
    candidates.push(path.join(home, '.gemini', 'jetski', 'brain'));
  }

  const seenReal = new Set();
  const roots = [];
  for (const raw of candidates) {
    if (!raw || !isNonSymlinkDir(raw)) continue;
    try {
      const real = fs.realpathSync(raw);
      if (seenReal.has(real)) continue;
      seenReal.add(real);
      roots.push(real);
    } catch {}
  }
  return roots;
}

export function discoverDeliverables() {
  const byPath = new Map();
  const addFile = (fullPath, source, folderLabel, allowedRoot = '') => {
    const base = path.basename(fullPath);
    if (!base || base.startsWith('.') || SKIP_FILES.has(base) || !base.toLowerCase().endsWith('.html')) return false;
    if (!isNonSymlinkFile(fullPath)) return false;
    let real;
    let st;
    try {
      real = fs.realpathSync(fullPath);
      if (allowedRoot && !real.startsWith(allowedRoot + path.sep)) return false;
      if (byPath.has(real)) return true;
      st = fs.lstatSync(real);
    } catch {
      return false;
    }
    if (st.size < 64 || st.size > MAX_HTML_BYTES) return false;
    const id = crypto.createHash('sha256').update(real, 'utf-8').digest('hex').slice(0, 24);
    const { title, kind } = classifyAndTitle(real);
    const tsMs = Math.max(st.mtimeMs || 0, st.birthtimeMs || 0);
    byPath.set(real, {
      id,
      fullPath: real,
      name: base,
      title,
      kind,
      source,
      folderLabel,
      bytes: st.size,
      updatedIso: new Date(tsMs).toISOString(),
    });
    return true;
  };

  // 1. Orbit deliverables folder
  if (isNonSymlinkDir(DELIVERABLES_ROOT)) {
    const realDeliv = fs.realpathSync(DELIVERABLES_ROOT);
    for (const f of fs.readdirSync(realDeliv)) {
      addFile(path.join(realDeliv, f), 'Deliverables', 'orbit-kit/deliverables', realDeliv);
    }
  }

  // 2. Orbit design scaffold registry (`~/.gemini/config/plugin_data/orbit-design/deliverables.json`)
  if (isNonSymlinkFile(REGISTRY_FILE)) {
    try {
      const raw = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf-8').replace(/^\uFEFF/, ''));
      const entries = Array.isArray(raw) ? raw : Array.isArray(raw && raw.deliverables) ? raw.deliverables : [];
      const homeReal = fs.realpathSync(os.homedir());
      for (const item of entries.slice(0, 100)) {
        const cand = item && (item.standalonePath || item.htmlPath || item.path);
        if (typeof cand === 'string' && cand.trim()) {
          addFile(cand.trim(), 'Registered', 'orbit-design', homeReal);
        }
      }
    } catch {}
  }

  // 3. Conversation artifact roots (`<brain>/<convId>/*.html` + bounded scratch fallback)
  for (const brainRoot of getBrainRoots()) {
    let convEntries = [];
    try {
      convEntries = fs.readdirSync(brainRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const conv of convEntries) {
      if (!conv.isDirectory() || conv.isSymbolicLink() || conv.name.startsWith('.')) continue;
      const convDir = path.join(brainRoot, conv.name);
      let entries = [];
      try {
        entries = fs.readdirSync(convDir, { withFileTypes: true });
      } catch {
        continue;
      }
      let hitsInConv = 0;
      for (const ent of entries) {
        if (!ent.isFile() || ent.isSymbolicLink()) continue;
        if (addFile(path.join(convDir, ent.name), 'Artifact', conv.name.slice(0, 8), brainRoot)) {
          hitsInConv++;
        }
      }
      if (hitsInConv === 0) {
        const scratchDir = path.join(convDir, 'scratch');
        if (!isNonSymlinkDir(scratchDir)) continue;
        let sEntries = [];
        try {
          sEntries = fs.readdirSync(scratchDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const se of sEntries) {
          if (se.isSymbolicLink() || se.name.startsWith('.')) continue;
          const sePath = path.join(scratchDir, se.name);
          if (se.isFile() && SCRATCH_HTML_RE.test(se.name)) {
            addFile(sePath, 'Scratch', conv.name.slice(0, 8), brainRoot);
          } else if (se.isDirectory()) {
            try {
              for (const sf of fs.readdirSync(sePath, { withFileTypes: true })) {
                if (sf.isFile() && !sf.isSymbolicLink() && SCRATCH_HTML_RE.test(sf.name)) {
                  addFile(path.join(sePath, sf.name), 'Scratch', conv.name.slice(0, 8), brainRoot);
                }
              }
            } catch {}
          }
        }
      }
    }
  }

  // 4. Bounded depth-2 ~/workspace fallback (catches Wave 4 Cloud Sandbox & desktop workspace deliverables)
  if (process.env.ANTIGRAVITY_BRAIN_ISOLATED !== '1') {
    const wsDir = path.join(os.homedir(), 'workspace');
    if (isNonSymlinkDir(wsDir)) {
      try {
        const realWs = fs.realpathSync(wsDir);
        const topEntries = fs.readdirSync(realWs, { withFileTypes: true }).slice(0, 60);
        for (const ent of topEntries) {
          if (ent.isSymbolicLink() || ent.name.startsWith('.') || ent.name === 'node_modules') continue;
          const p = path.join(realWs, ent.name);
          if (ent.isFile() && ent.name.toLowerCase().endsWith('.html')) {
            addFile(p, 'Workspace', 'workspace', realWs);
          } else if (ent.isDirectory()) {
            try {
              for (const sub of fs.readdirSync(p, { withFileTypes: true }).slice(0, 40)) {
                if (sub.isFile() && !sub.isSymbolicLink() && SCRATCH_HTML_RE.test(sub.name)) {
                  addFile(path.join(p, sub.name), 'Workspace', `workspace/${ent.name}`, realWs);
                }
              }
            } catch {}
          }
        }
      } catch {}
    }
  }

  const list = Array.from(byPath.values())
    .sort((a, b) => b.updatedIso.localeCompare(a.updatedIso))
    .slice(0, MAX_ITEMS);
  const byId = new Map(list.map((item) => [item.id, item]));
  return { list, byId };
}

export function buildState() {
  const { list } = discoverDeliverables();
  return {
    ok: true,
    suiteVersion: readPluginVersion(PLUGIN_ROOT),
    activeProjectId: resolveActiveProjectId(loadAgencyConfig({ configDir: getConfigRoot() })),
    deliverablesRoot: DELIVERABLES_ROOT,
    agency: loadAgencyConfig({ configDir: getConfigRoot() }),
    files: list.map(({ fullPath: _omit, ...pub }) => pub),
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const app = new SidecarApp();
  app.page('/', () => buildInlinedSidecarHtml(__dirname, ['sidecar_common.js', 'app.js']));
  app.api('/styles.css', () => new Response(fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf-8'), { contentType: 'text/css; charset=utf-8' }), 'GET');
  app.api('/api/state', () => buildState(), 'GET');

  app.api('/api/deliverable/read', (data) => {
    const id = String((data && data.id) || '').trim();
    if (!SAFE_ID_RE.test(id)) {
      return new Response(JSON.stringify({ ok: false, error: 'Invalid artifact identifier' }), { contentType: 'application/json', status: 400 });
    }
    const { byId } = discoverDeliverables();
    const entry = byId.get(id);
    if (!entry || !isNonSymlinkFile(entry.fullPath)) {
      return new Response(JSON.stringify({ ok: false, error: 'Artifact not found' }), { contentType: 'application/json', status: 404 });
    }
    const st = fs.lstatSync(entry.fullPath);
    if (st.size > MAX_HTML_BYTES) {
      return new Response(JSON.stringify({ ok: false, error: 'Artifact exceeds 15 MB cap' }), { contentType: 'application/json', status: 413 });
    }
    return { ok: true, id: entry.id, name: entry.name, title: entry.title, html: fs.readFileSync(entry.fullPath, 'utf-8') };
  }, 'POST');

  await app.run();
}
