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

const PREVIEW_BRIDGE_SCRIPT =
  '<script>(function(){if(window.__orbitPreviewBridge)return;window.__orbitPreviewBridge=true;document.addEventListener("click",function(ev){var btn=ev.target&&ev.target.closest?ev.target.closest("button,a"):null;if(!btn)return;var id=btn.id||"";var txt=(btn.textContent||"").trim().toLowerCase();var action="";if(id==="downloadHtmlBtn"||id==="btn-download"||txt.indexOf("open / download html")!==-1||txt.indexOf("download html")!==-1){action="download";}else if(id==="printViewBtn"||id==="btn-print"||txt==="print view"||txt.indexOf("print / save as pdf")!==-1||txt.indexOf("print / pdf")!==-1||txt.indexOf("print / save pdf")!==-1||txt.indexOf("save as pdf")!==-1||txt.indexOf("save pdf")!==-1||txt.indexOf("export pdf")!==-1){action="print";}if(action&&window.parent&&window.parent!==window){ev.preventDefault();ev.stopImmediatePropagation();window.parent.postMessage({type:"orbit-preview-action",action:action},"*");}},true);})();</script>';

const AUTOPRINT_SCRIPT =
  '<script>window.addEventListener("load",function(){setTimeout(function(){try{window.print();}catch(_){}},220);});</script>';

export const RAW_HTML_SECURITY_HEADERS = {
  'Content-Security-Policy':
    "sandbox allow-scripts allow-forms allow-downloads allow-modals; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src data: https:; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function injectBeforeBodyEnd(html, snippet) {
  const s = String(html || '');
  const idx = s.lastIndexOf('</body>');
  if (idx !== -1) {
    return s.slice(0, idx) + snippet + s.slice(idx);
  }
  return s + snippet;
}

export function sanitizeExportFilename(rawName, fallbackTitle) {
  const base = path.basename(String(rawName || '')).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  let name = base;
  if (!name || name === '.html') {
    const slug = String(fallbackTitle || 'orbit-deliverable')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    name = (slug || 'orbit-deliverable') + '.html';
  }
  if (!name.toLowerCase().endsWith('.html')) {
    name += '.html';
  }
  return name.slice(0, 120);
}

export function buildDownloadResponseHeaders(safeName) {
  return {
    'Content-Disposition': `attachment; filename="${safeName}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Referrer-Policy': 'no-referrer',
  };
}

export function saveHtmlToUserDownloads(html, safeFilename, downloadsRoot = path.join(os.homedir(), 'Downloads')) {
  if (fs.existsSync(downloadsRoot)) {
    const st = fs.lstatSync(downloadsRoot);
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw new Error('Downloads folder is not a regular directory');
    }
  } else {
    fs.mkdirSync(downloadsRoot, { recursive: true, mode: 0o700 });
  }
  const realDownloads = fs.realpathSync(downloadsRoot);
  const ext = '.html';
  const stem = safeFilename.slice(0, -ext.length);
  let targetPath = path.join(realDownloads, safeFilename);
  let suffix = 2;
  while (fs.existsSync(targetPath) && suffix <= 50) {
    targetPath = path.join(realDownloads, `${stem}-${suffix}${ext}`);
    suffix += 1;
  }
  if (fs.existsSync(targetPath)) {
    const existing = fs.lstatSync(targetPath);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error('Refusing unsafe export target');
    }
  }
  const resolved = path.resolve(targetPath);
  if (!resolved.startsWith(realDownloads + path.sep)) {
    throw new Error('Export path outside Downloads');
  }
  fs.writeFileSync(resolved, html, 'utf-8');
  return { savedPath: resolved, fileName: path.basename(resolved) };
}

let cachedDownloadHelper = null;
export function buildDownloadHelperPage() {
  if (cachedDownloadHelper) return cachedDownloadHelper;
  const css = [
    'body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;box-sizing:border-box;background:#f4f6f8;color:#162433;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}',
    '.card{width:100%;max-width:460px;background:#fff;border:1px solid #d9e2ec;border-top:4px solid #053254;border-radius:12px;padding:20px 22px;box-shadow:0 12px 30px rgba(5,50,84,.08)}',
    'h1{margin:0 0 6px;font-size:17px;color:#053254}',
    'p{margin:0 0 12px;color:#526375;font-size:13px}',
    '.file{display:inline-block;padding:4px 9px;border-radius:6px;background:#eef4fa;color:#053254;font:600 12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;margin-bottom:14px;word-break:break-all}',
    '.row{display:flex;gap:8px;flex-wrap:wrap}',
    '.btn{display:inline-flex;align-items:center;justify-content:center;padding:7px 13px;border-radius:7px;border:1px solid #cbd5e1;background:#fff;color:#053254;font-weight:600;font-size:12.5px;text-decoration:none;cursor:pointer}',
    '.btn-pri{background:#053254;border-color:#053254;color:#fff}',
    '.hidden{display:none}',
  ].join('');

  const script = `(function(){
'use strict';
var params = new URLSearchParams(window.location.search || '');
var id = (params.get('id') || '').trim();
if (window.location.search) {
  try { window.history.replaceState(null, '', window.location.pathname); } catch (_) {}
}
var titleEl = document.getElementById('dl-title');
var statusEl = document.getElementById('dl-status');
var fileEl = document.getElementById('dl-file');
var againEl = document.getElementById('dl-again');
var closeEl = document.getElementById('dl-close');
if (closeEl) closeEl.addEventListener('click', function(){ try { window.close(); } catch (_) {} });
function setStatus(title, msg) {
  if (titleEl) titleEl.textContent = title;
  if (statusEl) statusEl.textContent = msg;
  document.title = title + ' - Orbit Preview';
}
function parseFilename(disp, fallback) {
  if (disp) {
    var m = String(disp).match(/filename="([^"]+)"/i);
    if (m && m[1]) return m[1];
  }
  return fallback;
}
function triggerBlobDownload(blobUrl, fileName) {
  var a = document.createElement('a');
  a.href = blobUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
async function run() {
  if (!/^[a-f0-9]{24}$/.test(id)) {
    setStatus('Download unavailable', 'Start the download from Orbit Preview.');
    return;
  }
  var endpoint = new URL('/api/download?id=' + encodeURIComponent(id), window.location.origin).href;
  try {
    var resp = await window.fetch(endpoint, { cache: 'no-store', credentials: 'same-origin' });
    if (!resp.ok) {
      setStatus('Download unavailable', 'Artifact could not be fetched (HTTP ' + resp.status + ').');
      return;
    }
    var fname = parseFilename(resp.headers.get('Content-Disposition'), 'orbit-deliverable.html');
    var htmlText = await resp.text();
    var blob = new Blob([htmlText], { type: 'text/html;charset=utf-8' });
    var blobUrl = URL.createObjectURL(blob);
    if (fileEl) {
      fileEl.textContent = fname;
      fileEl.classList.remove('hidden');
    }
    if (againEl) {
      againEl.href = blobUrl;
      againEl.download = fname;
      againEl.classList.remove('hidden');
    }
    setStatus('Download started', 'Your browser is saving this file to your Downloads folder.');
    triggerBlobDownload(blobUrl, fname);
    window.addEventListener('pagehide', function(){ try { URL.revokeObjectURL(blobUrl); } catch (_) {} }, { once: true });
    window.setTimeout(function(){ try { window.close(); } catch (_) {} }, 1600);
  } catch (_) {
    setStatus('Download failed', 'Return to Orbit Preview and click Download HTML or Open in Browser.');
  }
}
run();
})();`;

  const cssHash = crypto.createHash('sha256').update(css, 'utf-8').digest('base64');
  const scriptHash = crypto.createHash('sha256').update(script, 'utf-8').digest('base64');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Downloading - Orbit Preview</title>
<style>${css}</style>
</head>
<body>
<main class="card">
  <h1 id="dl-title">Preparing download...</h1>
  <p id="dl-status">Fetching standalone HTML artifact from Orbit Preview.</p>
  <div id="dl-file" class="file hidden"></div>
  <div class="row">
    <a id="dl-again" class="btn btn-pri hidden" href="#">Download Again</a>
    <button id="dl-close" class="btn" type="button">Close Tab</button>
  </div>
</main>
<script>${script}</script>
</body>
</html>`;
  const headers = {
    'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'sha256-${cssHash}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  };
  cachedDownloadHelper = { html, headers };
  return cachedDownloadHelper;
}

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

function readDeliverableById(id) {
  const cleanId = String(id || '').trim();
  if (!SAFE_ID_RE.test(cleanId)) return { error: 'Invalid artifact identifier', status: 400 };
  const { byId } = discoverDeliverables();
  const entry = byId.get(cleanId);
  if (!entry || !isNonSymlinkFile(entry.fullPath)) return { error: 'Artifact not found', status: 404 };
  const st = fs.lstatSync(entry.fullPath);
  if (st.size > MAX_HTML_BYTES) return { error: 'Artifact exceeds 15 MB cap', status: 413 };
  return { ok: true, entry, html: fs.readFileSync(entry.fullPath, 'utf-8') };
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
    const res = readDeliverableById(data && data.id);
    if (!res.ok) {
      return new Response(JSON.stringify({ ok: false, error: res.error }), { contentType: 'application/json', status: res.status });
    }
    return {
      ok: true,
      id: res.entry.id,
      name: res.entry.name,
      title: res.entry.title,
      html: injectBeforeBodyEnd(res.html, PREVIEW_BRIDGE_SCRIPT),
    };
  }, 'POST');

  app.api('/download', () => {
    const page = buildDownloadHelperPage();
    return new Response(page.html, {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      headers: page.headers,
    });
  }, 'GET');

  app.api('/api/raw', (data) => {
    const res = readDeliverableById(data && data.id);
    if (!res.ok) {
      return new Response(res.error, { status: res.status, contentType: 'text/plain; charset=utf-8' });
    }
    const autoPrint = String((data && data.autoprint) || '') === '1';
    const body = autoPrint ? injectBeforeBodyEnd(res.html, AUTOPRINT_SCRIPT) : res.html;
    return new Response(body, {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      headers: RAW_HTML_SECURITY_HEADERS,
    });
  }, 'GET');

  app.api('/api/download', (data) => {
    const res = readDeliverableById(data && data.id);
    if (!res.ok) {
      return new Response(res.error, { status: res.status, contentType: 'text/plain; charset=utf-8' });
    }
    const safeName = sanitizeExportFilename(res.entry.name, res.entry.title);
    return new Response(res.html, {
      status: 200,
      contentType: 'text/html; charset=utf-8',
      headers: buildDownloadResponseHeaders(safeName),
    });
  }, 'GET');

  app.api('/api/save-download', (data) => {
    const res = readDeliverableById(data && data.id);
    if (!res.ok) {
      return new Response(JSON.stringify({ ok: false, error: res.error }), {
        status: res.status,
        contentType: 'application/json',
      });
    }
    try {
      const safeName = sanitizeExportFilename(res.entry.name, res.entry.title);
      const saved = saveHtmlToUserDownloads(res.html, safeName);
      return { ok: true, savedPath: saved.savedPath, fileName: saved.fileName };
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, error: (err && err.message) || 'Save failed' }), {
        status: 500,
        contentType: 'application/json',
      });
    }
  }, 'POST');

  await app.run();
}
