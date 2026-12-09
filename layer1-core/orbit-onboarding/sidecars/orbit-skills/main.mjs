#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import { loadAgencyConfig } from './agency_config_loader.mjs';
import { syncAgencyFromMirror } from './agency_sync.mjs';
import { buildInlinedSidecarHtml } from './sidecar_html_inliner.mjs';
import {
  getConfigRoot,
  getDataRoot,
  getPluginsRoot,
  isNonSymlinkFile,
  readPluginVersion,
  resolveActiveProjectId,
  scanInstalledSkills,
  toggleInstalledSkill,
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const LIVE_STATE_DIR = path.join(getDataRoot(), 'onboarding-state');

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

export function buildState() {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  return {
    ok: true,
    suiteVersion: readPluginVersion(PLUGIN_ROOT),
    activeProjectId: resolveActiveProjectId(loadAgencyConfig({ configDir: getConfigRoot() })),
    agency,
    skills: scanInstalledSkills(PLUGIN_ROOT),
    clawyMascotDataUri: getMascotDataUri(),
    liveStatus: getLiveCapabilityStatus(LIVE_STATE_DIR),
    companionGuideUrl: 'https://github.com/google/skills/tree/main/plugins/cloud/google-cloud-developer',
  };
}

const app = new SidecarApp();
app.page('/', () => buildInlinedSidecarHtml(__dirname, ['sidecar_common.js', 'clawy_live_ui.js', 'app.js']));
app.api('/styles.css', () => new Response(fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf-8'), { contentType: 'text/css; charset=utf-8' }), 'GET');
app.api('/api/state', () => buildState(), 'GET');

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
  return { ...buildState(), sync };
}, 'POST');

app.api('/api/skills/toggle', (data) => {
  try {
    toggleInstalledSkill(PLUGIN_ROOT, data && data.plugin, data && data.slug, Boolean(data && data.enabled));
    return buildState();
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: err.message || 'Toggle failed' }), { contentType: 'application/json', status: 400 });
  }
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
