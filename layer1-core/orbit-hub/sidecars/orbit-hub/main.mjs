#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import { loadAgencyConfig } from './agency_config_loader.mjs';
import { readSyncedBulletinOrFallback, syncAgencyFromMirror } from './agency_sync.mjs';
import { fetchDisplayOnlyBulletin } from './bulletin_loader.mjs';
import { buildInlinedSidecarHtml } from './sidecar_html_inliner.mjs';
import {
  atomicWriteFile,
  confinePath,
  getConfigRoot,
  getDataRoot,
  getPluginsRoot,
  isNonSymlinkDir,
  isNonSymlinkFile,
  readPluginVersion,
  readSkillMarkdown,
  resolveActiveProjectId,
  SAFE_SLUG_RE,
  scanInstalledSkills,
} from './sidecar_helpers.mjs';
import {
  closeLiveSession,
  getLiveCapabilityStatus,
  pollLiveSession,
  pushLiveMicAudio,
  sendLiveTextTurn,
  startLiveSession,
  writeLivePrefs,
} from './vertex_live_bridge.mjs';
import { fetchAuthoritativeSpendCapStatus, scanLocalTranscripts } from './usage_hygiene.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const BUNDLED_BULLETIN_PATH = path.join(__dirname, 'mwf-bulletin.json');
const MEMORY_ROOT = path.join(getDataRoot(), 'memory');
const EXPORTS_ROOT = path.join(getDataRoot(), 'exports');
const LIVE_STATE_DIR = path.join(getDataRoot(), 'onboarding-state');
const CHECKLIST_STATE_PATH = path.join(MEMORY_ROOT, '.ui_state', 'checklist.json');

let cachedMascotUri = null;
function getMascotDataUri() {
  if (cachedMascotUri !== null) return cachedMascotUri;
  const p = path.join(__dirname, 'assets', 'clawy_mascot.png');
  if (isNonSymlinkFile(p)) {
    cachedMascotUri = 'data:image/png;base64,' + fs.readFileSync(p).toString('base64');
  } else {
    cachedMascotUri = '';
  }
  return cachedMascotUri;
}

function collectLiveSkillsPool() {
  return scanInstalledSkills(PLUGIN_ROOT)
    .filter((s) => s.enabled)
    .map((s) => ({
      id: s.slug,
      command: s.command,
      title: s.name || s.slug,
      subtitle: s.description || '',
      categoryLabel: s.plugin,
    }));
}

function matchLiveSkills(pool, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !Array.isArray(pool) || pool.length === 0) return [];
  const stop = new Set(['the', 'and', 'for', 'with', 'how', 'can', 'what', 'which', 'help', 'helps', 'skill', 'skills', 'need', 'want', 'this', 'that', 'from']);
  const tokens = q.replace(/[^a-z0-9/_-]+/g, ' ').split(/\s+/).filter((t) => t.length >= 2 && !stop.has(t));
  return pool
    .map((s) => {
      const hay = [s.id, s.command, s.title, s.subtitle, s.categoryLabel].join(' ').toLowerCase();
      let score = hay.includes(q) ? 10 : 0;
      for (const tok of tokens) {
        if (s.id.toLowerCase().includes(tok) || s.command.toLowerCase().includes(tok)) score += 5;
        else if (s.title.toLowerCase().includes(tok)) score += 3;
        else if (hay.includes(tok)) score += 1;
      }
      return { skill: s, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.skill);
}
const ALLOWED_CHECKLIST_IDS = new Set([
  'connect-workspace',
  'preview-dash',
  'refresh-skills-auto',
  'remove-demo-data',
  'sync-real-data',
  'check-tokens',
  'explore-skills',
  'run-skill',
  'watch-guide',
  'orbit-badge',
]);

function readChecklistState() {
  const raw = readTextSafe(CHECKLIST_STATE_PATH);
  if (!raw) return { completed: [], dismissed: false };
  try {
    const parsed = JSON.parse(raw);
    const completed = Array.isArray(parsed.completed)
      ? Array.from(new Set(parsed.completed.filter((id) => ALLOWED_CHECKLIST_IDS.has(id))))
      : [];
    return { completed, dismissed: Boolean(parsed.dismissed) };
  } catch {
    return { completed: [], dismissed: false };
  }
}

function writeChecklistState(next) {
  const clean = {
    completed: Array.from(new Set((next.completed || []).filter((id) => ALLOWED_CHECKLIST_IDS.has(id)))),
    dismissed: Boolean(next.dismissed),
  };
  atomicWriteFile(CHECKLIST_STATE_PATH, JSON.stringify(clean, null, 2) + '\n', MEMORY_ROOT);
  return clean;
}

function readTextSafe(filePath) {
  if (!isNonSymlinkFile(filePath)) return '';
  try {
    return fs.readFileSync(filePath, 'utf-8').slice(0, 256 * 1024);
  } catch {
    return '';
  }
}

function parseActionItems(md) {
  const items = [];
  const lines = String(md || '').split(/\r?\n/);
  lines.forEach((line, idx) => {
    const m = line.match(/^\s*-\s+\[([ xX-])\]\s+(.+)$/);
    if (m) {
      items.push({ lineIndex: idx, done: m[1].toLowerCase() === 'x', dropped: m[1] === '-', text: m[2].trim() });
    }
  });
  return items;
}

function listInitiatives() {
  const dir = path.join(MEMORY_ROOT, 'initiatives');
  if (!isNonSymlinkDir(dir)) return [];
  return fs
    .readdirSync(dir)
    .sort()
    .filter((slug) => SAFE_SLUG_RE.test(slug) && isNonSymlinkDir(path.join(dir, slug)))
    .map((slug) => {
      const statusText = readTextSafe(path.join(dir, slug, 'status.md'));
      const firstLine = statusText.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#')) || 'Active workstream.';
      return { slug, summary: firstLine.trim().slice(0, 180) };
    });
}

function listContacts() {
  const md = readTextSafe(path.join(MEMORY_ROOT, 'contacts.md'));
  const rows = [];
  const nowMs = Date.now();
  for (const line of md.split(/\r?\n/)) {
    if (!line.trim().startsWith('|') || /^\|[\s:-]+\|/.test(line.trim())) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 3 || cells[0].toLowerCase() === 'name') continue;
    const lastTouch = cells[cells.length - 1];
    const parsedMs = Date.parse(lastTouch);
    const ageDays = Number.isFinite(parsedMs) ? Math.floor((nowMs - parsedMs) / 86400000) : null;
    rows.push({ name: cells[0], role: cells[1], lastTouch, stale: ageDays !== null && ageDays > 21, ageDays });
  }
  return rows;
}

export function buildState(bulletinOverride = null) {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const bulletin = bulletinOverride || readSyncedBulletinOrFallback(getDataRoot(), BUNDLED_BULLETIN_PATH);
  const actionsPath = path.join(MEMORY_ROOT, 'action_items.md');
  const actionItems = parseActionItems(readTextSafe(actionsPath));
  const initiatives = listInitiatives();
  const contacts = listContacts();
  const skills = scanInstalledSkills(PLUGIN_ROOT);
  const exportsList = isNonSymlinkDir(EXPORTS_ROOT)
    ? fs.readdirSync(EXPORTS_ROOT).filter((f) => f.endsWith('.md')).sort().reverse().slice(0, 20)
    : [];
  return {
    ok: true,
    suiteVersion: readPluginVersion(PLUGIN_ROOT),
    activeProjectId: resolveActiveProjectId(loadAgencyConfig({ configDir: getConfigRoot() })),
    memoryRoot: MEMORY_ROOT,
    exportsRoot: EXPORTS_ROOT,
    agency,
    bulletin,
    actionItems,
    openCount: actionItems.filter((i) => !i.done && !i.dropped).length,
    initiatives,
    contacts,
    skillCount: skills.filter((s) => s.enabled).length,
    skills,
    skillsList: skills.map((s) => ({ slug: s.slug, plugin: s.plugin, layer: s.layer, description: s.description })),
    clawyMascotDataUri: getMascotDataUri(),
    liveStatus: getLiveCapabilityStatus(LIVE_STATE_DIR),
    exportsList,
    checklist: readChecklistState(),
  };
}

const app = new SidecarApp();

app.page('/', () => buildInlinedSidecarHtml(__dirname, ['sidecar_common.js', 'clawy_live_ui.js', 'app.js']));
app.api('/styles.css', () => new Response(fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf-8'), { contentType: 'text/css; charset=utf-8' }), 'GET');
app.api('/api/state', () => buildState(), 'GET');

app.api('/api/usage/hygiene', async () => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const statusUrl =
    (agency && agency.config && agency.config.guardrails && agency.config.guardrails.spendCapStatusUrl) || '';
  const [usage, spendCap] = await Promise.all([
    scanLocalTranscripts(),
    fetchAuthoritativeSpendCapStatus(statusUrl),
  ]);
  return { ok: true, usage, spendCap };
}, 'GET');

app.api('/api/actions/add', (data) => {
  const text = String((data && data.text) || '').replace(/[\r\n\u0000-\u001f]/g, ' ').trim().slice(0, 240);
  if (text.length < 2) return new Response(JSON.stringify({ ok: false, error: 'Action item text is required' }), { contentType: 'application/json', status: 400 });
  const initiative = String((data && data.initiative) || 'General').replace(/[\[\]\r\n]/g, '').trim().slice(0, 40) || 'General';
  const today = new Date().toISOString().slice(0, 10);
  const actionsPath = confinePath(MEMORY_ROOT, 'action_items.md');
  const existing = readTextSafe(actionsPath) || '# Action Items\n\n';
  const entry = `- [ ] [${initiative}] ${text} [Owner: Me] (Added: ${today})\n`;
  atomicWriteFile(actionsPath, existing.replace(/\s*$/, '\n') + entry, MEMORY_ROOT);
  return buildState();
}, 'POST');

app.api('/api/actions/toggle', (data) => {
  const idx = Number(data && data.lineIndex);
  const actionsPath = confinePath(MEMORY_ROOT, 'action_items.md');
  const existing = readTextSafe(actionsPath);
  const lines = existing.split(/\r?\n/);
  if (!Number.isInteger(idx) || idx < 0 || idx >= lines.length) {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid lineIndex' }), { contentType: 'application/json', status: 400 });
  }
  lines[idx] = lines[idx].replace(/^(\s*-\s+\[)([ xX])(\]\s+)/, (_, p1, mark, p3) => p1 + (mark === ' ' ? 'x' : ' ') + p3);
  atomicWriteFile(actionsPath, lines.join('\n'), MEMORY_ROOT);
  return buildState();
}, 'POST');

app.api('/api/bulletins/refresh', async () => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const feedUrl = agency.config.bulletins.feedUrl || '';
  let allowedHosts = null;
  if (feedUrl) {
    try {
      allowedHosts = new Set([new URL(feedUrl).hostname.toLowerCase()]);
    } catch {}
  }
  const bulletin = await fetchDisplayOnlyBulletin(feedUrl, { allowedHosts, fallbackPath: BUNDLED_BULLETIN_PATH });
  if (bulletin && bulletin.source === 'remote' && bulletin.feed) {
    atomicWriteFile(confinePath(getDataRoot(), 'bulletins', 'mwf-bulletin.json'), JSON.stringify(bulletin.feed, null, 2) + '\n', getDataRoot());
  }
  return buildState(bulletin);
}, 'POST');

app.api('/api/agency/sync', async () => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  let sync;
  try {
    sync = await syncAgencyFromMirror(agency.config, {
      pluginsRoot: getPluginsRoot(PLUGIN_ROOT),
      dataDir: getDataRoot(),
    });
  } catch (err) {
    sync = {
      ok: false,
      synced: false,
      error: (err && err.message) || 'Agency mirror sync failed.',
    };
  }
  let bulletinOverride = null;
  const feedUrl = agency.config.bulletins.feedUrl || '';
  if (!sync.bulletinUpdated && feedUrl) {
    try {
      const allowedHosts = new Set([new URL(feedUrl).hostname.toLowerCase()]);
      const b = await fetchDisplayOnlyBulletin(feedUrl, { allowedHosts, fallbackPath: BUNDLED_BULLETIN_PATH });
      if (b && b.source === 'remote' && b.feed) {
        atomicWriteFile(confinePath(getDataRoot(), 'bulletins', 'mwf-bulletin.json'), JSON.stringify(b.feed, null, 2) + '\n', getDataRoot());
        sync.bulletinUpdated = true;
      }
      bulletinOverride = b;
    } catch {}
  }
  return { ...buildState(bulletinOverride), sync };
}, 'POST');

const PRESCREEN_RULES = [
  { id: 'SEC-001', label: 'Private key material detected', re: new RegExp('-----BEGIN (?:RSA |EC |OPENSSH |DSA )?' + 'PRIVATE KEY-----') },
  { id: 'SEC-002', label: 'Google API key pattern detected', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'SEC-003', label: 'GitHub token pattern detected', re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { id: 'SEC-004', label: 'Pipe-to-shell execution pattern', re: /(?:curl|wget)[^\n`|]{0,220}\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/i },
  { id: 'SEC-005', label: 'PowerShell Invoke-Expression remote pattern', re: /\b(?:iwr|Invoke-WebRequest|Invoke-RestMethod)[^\n`|]{0,220}\|\s*(?:iex|Invoke-Expression)\b/i },
  { id: 'SEC-006', label: 'Primitive IAM role grant (owner/editor)', re: /--role(?:=|\s+)['"]?roles\/(?:owner|editor)\b/i },
  { id: 'SEC-007', label: 'Unauthenticated Cloud Run deployment flag', re: /--allow-unauthenticated\b/i },
  { id: 'SEC-008', label: 'Dynamic code execution pattern', re: /\b(?:new\s+Function|eval)\s*\(/ },
  { id: 'SEC-009', label: 'Unsafe DOM HTML injection pattern', re: /\.(?:innerHTML|outerHTML)\s*=|\binsertAdjacentHTML\s*\(|\bdocument\.write\s*\(/ },
  { id: 'SEC-010', label: 'Internal corporate URL leak', re: /\bhttps?:\/\/(?:goto|go|moma|b|cl)\.corp\.google\.com\b/i },
  { id: 'SEC-011', label: 'Null byte or raw HTML script tag', re: /\u0000|<script\b/i },
];

function prescreenMarkdown(markdown) {
  const txt = String(markdown || '');
  const findings = [];
  for (const r of PRESCREEN_RULES) {
    if (r.re.test(txt)) findings.push({ id: r.id, label: r.label });
  }
  return { passed: findings.length === 0, findings };
}

app.api('/api/skills/read', (data) => {
  const md = readSkillMarkdown(PLUGIN_ROOT, data && data.plugin, data && data.slug);
  if (!md) return new Response(JSON.stringify({ ok: false, error: 'Skill SKILL.md not found' }), { contentType: 'application/json', status: 404 });
  return { ok: true, slug: data.slug, plugin: data.plugin, markdown: md };
}, 'POST');

app.api('/api/skills/prescreen', (data) => {
  const res = prescreenMarkdown(data && data.markdown);
  return { ok: true, ...res };
}, 'POST');

app.api('/api/skills/export', (data) => {
  const rawSlug = String((data && data.slug) || '').trim().toLowerCase();
  if (!SAFE_SLUG_RE.test(rawSlug)) {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid skill slug (use lowercase letters, digits, hyphens)' }), { contentType: 'application/json', status: 400 });
  }
  const title = String((data && data.title) || rawSlug).replace(/[\r\n\u0000-\u001f]/g, ' ').trim().slice(0, 80);
  const body = String((data && data.markdown) || '').trim();
  if (body.length < 20 || Buffer.byteLength(body, 'utf-8') > 128 * 1024) {
    return new Response(JSON.stringify({ ok: false, error: 'SKILL.md content must be 20 bytes to 128 KB' }), { contentType: 'application/json', status: 400 });
  }
  const check = prescreenMarkdown(body);
  if (!check.passed) {
    return new Response(JSON.stringify({ ok: false, error: 'Blocked by static security pre-screen', findings: check.findings }), { contentType: 'application/json', status: 422 });
  }
  const target = confinePath(EXPORTS_ROOT, `${rawSlug}.SKILL.md`);
  const content = body.startsWith('---') ? body + '\n' : `---\nname: ${rawSlug}\ndescription: ${title}\n---\n\n${body}\n`;
  atomicWriteFile(target, content, EXPORTS_ROOT);
  return { ...buildState(), exportedPath: target };
}, 'POST');

app.api('/api/checklist/mark', (data) => {
  const stepId = String((data && data.stepId) || '').trim();
  if (!ALLOWED_CHECKLIST_IDS.has(stepId)) {
    return new Response(JSON.stringify({ ok: false, error: 'Unknown checklist stepId' }), { contentType: 'application/json', status: 400 });
  }
  const cur = readChecklistState();
  if (!cur.completed.includes(stepId)) cur.completed.push(stepId);
  writeChecklistState(cur);
  return buildState();
}, 'POST');

app.api('/api/checklist/dismiss', (data) => {
  const cur = readChecklistState();
  cur.dismissed = Boolean(data && data.dismissed);
  writeChecklistState(cur);
  return buildState();
}, 'POST');

app.api('/api/clawy/live/status', async () => getLiveCapabilityStatus(LIVE_STATE_DIR), 'GET');

app.api('/api/clawy/live/prefs', async (data) => {
  try {
    const saved = writeLivePrefs(LIVE_STATE_DIR, data || {});
    return { ok: true, prefs: saved, status: getLiveCapabilityStatus(LIVE_STATE_DIR) };
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: (err && err.message) || 'Invalid Live preferences.' }), {
      contentType: 'application/json',
      status: 400,
    });
  }
}, 'POST');

app.api('/api/clawy/live/start', async (data) => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const pool = collectLiveSkillsPool();
  const skillsSummary = pool.map((s) => `- ${s.command}: ${s.subtitle || s.title}`).join('\n');
  const overrides = data && typeof data === 'object' ? { ...data } : {};
  if (!overrides.projectId && agency && agency.config && agency.config.gcp && agency.config.gcp.defaultProjectId) {
    overrides.projectId = agency.config.gcp.defaultProjectId;
  }
  return startLiveSession({
    stateDir: LIVE_STATE_DIR,
    skillsSummary,
    matchSkillsFn: (q) => matchLiveSkills(pool, q),
    overrides,
  });
}, 'POST');

app.api('/api/clawy/live/audio', async (data) => {
  const res = pushLiveMicAudio(data && data.sessionId, data && data.audioBase64, data && data.sampleRate);
  if (!res.ok) {
    return new Response(JSON.stringify({ ok: false, error: res.error }), {
      contentType: 'application/json',
      status: res.status || 400,
    });
  }
  return { ok: true };
}, 'POST');

app.api('/api/clawy/live/text', async (data) => {
  const res = sendLiveTextTurn(data && data.sessionId, data && data.text);
  if (!res.ok) {
    return new Response(JSON.stringify({ ok: false, error: res.error }), {
      contentType: 'application/json',
      status: res.status || 400,
    });
  }
  return { ok: true };
}, 'POST');

app.api('/api/clawy/live/poll', async (data) => pollLiveSession(data && data.sessionId), 'GET');

app.api('/api/clawy/live/stop', async (data) => closeLiveSession(data && data.sessionId, 'user_stopped'), 'POST');

process.on('SIGTERM', () => { closeLiveSession(null, 'shutdown'); process.exit(0); });
process.on('SIGINT', () => { closeLiveSession(null, 'shutdown'); process.exit(0); });

await app.run();
