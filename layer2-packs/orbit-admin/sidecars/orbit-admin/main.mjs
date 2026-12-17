#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import { loadAgencyConfig, PROJECT_ID_RE, saveUserAgencyConfig } from './agency_config_loader.mjs';
import {
  installApprovedSkillsLocally,
  readSyncedBulletinOrFallback,
  syncAgencyFromMirror,
} from './agency_sync.mjs';
import {
  callHubApi,
  clearHubTokenCache,
  controlSandboxInstance,
  fetchLiveProjectDashboards,
  fetchSandboxFleet,
  getActiveOperatorAccount,
  getAdminAuthSummary,
  getHubConnectionInfo,
  signOutAdminSession,
} from './hub_client.mjs';
import { cancelPendingSignIn, startBrowserSignIn } from './oauth_loopback.mjs';
import { buildInlinedSidecarHtml } from './sidecar_html_inliner.mjs';
import {
  atomicWriteFile,
  confinePath,
  getConfigRoot,
  getDataRoot,
  getPluginsRoot,
  isNonSymlinkFile,
  listLocalGcloudProjects,
  readPluginVersion,
  resolveActiveProjectId,
  readSkillMarkdown,
  scanInstalledSkills,
} from './sidecar_helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const BUNDLED_BULLETIN_PATH = path.join(__dirname, 'mwf-bulletin.json');
const ADMIN_DATA_ROOT = path.join(getDataRoot(), 'admin');
const AUDIT_LOG_PATH = path.join(ADMIN_DATA_ROOT, 'admin_audit_log.md');
const SNAPSHOT_PATH = path.join(ADMIN_DATA_ROOT, 'dashboard_snapshot.json');

const SUBMISSION_ID_RE = /^[a-z0-9_-]{3,64}$/;
const SKILL_SLUG_RE = /^[a-z][a-z0-9-]{2,48}$/;

function readAuditLog() {
  if (!isNonSymlinkFile(AUDIT_LOG_PATH)) return '';
  return fs.readFileSync(AUDIT_LOG_PATH, 'utf-8').slice(0, 128 * 1024);
}

function appendLocalAuditEntry(lines) {
  const existing = readAuditLog();
  const header = existing ? existing.replace(/\s*$/, '\n\n') : '# Orbit Admin Change-Control Ledger\n\n';
  const block = lines.join('\n') + '\n';
  atomicWriteFile(confinePath(ADMIN_DATA_ROOT, 'admin_audit_log.md'), header + block, ADMIN_DATA_ROOT);
}

function readSnapshot() {
  if (!isNonSymlinkFile(SNAPSHOT_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf-8'));
  } catch {
    return null;
  }
}

export function buildState() {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const localGcloud = listLocalGcloudProjects();
  const bulletin = readSyncedBulletinOrFallback(getDataRoot(), BUNDLED_BULLETIN_PATH);
  const adminSkills = scanInstalledSkills(PLUGIN_ROOT).filter((s) => s.plugin === 'orbit-admin');
  return {
    ok: true,
    suiteVersion: readPluginVersion(PLUGIN_ROOT),
    activeProjectId: resolveActiveProjectId(agency),
    localProjects: localGcloud.projects,
    agency,
    authStatus: getAdminAuthSummary(agency.config, { configDir: getConfigRoot() }),
    hubConfig: getHubConnectionInfo(agency.config),
    bulletin,
    playbooks: adminSkills,
    auditLog: readAuditLog(),
    snapshot: readSnapshot(),
    auditLogPath: AUDIT_LOG_PATH,
  };
}

function jsonError(status, error, extra = {}) {
  return new Response(JSON.stringify({ ok: false, error, ...extra }), {
    contentType: 'application/json',
    status,
  });
}

const app = new SidecarApp();
app.page('/', () => buildInlinedSidecarHtml(__dirname, ['sidecar_common.js', 'config_wizard_ui.js', 'mdm_settings_ui.js', 'app.js']));
app.api('/styles.css', () => new Response(fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf-8'), { contentType: 'text/css; charset=utf-8' }), 'GET');
app.api('/api/state', () => buildState(), 'GET');

app.api('/api/auth/status', () => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  return {
    ok: true,
    authStatus: getAdminAuthSummary(agency.config, { configDir: getConfigRoot() }),
  };
}, 'GET');

app.api('/api/auth/browser/start', async (data) => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const explicitClientId = data && typeof data.clientId === 'string' ? data.clientId.trim() : '';
  const explicitWif = data && typeof data.wifProvider === 'string' ? data.wifProvider.trim() : '';
  try {
    const started = await startBrowserSignIn({
      clientId: explicitClientId,
      wifProvider: explicitWif,
      agencyConfig: agency.config,
      configDir: getConfigRoot(),
    });
    if (!started.ok) {
      return jsonError(started.status || 400, started.error || 'Unable to start browser sign-in', {
        code: started.code || 'OAUTH_START_FAILED',
        authStatus: getAdminAuthSummary(agency.config, { configDir: getConfigRoot() }),
      });
    }
    return {
      ...started,
      authStatus: getAdminAuthSummary(agency.config, { configDir: getConfigRoot() }),
    };
  } catch (err) {
    return jsonError(500, (err && err.message) || 'Failed to start local OAuth callback listener');
  }
}, 'POST');

app.api('/api/auth/browser/cancel', () => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const res = cancelPendingSignIn();
  return {
    ...res,
    authStatus: getAdminAuthSummary(agency.config, { configDir: getConfigRoot() }),
  };
}, 'POST');

app.api('/api/auth/signout', async (data) => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const revoke = Boolean(data && data.revoke === true);
  const res = await signOutAdminSession({ revoke });
  return {
    ...res,
    authStatus: getAdminAuthSummary(agency.config, { configDir: getConfigRoot() }),
  };
}, 'POST');

app.api('/api/playbook/read', (data) => {
  const md = readSkillMarkdown(PLUGIN_ROOT, 'orbit-admin', data && data.slug);
  if (!md) return jsonError(404, 'Playbook SKILL.md not found');
  return { ok: true, slug: data.slug, markdown: md };
}, 'POST');

app.api('/api/agency-config/save', (data) => {
  try {
    const res = saveUserAgencyConfig(data && data.config, { configDir: getConfigRoot() });
    clearHubTokenCache();
    return { ...buildState(), savedPath: res.path };
  } catch (err) {
    return jsonError(400, (err && err.message) || 'Invalid agency-config.json');
  }
}, 'POST');

app.api('/api/snapshot/import', (data) => {
  const snap = data && data.snapshot;
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) {
    return jsonError(400, 'Snapshot JSON object required');
  }
  const proj = String(snap.projectId || '').trim();
  if (proj && !PROJECT_ID_RE.test(proj)) {
    return jsonError(400, 'Invalid GCP projectId in snapshot');
  }
  const serialized = JSON.stringify(snap, null, 2) + '\n';
  if (Buffer.byteLength(serialized, 'utf-8') > 512 * 1024) {
    return jsonError(413, 'Snapshot exceeds 512 KB cap');
  }
  atomicWriteFile(confinePath(ADMIN_DATA_ROOT, 'dashboard_snapshot.json'), serialized, ADMIN_DATA_ROOT);
  return buildState();
}, 'POST');

// --- Live Tier B Agency Hub 1-Pane Control Plane Routes ---

app.api('/api/hub/overview', async () => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const hubConfig = getHubConnectionInfo(agency.config);
  if (!hubConfig.canCallProgrammatic) {
    return {
      ok: false,
      connected: false,
      code: hubConfig.enabled ? 'CALLER_SA_UNSET' : 'HUB_NOT_CONFIGURED',
      hubConfig,
      error: hubConfig.enabled
        ? 'Add enterpriseHub.callerServiceAccount in Configurations -> Step 4 to connect live inside Orbit Admin.'
        : 'Configure a Tier B Agency Hub URL in Configurations -> Step 4 to manage approvals and live BigQuery telemetry here.',
    };
  }
  const meRes = await callHubApi(agency.config, { method: 'GET', apiPath: '/api/me' });
  if (!meRes.ok) {
    return {
      ok: false,
      connected: false,
      code: meRes.code || 'HUB_UNREACHABLE',
      status: meRes.status || 502,
      hubConfig,
      error: meRes.error || 'Unable to authenticate to Tier B Agency Hub.',
    };
  }
  const [queueRes, catalogRes, bulletinsRes, auditRes] = await Promise.all([
    callHubApi(agency.config, { method: 'GET', apiPath: '/api/admin/queue' }),
    callHubApi(agency.config, { method: 'GET', apiPath: '/api/catalog' }),
    callHubApi(agency.config, { method: 'GET', apiPath: '/api/bulletins' }),
    callHubApi(agency.config, { method: 'GET', apiPath: '/api/admin/audit?limit=100' }),
  ]);
  return {
    ok: true,
    connected: true,
    hubConfig,
    me: meRes.data || {},
    queue: queueRes.ok && queueRes.data && Array.isArray(queueRes.data.submissions) ? queueRes.data.submissions : [],
    catalog: catalogRes.ok && catalogRes.data && Array.isArray(catalogRes.data.skills) ? catalogRes.data.skills : [],
    bulletins: bulletinsRes.ok && bulletinsRes.data ? bulletinsRes.data.bulletins : null,
    audit: auditRes.ok && auditRes.data && Array.isArray(auditRes.data.entries) ? auditRes.data.entries : [],
    warnings: [
      !queueRes.ok ? `Queue: ${queueRes.error}` : '',
      !catalogRes.ok ? `Catalog: ${catalogRes.error}` : '',
      !bulletinsRes.ok ? `Bulletins: ${bulletinsRes.error}` : '',
      !auditRes.ok ? `Audit: ${auditRes.error}` : '',
    ].filter(Boolean),
    checkedAt: new Date().toISOString(),
  };
}, 'GET');

app.api('/api/hub/skill/read', async (data) => {
  const slug = String((data && data.slug) || '').trim().toLowerCase();
  if (!SKILL_SLUG_RE.test(slug)) {
    return jsonError(400, 'Invalid skill slug');
  }
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const res = await callHubApi(agency.config, { method: 'GET', apiPath: `/api/catalog/${encodeURIComponent(slug)}` });
  if (!res.ok) return jsonError(res.status || 502, res.error || 'Unable to load approved skill');
  return { ok: true, skill: res.data && res.data.skill ? res.data.skill : null };
}, 'POST');

app.api('/api/hub/skills/review', async (data) => {
  const id = String((data && data.id) || '').trim();
  const decision = String((data && data.decision) || '').trim().toLowerCase();
  const note = String((data && data.note) || '').replace(/[\r\n\u0000-\u001f]/g, ' ').trim().slice(0, 300);
  if (!SUBMISSION_ID_RE.test(id)) return jsonError(400, 'Invalid submission ID');
  if (decision !== 'approve' && decision !== 'reject') return jsonError(400, 'Decision must be approve or reject');

  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const res = await callHubApi(agency.config, {
    method: 'POST',
    apiPath: `/api/admin/skills/${encodeURIComponent(id)}/${decision}`,
    body: { note },
  });
  if (!res.ok) return jsonError(res.status || 502, res.error || 'Skill review request failed');

  const operator = await getActiveOperatorAccount();
  const sub = (res.data && res.data.submission) || {};
  const nowIso = new Date().toISOString();
  appendLocalAuditEntry([
    `## ${nowIso}`,
    `- **Operator Account:** \`${operator}\``,
    `- **Action:** Tier B Hub skill ${decision.toUpperCase()} via Orbit Admin 1-Pane Control Plane`,
    `- **Target Hub:** \`${res.hubBaseUrl}\``,
    `- **Submission:** \`${sub.slug || id}\` (\`${id}\`, status=\`${sub.status || decision.toUpperCase()}\`)`,
    `- **Review Note:** ${note || '(none)'}`,
  ]);
  return { ok: true, submission: sub, auditLog: readAuditLog() };
}, 'POST');

app.api('/api/hub/bulletins/publish', async (data) => {
  const bulletins = data && data.bulletins;
  if (!bulletins || typeof bulletins !== 'object' || Array.isArray(bulletins)) {
    return jsonError(400, 'Bulletins JSON object required');
  }
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const res = await callHubApi(agency.config, {
    method: 'POST',
    apiPath: '/api/admin/bulletins',
    body: bulletins,
  });
  if (!res.ok) return jsonError(res.status || 502, res.error || 'Bulletin publish failed');

  const operator = await getActiveOperatorAccount();
  const saved = (res.data && res.data.bulletins) || bulletins;
  const itemCount = Array.isArray(saved.items) ? saved.items.length : 0;
  appendLocalAuditEntry([
    `## ${new Date().toISOString()}`,
    `- **Operator Account:** \`${operator}\``,
    `- **Action:** Published display-only M-W-F bulletins to Tier B Hub via Orbit Admin`,
    `- **Target Hub:** \`${res.hubBaseUrl}\``,
    `- **Active Item:** \`${saved.activeId || 'default'}\` (${itemCount} items)`,
  ]);
  return { ok: true, bulletins: saved, auditLog: readAuditLog() };
}, 'POST');

app.api('/api/hub/telemetry', async (data) => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const rawProj = String((data && data.projectId) || resolveActiveProjectId(agency) || '').trim();
  if (!PROJECT_ID_RE.test(rawProj)) {
    return jsonError(400, 'Valid GCP projectId is required for read-only telemetry');
  }
  const daysNum = Number(data && data.days);
  const windowDays = [7, 30, 90].includes(daysNum) ? daysNum : 30;
  const res = await callHubApi(agency.config, {
    method: 'GET',
    apiPath: `/api/admin/telemetry?projectId=${encodeURIComponent(rawProj)}&days=${windowDays}`,
  });
  if (!res.ok) {
    return {
      ok: false,
      code: res.code || 'TELEMETRY_ERROR',
      status: res.status || 502,
      error: res.error || 'Unable to query live telemetry from Tier B Hub',
    };
  }
  return {
    ok: true,
    hubBaseUrl: res.hubBaseUrl,
    telemetry: res.data && res.data.telemetry ? res.data.telemetry : null,
  };
}, 'POST');

app.api('/api/hub/telemetry/save-snapshot', (data) => {
  const t = data && data.telemetry;
  const projSections = data && data.projectSections && typeof data.projectSections === 'object' ? data.projectSections : null;
  if (!t || typeof t !== 'object' || Array.isArray(t)) {
    return jsonError(400, 'Telemetry payload required');
  }
  const proj = String(t.projectId || '').trim();
  if (!PROJECT_ID_RE.test(proj)) {
    return jsonError(400, 'Valid GCP projectId required');
  }
  const m = t.metrics || {};
  const snapshot = {
    projectId: proj,
    postureStatus: t.source === 'bigquery-live' ? 'BigQuery Live Verified' : 'Unconfigured',
    generatedAt: t.checkedAt || new Date().toISOString(),
    windowDays: t.windowDays || 30,
    sections: {
      adoption: (projSections && projSections.adoption) || {
        source: t.source || 'unconfigured',
        windowDays: t.windowDays || 30,
        totalSpans: m.totalSpans ?? 0,
        activeModels: m.activeModels ?? (Array.isArray(m.modelBreakdown) ? m.modelBreakdown.length : 0),
        dailyTrend: Array.isArray(m.dailyTrend) ? m.dailyTrend : [],
      },
      devtools: Object.assign(
        {
          totalSpans: m.totalSpans ?? 0,
          totalInputTokens: m.totalInputTokens ?? 0,
          totalCachedTokens: m.totalCachedTokens ?? 0,
          totalOutputTokens: m.totalOutputTokens ?? 0,
          cacheHitPct: m.cacheHitPct ?? 0,
          modelBreakdown: Array.isArray(m.modelBreakdown) ? m.modelBreakdown : [],
        },
        (projSections && projSections.devtools) || {}
      ),
      spend: (projSections && projSections.spend) || {
        maximumBytesBilled: t.maximumBytesBilled || 1073741824,
        note: 'Read-only BigQuery telemetry capped at 1 GB per query.',
      },
      users: (projSections && projSections.users) || { note: 'Run /ob-admin-adoption-dashboard to include seat activation funnel metrics.' },
      datastores: (projSections && projSections.datastores) || { note: 'Run /ob-admin-adoption-dashboard to include Discovery Engine data store counts.' },
    },
  };
  const serialized = JSON.stringify(snapshot, null, 2) + '\n';
  if (Buffer.byteLength(serialized, 'utf-8') > 512 * 1024) {
    return jsonError(413, 'Snapshot exceeds 512 KB cap');
  }
  atomicWriteFile(confinePath(ADMIN_DATA_ROOT, 'dashboard_snapshot.json'), serialized, ADMIN_DATA_ROOT);
  return buildState();
}, 'POST');

async function fetchHubMirrorBundle(agencyConfig) {
  const expRes = await callHubApi(agencyConfig, { method: 'GET', apiPath: '/api/admin/mirror/export' });
  const expBundle = expRes.ok && expRes.data ? expRes.data.bundle || expRes.data : null;
  if (expBundle && expBundle.catalog && expBundle.files) {
    const rawFiles = expBundle.files;
    const byPath = new Map();
    if (Array.isArray(rawFiles)) {
      for (const f of rawFiles) {
        if (f && f.path) byPath.set(f.path, String(f.content || ''));
      }
    } else if (typeof rawFiles === 'object') {
      for (const [k, v] of Object.entries(rawFiles)) {
        byPath.set(k, String(v || ''));
      }
    }
    const skillsWithMarkdown = (expBundle.catalog.skills || []).map((entry) => ({
      slug: entry.slug,
      sha256: entry.sha256,
      skillMarkdown: byPath.get(entry.path || `skills/${entry.slug}/SKILL.md`) || '',
    }));
    return {
      ok: true,
      source: 'hub-mirror-export',
      bundle: {
        catalog: expBundle.catalog,
        files: rawFiles,
        bulletins: expBundle.bulletins || null,
      },
      skillsWithMarkdown,
    };
  }

  // Graceful fallback for live Hub revisions predating /api/admin/mirror/export
  const [catRes, bullRes] = await Promise.all([
    callHubApi(agencyConfig, { method: 'GET', apiPath: '/api/catalog' }),
    callHubApi(agencyConfig, { method: 'GET', apiPath: '/api/bulletins' }),
  ]);
  if (!catRes.ok) {
    return { ok: false, status: catRes.status || 502, error: catRes.error || 'Unable to read Hub catalog' };
  }
  const summaries = (catRes.data && Array.isArray(catRes.data.skills) ? catRes.data.skills : []).slice(0, 100);
  const skillsWithMarkdown = [];
  const files = [];
  const catalogSkills = [];
  for (const s of summaries) {
    if (!SKILL_SLUG_RE.test(String(s.slug || ''))) continue;
    const detailRes = await callHubApi(agencyConfig, {
      method: 'GET',
      apiPath: `/api/catalog/${encodeURIComponent(s.slug)}`,
    });
    if (!detailRes.ok || !detailRes.data || !detailRes.data.skill) continue;
    const sk = detailRes.data.skill;
    const md = String(sk.skillMarkdown || '');
    const sha256 = crypto.createHash('sha256').update(md, 'utf-8').digest('hex');
    const relPath = `skills/${sk.slug}/SKILL.md`;
    files.push({ path: relPath, slug: sk.slug, sha256: sk.sha256 || sha256, content: md });
    skillsWithMarkdown.push({ slug: sk.slug, sha256: sk.sha256 || sha256, skillMarkdown: md });
    catalogSkills.push({
      slug: sk.slug,
      title: sk.title || sk.slug,
      department: sk.department || 'General',
      dataClassification: sk.dataClassification || 'zone-1-public',
      version: sk.version || '1.0.0',
      sha256: sk.sha256 || sha256,
      path: relPath,
      approvedAt: sk.approvedAt || '',
    });
  }
  const bulletins = bullRes.ok && bullRes.data && bullRes.data.bulletins ? bullRes.data.bulletins : null;
  const bulletinsText = bulletins ? JSON.stringify(bulletins, null, 2) + '\n' : '';
  const bulletinsSha256 = bulletinsText ? crypto.createHash('sha256').update(bulletinsText, 'utf-8').digest('hex') : '';
  const orgName = (agencyConfig && agencyConfig.org && agencyConfig.org.displayName) || 'Public Sector Agency';
  const catalog = {
    schemaVersion: '1.0',
    updatedAt: new Date().toISOString(),
    orgName,
    bulletinsPath: bulletinsText ? 'mwf-bulletin.json' : '',
    bulletinsSha256,
    skills: catalogSkills,
  };
  return {
    ok: true,
    source: 'hub-catalog-fallback',
    bundle: { catalog, files, bulletins },
    skillsWithMarkdown,
  };
}

app.api('/api/hub/sync-local', async () => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const hubConfig = getHubConnectionInfo(agency.config);
  const pluginsRoot = getPluginsRoot(PLUGIN_ROOT);
  const dataDir = getDataRoot();
  const orgName = (agency.config && agency.config.org && agency.config.org.displayName) || 'Agency';

  if (hubConfig.canCallProgrammatic) {
    try {
      const fetched = await fetchHubMirrorBundle(agency.config);
      if (!fetched.ok) {
        return jsonError(fetched.status || 502, fetched.error || 'Unable to sync approved skills from Hub');
      }
      const res = installApprovedSkillsLocally(fetched.skillsWithMarkdown, fetched.bundle.bulletins, {
        pluginsRoot,
        dataDir,
        orgName,
      });
      return {
        ...buildState(),
        sync: { ...res, synced: true, source: fetched.source, checkedAt: new Date().toISOString() },
      };
    } catch (err) {
      return jsonError(502, (err && err.message) || 'Local skill sync from Hub failed');
    }
  }

  try {
    const sync = await syncAgencyFromMirror(agency.config, { pluginsRoot, dataDir });
    return { ...buildState(), sync };
  } catch (err) {
    return jsonError(502, (err && err.message) || 'Mirror sync failed');
  }
}, 'POST');

app.api('/api/hub/mirror/export', async () => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const hubConfig = getHubConnectionInfo(agency.config);
  if (!hubConfig.canCallProgrammatic) {
    return jsonError(400, 'Configure Tier B Hub + IAP Caller SA first to export a mirror bundle.');
  }
  const fetched = await fetchHubMirrorBundle(agency.config);
  if (!fetched.ok) return jsonError(fetched.status || 502, fetched.error || 'Mirror export failed');
  return { ok: true, source: fetched.source, mirror: fetched.bundle };
}, 'GET');

app.api('/api/agency/sync', async () => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  let sync;
  try {
    sync = await syncAgencyFromMirror(agency.config, {
      pluginsRoot: getPluginsRoot(PLUGIN_ROOT),
      dataDir: getDataRoot(),
    });
  } catch (err) {
    sync = { ok: false, synced: false, error: (err && err.message) || 'Agency mirror sync failed.' };
  }
  return { ...buildState(), sync };
}, 'POST');

app.api('/api/project/dashboards', async (data) => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const rawProj = String((data && data.projectId) || resolveActiveProjectId(agency) || '').trim();
  if (!PROJECT_ID_RE.test(rawProj)) {
    return jsonError(400, 'Valid GCP projectId is required');
  }
  const daysNum = Number(data && data.days);
  const windowDays = [7, 30, 90].includes(daysNum) ? daysNum : 30;
  const traceDataset = String((agency && agency.config && agency.config.gcp && agency.config.gcp.traceDataset) || '').trim();
  return fetchLiveProjectDashboards(rawProj, windowDays, { traceDataset });
}, 'POST');

app.api('/api/sandboxes/fleet', async (data) => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const rawProj = String((data && data.projectId) || resolveActiveProjectId(agency) || '').trim();
  if (!PROJECT_ID_RE.test(rawProj)) {
    return jsonError(400, 'Valid GCP projectId is required');
  }
  const hrsNum = Number(data && data.windowHours);
  const windowHours = [24, 168, 720].includes(hrsNum) ? hrsNum : 24;
  return fetchSandboxFleet(rawProj, windowHours);
}, 'POST');

app.api('/api/sandboxes/control', async (data) => {
  const agency = loadAgencyConfig({ configDir: getConfigRoot() });
  const rawProj = String((data && data.projectId) || resolveActiveProjectId(agency) || '').trim();
  const zone = String((data && data.zone) || '').trim();
  const instanceName = String((data && data.instanceName) || '').trim();
  const action = String((data && data.action) || '').trim().toLowerCase();
  const confirmed = Boolean(data && data.confirmed === true);

  if (!confirmed) {
    return jsonError(400, 'Explicit 2-step confirmation (confirmed: true) is required before controlling a sandbox VM.');
  }
  const res = await controlSandboxInstance({ projectId: rawProj, zone, instanceName, action });
  if (!res.ok) {
    return jsonError(res.status || 502, res.error || 'Sandbox control request failed');
  }
  const operator = await getActiveOperatorAccount();
  const rollbackAction = action === 'stop' ? 'start' : 'stop';
  appendLocalAuditEntry([
    `## ${new Date().toISOString()}`,
    `- **Operator Account:** \`${operator}\``,
    `- **Action:** Wave 4 Cloud Sandbox ${action.toUpperCase()} via Orbit Admin Sandbox Fleet`,
    `- **Target VM:** \`${instanceName}\` (\`${rawProj}\` / \`${zone}\`)`,
    `- **Operation:** \`${res.operationName || 'accepted'}\` (status=\`${res.operationStatus || 'RUNNING'}\`)`,
    `- **Rollback Command:** \`gcloud compute instances ${rollbackAction} ${instanceName} --project=${rawProj} --zone=${zone} --quiet\``,
  ]);
  return { ok: true, result: res, auditLog: readAuditLog() };
}, 'POST');

await app.run();
