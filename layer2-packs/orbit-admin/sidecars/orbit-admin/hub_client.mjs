/**
 * Keyless Tier B Agency Hub IAP Bridge (`hub_client.mjs`)
 *
 * Connects the local Orbit Admin sidecar directly to an agency's IAP-protected
 * Tier B Cloud Run Hub (`tier-b-agency-hub/`) using Google's documented keyless
 * Service Account Signed JWT pattern (`iamcredentials.googleapis.com:signJwt`):
 *   - Zero static service-account JSON keys.
 *   - Zero OAuth client secrets or local callback ports.
 *   - Works for both Google Identities and Entra ID Workforce Identity Federation.
 *   - Tokens remain strictly in Node process memory (never written to disk or DOM).
 *   - Subprocess fallback is strictly confined to `execFile('gcloud', args, { shell: false })`.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_ID_RE, SA_EMAIL_RE } from './agency_config_loader.mjs';

const MAX_AUTH_BYTES = 256 * 1024;
const MAX_HUB_BYTES = 2 * 1024 * 1024;
const JWT_LIFETIME_SEC = 900;
const JWT_REFRESH_BUFFER_MS = 180 * 1000;
const ZONE_RE = /^[a-z]+-[a-z0-9]+-[a-z]$/;
const INSTANCE_RE = /^[a-z][a-z0-9-]{1,61}[a-z0-9]$/;
const SANDBOX_ACTIONS = new Set(['start', 'stop']);
const MACHINE_HOURLY_USD = {
  'e2-standard-2': 0.067,
  'e2-standard-4': 0.134,
  'e2-standard-8': 0.268,
  'n2d-standard-4': 0.169,
  'n2d-standard-8': 0.338,
  'c2d-standard-4': 0.181,
  'c3-standard-4': 0.209,
};

let cachedAccessToken = null; // { token: string, expiresAt: number, source: string }
let cachedIapJwt = null; // { key: string, jwt: string, expiresAt: number }
let cachedOperatorAccount = null; // { email: string, checkedAt: number }

function stripBom(str) {
  return typeof str === 'string' ? str.replace(/^\uFEFF/, '') : '';
}

function lstatSafe(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

function runGcloudSafe(args, timeoutMs = 12000) {
  return new Promise((resolve) => {
    if (!process.env.PATH || !process.env.PATH.trim()) {
      resolve('');
      return;
    }
    try {
      execFile('gcloud', args, { shell: false, timeout: timeoutMs, maxBuffer: 128 * 1024 }, (err, stdout) => {
        if (err || !stdout) {
          resolve('');
          return;
        }
        resolve(String(stdout).trim());
      });
    } catch {
      resolve('');
    }
  });
}

function getGcloudConfigDirs() {
  const dirs = [];
  if (process.env.CLOUDSDK_CONFIG && process.env.CLOUDSDK_CONFIG.trim()) {
    dirs.push(path.resolve(process.env.CLOUDSDK_CONFIG.trim()));
  }
  if (process.platform === 'win32' && process.env.APPDATA && process.env.APPDATA.trim()) {
    dirs.push(path.join(process.env.APPDATA.trim(), 'gcloud'));
  }
  dirs.push(path.join(os.homedir(), '.config', 'gcloud'));
  return dirs;
}

function readAdcJsonSafe() {
  const candidates = [];
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS && process.env.GOOGLE_APPLICATION_CREDENTIALS.trim()) {
    candidates.push(path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS.trim()));
  }
  for (const dir of getGcloudConfigDirs()) {
    candidates.push(path.join(dir, 'application_default_credentials.json'));
  }
  for (const cand of candidates) {
    const st = lstatSafe(cand);
    if (st && st.isFile() && !st.isSymbolicLink() && st.size > 0 && st.size <= MAX_AUTH_BYTES) {
      try {
        const parsed = JSON.parse(stripBom(fs.readFileSync(cand, 'utf-8')));
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {}
    }
  }
  return null;
}

function httpsJsonRequest(urlStr, { method = 'GET', headers = {}, bodyStr = null, timeoutMs = 15000, maxBytes = MAX_HUB_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(urlStr);
    } catch {
      reject(new Error('Invalid target URL'));
      return;
    }
    if (parsedUrl.protocol !== 'https:') {
      reject(new Error('HTTPS is strictly required'));
      return;
    }
    const reqHeaders = Object.assign({ Accept: 'application/json' }, headers);
    if (bodyStr !== null) {
      reqHeaders['Content-Length'] = Buffer.byteLength(bodyStr, 'utf-8');
    }
    const req = https.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port ? Number(parsedUrl.port) : 443,
        path: parsedUrl.pathname + parsedUrl.search,
        method,
        headers: reqHeaders,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        let overflow = false;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            overflow = true;
            req.destroy(new Error('Response exceeded maximum byte cap'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (overflow) return;
          const rawText = Buffer.concat(chunks).toString('utf-8');
          let json = null;
          try {
            json = rawText ? JSON.parse(rawText) : null;
          } catch {}
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            rawText,
            json,
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('HTTPS request timed out')));
    req.on('error', (err) => reject(err));
    if (bodyStr !== null) req.write(bodyStr, 'utf-8');
    req.end();
  });
}

async function refreshAdcAccessToken(adc) {
  const form = new URLSearchParams({
    client_id: String(adc.client_id || ''),
    client_secret: String(adc.client_secret || ''),
    refresh_token: String(adc.refresh_token || ''),
    grant_type: 'refresh_token',
  }).toString();
  const res = await httpsJsonRequest('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    bodyStr: form,
    timeoutMs: 8000,
    maxBytes: MAX_AUTH_BYTES,
  });
  if (res.status < 200 || res.status >= 300 || !res.json || typeof res.json.access_token !== 'string') {
    throw new Error(`ADC token refresh failed (HTTP ${res.status})`);
  }
  const expiresInSec = Math.max(60, Number(res.json.expires_in) || 3500);
  return {
    token: res.json.access_token,
    expiresAt: Date.now() + expiresInSec * 1000,
    source: 'adc-refresh',
  };
}

async function resolveAdminAccessToken({ forceRefresh = false } = {}) {
  if (process.env.GOOGLE_OAUTH_ACCESS_TOKEN && process.env.GOOGLE_OAUTH_ACCESS_TOKEN.trim()) {
    return { token: process.env.GOOGLE_OAUTH_ACCESS_TOKEN.trim(), source: 'env-token' };
  }
  if (!forceRefresh && cachedAccessToken && cachedAccessToken.token && cachedAccessToken.expiresAt > Date.now() + 120_000) {
    return cachedAccessToken;
  }
  // Prefer the active gcloud admin login first (matches `gcloud auth login` on workstations), then ADC.
  const userCliTok = await runGcloudSafe(['auth', 'print-access-token']);
  if (userCliTok && userCliTok.length > 20 && !/\s/.test(userCliTok)) {
    cachedAccessToken = { token: userCliTok, expiresAt: Date.now() + 45 * 60 * 1000, source: 'gcloud-user' };
    return cachedAccessToken;
  }
  const adc = readAdcJsonSafe();
  if (adc && adc.type === 'authorized_user' && adc.client_id && adc.client_secret && adc.refresh_token) {
    try {
      const refreshed = await refreshAdcAccessToken(adc);
      cachedAccessToken = refreshed;
      return cachedAccessToken;
    } catch {}
  }
  const adcCliTok = await runGcloudSafe(['auth', 'application-default', 'print-access-token']);
  if (adcCliTok && adcCliTok.length > 20 && !/\s/.test(adcCliTok)) {
    cachedAccessToken = { token: adcCliTok, expiresAt: Date.now() + 45 * 60 * 1000, source: 'gcloud-adc' };
    return cachedAccessToken;
  }
  return null;
}

export function validateHubBaseUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    const h = u.hostname.toLowerCase();
    if (!h || net.isIP(h) !== 0) return '';
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h === 'metadata.google.internal') {
      return '';
    }
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

export function getHubConnectionInfo(agencyConfig) {
  const cfg = agencyConfig && typeof agencyConfig === 'object' ? agencyConfig : {};
  const hub = cfg.enterpriseHub && typeof cfg.enterpriseHub === 'object' ? cfg.enterpriseHub : {};
  const hubBaseUrl = validateHubBaseUrl(hub.hubBaseUrl || '');
  const rawSa = typeof hub.callerServiceAccount === 'string' ? hub.callerServiceAccount.trim().toLowerCase() : '';
  const callerServiceAccount = SA_EMAIL_RE.test(rawSa) ? rawSa : '';
  const enabled = Boolean(hub.enabled && hubBaseUrl);
  const canCallProgrammatic = Boolean(enabled && callerServiceAccount);
  return {
    enabled,
    hubBaseUrl,
    callerServiceAccount,
    canCallProgrammatic,
  };
}

export function clearHubTokenCache() {
  cachedAccessToken = null;
  cachedIapJwt = null;
}

export async function getActiveOperatorAccount() {
  if (cachedOperatorAccount && Date.now() - cachedOperatorAccount.checkedAt < 5 * 60 * 1000) {
    return cachedOperatorAccount.email;
  }
  const acct = await runGcloudSafe(['config', 'get-value', 'core/account', '--quiet'], 2500);
  const clean = acct && acct.includes('@') && !/\s/.test(acct) ? acct.toLowerCase() : 'local-admin';
  cachedOperatorAccount = { email: clean, checkedAt: Date.now() };
  return clean;
}

async function mintSignedIapJwt(hubBaseUrl, callerSa, { forceRefresh = false } = {}) {
  const origin = new URL(hubBaseUrl).origin;
  const cacheKey = `${callerSa}|${origin}`;
  if (!forceRefresh && cachedIapJwt && cachedIapJwt.key === cacheKey && cachedIapJwt.expiresAt > Date.now() + JWT_REFRESH_BUFFER_MS) {
    return cachedIapJwt.jwt;
  }
  const adminAuth = await resolveAdminAccessToken({ forceRefresh });
  if (!adminAuth) {
    throw new Error('No active gcloud or ADC session found on this workstation. Run `gcloud auth login` first.');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const claims = {
    iss: callerSa,
    sub: callerSa,
    aud: `${origin}/*`,
    iat: nowSec,
    exp: nowSec + JWT_LIFETIME_SEC,
  };
  const bodyStr = JSON.stringify({ payload: JSON.stringify(claims) });
  const signUrl = `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(callerSa)}:signJwt`;
  const res = await httpsJsonRequest(signUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminAuth.token}`,
      'Content-Type': 'application/json',
    },
    bodyStr,
    timeoutMs: 10000,
    maxBytes: MAX_AUTH_BYTES,
  });
  if (res.status === 401 && !forceRefresh) {
    cachedAccessToken = null;
    return mintSignedIapJwt(hubBaseUrl, callerSa, { forceRefresh: true });
  }
  if (res.status < 200 || res.status >= 300 || !res.json || typeof res.json.signedJwt !== 'string') {
    const apiMsg = res.json && res.json.error && res.json.error.message ? res.json.error.message : `HTTP ${res.status}`;
    throw new Error(`IAM Credentials signJwt failed for ${callerSa}: ${apiMsg}`);
  }
  cachedIapJwt = {
    key: cacheKey,
    jwt: res.json.signedJwt,
    expiresAt: (nowSec + JWT_LIFETIME_SEC) * 1000,
  };
  return res.json.signedJwt;
}

export async function callHubApi(agencyConfig, { method = 'GET', apiPath = '/api/me', body = null } = {}) {
  const info = getHubConnectionInfo(agencyConfig);
  if (!info.enabled) {
    return {
      ok: false,
      status: 412,
      code: 'HUB_NOT_CONFIGURED',
      error: 'Tier B Agency Hub URL is not configured in Configurations -> Step 4.',
    };
  }
  if (!info.callerServiceAccount) {
    return {
      ok: false,
      status: 412,
      code: 'CALLER_SA_UNSET',
      error: 'Set enterpriseHub.callerServiceAccount in Configurations -> Step 4 to enable 1-pane keyless IAP access.',
    };
  }
  const cleanPath = String(apiPath || '').trim();
  if (!cleanPath.startsWith('/api/') || cleanPath.includes('..') || /\s/.test(cleanPath)) {
    return { ok: false, status: 400, code: 'INVALID_PATH', error: 'Invalid Hub API route path.' };
  }
  const safeMethod = method === 'POST' ? 'POST' : 'GET';
  const bodyStr = safeMethod === 'POST' && body !== null ? JSON.stringify(body) : null;
  const targetUrl = `${info.hubBaseUrl}${cleanPath}`;

  async function attempt(forceRefresh) {
    const signedJwt = await mintSignedIapJwt(info.hubBaseUrl, info.callerServiceAccount, { forceRefresh });
    const headers = { Authorization: `Bearer ${signedJwt}`, Accept: 'application/json' };
    if (bodyStr !== null) headers['Content-Type'] = 'application/json';
    return httpsJsonRequest(targetUrl, { method: safeMethod, headers, bodyStr, timeoutMs: 15000, maxBytes: MAX_HUB_BYTES });
  }

  try {
    let res = await attempt(false);
    if (res.status === 401) {
      cachedIapJwt = null;
      res = await attempt(true);
    }
    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        status: 401,
        code: 'IAP_REDIRECT',
        error: 'IAP redirected request instead of accepting signed JWT. Confirm IAP is enabled and caller SA has roles/iap.httpsResourceAccessor.',
      };
    }
    if (res.status === 403) {
      const msg = (res.json && res.json.error) || 'Access denied by IAP or Hub admin RBAC.';
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        error: `${msg} Verify ${info.callerServiceAccount} has roles/iap.httpsResourceAccessor and is listed in ADMIN_EMAILS.`,
      };
    }
    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        status: res.status || 502,
        code: 'HUB_HTTP_ERROR',
        error: (res.json && res.json.error) || `Hub returned HTTP ${res.status}`,
        data: res.json,
      };
    }
    return {
      ok: true,
      status: res.status,
      data: res.json,
      hubBaseUrl: info.hubBaseUrl,
      callerServiceAccount: info.callerServiceAccount,
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'HUB_BRIDGE_ERROR',
      error: (err && err.message) || 'Failed to reach Tier B Agency Hub',
    };
  }
}

// --- Read-Only Live Project Dashboards Collector (Admin Workstation Session) ---

async function gcpGetJson(urlStr, accessToken, projectId) {
  try {
    const res = await httpsJsonRequest(urlStr, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'x-goog-user-project': projectId,
      },
      timeoutMs: 12000,
      maxBytes: MAX_HUB_BYTES,
    });
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, status: res.status, data: res.json || {} };
    }
    const msg = (res.json && res.json.error && res.json.error.message) || `HTTP ${res.status}`;
    return { ok: false, status: res.status, error: msg.slice(0, 180) };
  } catch (err) {
    return { ok: false, status: 0, error: (err && err.message) || 'Request failed' };
  }
}

async function runProjectReadOnlyBq(projectId, accessToken, sql, windowDays) {
  const payload = JSON.stringify({
    query: sql,
    useLegacySql: false,
    parameterMode: 'NAMED',
    queryParameters: [
      { name: 'windowDays', parameterType: { type: 'INT64' }, parameterValue: { value: String(windowDays) } },
    ],
    maximumBytesBilled: '1073741824',
    timeoutMs: 10000,
  });
  try {
    const res = await httpsJsonRequest(
      `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(projectId)}/queries`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'x-goog-user-project': projectId,
        },
        bodyStr: payload,
        timeoutMs: 12000,
        maxBytes: MAX_HUB_BYTES,
      }
    );
    if (res.status >= 200 && res.status < 300 && res.json) {
      return { ok: true, rows: Array.isArray(res.json.rows) ? res.json.rows : [] };
    }
    const msg = (res.json && res.json.error && res.json.error.message) || `HTTP ${res.status}`;
    return { ok: false, error: msg.slice(0, 180), rows: [] };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'BigQuery request failed', rows: [] };
  }
}

const BQ_DATASET_RE = /^[A-Za-z0-9_]{1,128}$/;

async function discoverTraceDataset(cleanProj, accessToken, preferredDataset = '') {
  const encProj = encodeURIComponent(cleanProj);
  const candidates = [];
  const pushUnique = (id) => {
    const clean = String(id || '').trim();
    if (clean && BQ_DATASET_RE.test(clean) && !candidates.includes(clean)) candidates.push(clean);
  };
  pushUnique(preferredDataset);
  pushUnique('trace_link');

  // Fast-path check on preferred / default trace_link first
  for (const dsId of candidates) {
    const chk = await gcpGetJson(
      `https://bigquery.googleapis.com/bigquery/v2/projects/${encProj}/datasets/${encodeURIComponent(dsId)}/tables/_AllSpans`,
      accessToken,
      cleanProj
    );
    if (chk.ok) return { found: true, dataset: dsId };
  }

  // Fallback discovery: list project BigQuery datasets and probe likely Log Analytics links
  const dsListRes = await gcpGetJson(
    `https://bigquery.googleapis.com/bigquery/v2/projects/${encProj}/datasets?maxResults=60`,
    accessToken,
    cleanProj
  );
  if (dsListRes.ok && Array.isArray(dsListRes.data.datasets)) {
    const extra = dsListRes.data.datasets
      .map((d) => String((d && d.datasetReference && d.datasetReference.datasetId) || ''))
      .filter((id) => id && BQ_DATASET_RE.test(id) && !candidates.includes(id));
    // Prioritize datasets whose names look like trace/log analytics links
    extra.sort((a, b) => {
      const score = (s) => (/trace|span|otel|log|analytics|default/i.test(s) ? 0 : 1);
      return score(a) - score(b) || a.localeCompare(b);
    });
    for (const dsId of extra.slice(0, 10)) {
      const chk = await gcpGetJson(
        `https://bigquery.googleapis.com/bigquery/v2/projects/${encProj}/datasets/${encodeURIComponent(dsId)}/tables/_AllSpans`,
        accessToken,
        cleanProj
      );
      if (chk.ok) return { found: true, dataset: dsId };
    }
  }
  return { found: false, dataset: candidates[0] || 'trace_link' };
}

export async function fetchLiveProjectDashboards(projectId, windowDays = 30, opts = {}) {
  const cleanProj = String(projectId || '').trim();
  if (!PROJECT_ID_RE.test(cleanProj)) {
    return { ok: false, status: 400, error: 'Valid GCP projectId is required.' };
  }
  const days = [7, 30, 90].includes(Number(windowDays)) ? Number(windowDays) : 30;
  let auth = await resolveAdminAccessToken({ forceRefresh: false });
  if (!auth) {
    return {
      ok: false,
      status: 401,
      error: 'No active gcloud or ADC session detected on this workstation. Run `gcloud auth login` first.',
    };
  }

  const encProj = encodeURIComponent(cleanProj);
  const preferredTraceDs = String((opts && opts.traceDataset) || '').trim();
  const traceDiscovery = await discoverTraceDataset(cleanProj, auth.token, preferredTraceDs);
  const traceDataset = traceDiscovery.dataset;

  const summarySql =
    `SELECT COUNT(*) AS total_spans, ` +
    `COUNTIF(STARTS_WITH(name, 'generate_content')) AS llm_spans, ` +
    `COUNTIF(STARTS_WITH(name, 'invoke_agent')) AS agent_spans, ` +
    `COUNTIF(STARTS_WITH(name, 'invoke_connector')) AS connector_spans, ` +
    `COUNTIF(STARTS_WITH(name, 'execute_tool')) AS tool_spans, ` +
    `COUNTIF(CONTAINS_SUBSTR(LOWER(name), 'mcp')) AS mcp_spans ` +
    `FROM \`${cleanProj}.${traceDataset}._AllSpans\` ` +
    `WHERE start_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @windowDays DAY)`;
  const topOpsSql =
    `SELECT name, COUNT(*) AS span_count ` +
    `FROM \`${cleanProj}.${traceDataset}._AllSpans\` ` +
    `WHERE start_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @windowDays DAY) ` +
    `GROUP BY name ORDER BY span_count DESC LIMIT 12`;

  const [dsRes, engRes, ulRes, lcRes, billRes, runRes, iamRes, bqSumRes, bqTopRes] = await Promise.all([
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/collections/default_collection/dataStores?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/collections/default_collection/engines?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/userStores/default_user_store/userLicenses?pageSize=200`, auth.token, cleanProj),
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/licenseConfigs?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://cloudbilling.googleapis.com/v1/projects/${encProj}/billingInfo`, auth.token, cleanProj),
    gcpGetJson(`https://run.googleapis.com/v2/projects/${encProj}/locations/-/services?pageSize=100`, auth.token, cleanProj),
    gcpPostJson(`https://cloudresourcemanager.googleapis.com/v1/projects/${encProj}:getIamPolicy`, auth.token, cleanProj, { options: { requestedPolicyVersion: 3 } }),
    traceDiscovery.found ? runProjectReadOnlyBq(cleanProj, auth.token, summarySql, days) : Promise.resolve({ ok: false, error: `No linked Log Analytics _AllSpans dataset found on ${cleanProj}. Link _Trace to BigQuery to enable OTel span telemetry.`, rows: [] }),
    traceDiscovery.found ? runProjectReadOnlyBq(cleanProj, auth.token, topOpsSql, days) : Promise.resolve({ ok: false, error: '', rows: [] }),
  ]);

  const nowMs = Date.now();
  const dayMs = 86400 * 1000;

  // 1. License configs & Managed Users
  const rawConfigs = lcRes.ok && Array.isArray(lcRes.data.licenseConfigs) ? lcRes.data.licenseConfigs : [];
  const licenseConfigs = rawConfigs.map((c) => ({
    id: String(c.name || '').split('/').pop() || 'config',
    licenseCount: Number(c.licenseCount) || 0,
    tier: String(c.subscriptionTier || 'UNSPECIFIED').replace(/^SUBSCRIPTION_TIER_/, ''),
    state: String(c.state || 'UNKNOWN'),
    term: String(c.subscriptionTerm || '').replace(/^SUBSCRIPTION_TERM_/, ''),
  }));
  const activeConfigs = licenseConfigs.filter((c) => c.state === 'ACTIVE');
  const provisionedSeats = activeConfigs.reduce((acc, c) => acc + c.licenseCount, 0);

  const rawUsers = ulRes.ok && Array.isArray(ulRes.data.userLicenses) ? ulRes.data.userLicenses : [];
  let assignedSeats = 0;
  let active30dUsers = 0;
  let active90dUsers = 0;
  const users = rawUsers.map((u) => {
    const stateStr = String(u.licenseAssignmentState || 'UNKNOWN');
    if (stateStr === 'ASSIGNED') assignedSeats++;
    const loginMs = u.lastLoginTime ? Date.parse(u.lastLoginTime) : NaN;
    const daysSinceLogin = Number.isFinite(loginMs) ? Math.floor((nowMs - loginMs) / dayMs) : null;
    if (daysSinceLogin !== null && daysSinceLogin <= 30) active30dUsers++;
    if (daysSinceLogin !== null && daysSinceLogin <= 90) active90dUsers++;
    return {
      principal: String(u.userPrincipal || '(unknown)'),
      state: stateStr,
      licenseConfig: String(u.licenseConfig || '').split('/').pop() || '',
      createdAt: String(u.createTime || '').slice(0, 10),
      lastLoginAt: u.lastLoginTime ? String(u.lastLoginTime).slice(0, 10) : 'Never',
      daysSinceLogin,
    };
  });

  // 2. Engines & Data Stores
  const rawEngines = engRes.ok && Array.isArray(engRes.data.engines) ? engRes.data.engines : [];
  const dsToEngines = new Map();
  const engines = rawEngines.map((e) => {
    const id = String(e.name || '').split('/').pop() || 'engine';
    const displayName = String(e.displayName || id);
    const dsIds = Array.isArray(e.dataStoreIds) ? e.dataStoreIds : [];
    for (const dsId of dsIds) {
      if (!dsToEngines.has(dsId)) dsToEngines.set(dsId, []);
      dsToEngines.get(dsId).push(displayName);
    }
    return {
      id,
      displayName,
      solutionType: String(e.solutionType || '').replace(/^SOLUTION_TYPE_/, ''),
      dataStoreCount: dsIds.length,
      createdAt: String(e.createTime || '').slice(0, 10),
    };
  });

  const rawStores = dsRes.ok && Array.isArray(dsRes.data.dataStores) ? dsRes.data.dataStores : [];
  let sdpProtectedCount = 0;
  const dataStores = rawStores.map((d) => {
    const id = String(d.name || '').split('/').pop() || 'datastore';
    const hasSdp = Boolean(d.dataProtectionPolicy && Object.keys(d.dataProtectionPolicy).length > 0);
    if (hasSdp) sdpProtectedCount++;
    return {
      id,
      displayName: String(d.displayName || id),
      vertical: String(d.industryVertical || 'GENERIC'),
      solutions: Array.isArray(d.solutionTypes)
        ? d.solutionTypes.map((s) => String(s).replace(/^SOLUTION_TYPE_/, '')).join(', ')
        : '',
      engines: (dsToEngines.get(id) || []).join(', ') || 'Unattached',
      sdpProtected: hasSdp,
      createdAt: String(d.createTime || '').slice(0, 10),
    };
  });

  // 3. Cloud Run Services & Posture
  const rawServices = runRes.ok && Array.isArray(runRes.data.services) ? runRes.data.services : [];
  let iapEnabledCount = 0;
  let defaultComputeSaCount = 0;
  const services = rawServices.map((s) => {
    const parts = String(s.name || '').split('/');
    const svcName = parts[parts.length - 1] || 'service';
    const loc = parts[3] || '';
    const iapEnabled = Boolean(s.iapEnabled || (s.annotations && s.annotations['run.googleapis.com/iap-enabled'] === 'true'));
    const sa = (s.template && s.template.serviceAccount) || '';
    const usesDefaultSa = !sa || sa.endsWith('-compute@developer.gserviceaccount.com');
    if (iapEnabled) iapEnabledCount++;
    if (usesDefaultSa) defaultComputeSaCount++;
    return {
      name: svcName,
      region: loc,
      iapEnabled,
      usesDefaultSa,
      serviceAccount: sa || '(default compute SA)',
      ingress: String(s.ingress || '').replace(/^INGRESS_TRAFFIC_/, ''),
      updatedAt: String(s.updateTime || '').slice(0, 10),
    };
  });

  // 4. Developer Tools & OTel Span Activity
  const sumRow = bqSumRes.ok && bqSumRes.rows[0] && Array.isArray(bqSumRes.rows[0].f) ? bqSumRes.rows[0].f : null;
  const devtoolsAvailable = Boolean(sumRow);
  const totalOtelSpans = sumRow ? Number(sumRow[0]?.v || 0) : 0;
  const llmSpans = sumRow ? Number(sumRow[1]?.v || 0) : 0;
  const agentSpans = sumRow ? Number(sumRow[2]?.v || 0) : 0;
  const connectorSpans = sumRow ? Number(sumRow[3]?.v || 0) : 0;
  const toolSpans = sumRow ? Number(sumRow[4]?.v || 0) : 0;
  const mcpSpans = sumRow ? Number(sumRow[5]?.v || 0) : 0;
  const topOperations = bqTopRes.ok
    ? bqTopRes.rows.map((r) => ({
        name: String(r.f?.[0]?.v || 'unknown'),
        count: Number(r.f?.[1]?.v || 0),
      }))
    : [];

  // 5. Billing & IAM Policy Hygiene
  const billingEnabled = Boolean(billRes.ok && billRes.data.billingEnabled);
  const billingAccount = billRes.ok ? String(billRes.data.billingAccountName || '').replace(/^billingAccounts\//, '') : '';

  const iamBindings = iamRes && iamRes.ok && Array.isArray(iamRes.data.bindings) ? iamRes.data.bindings : [];
  let ownerCount = 0;
  let editorCount = 0;
  let publicBindings = 0;
  for (const b of iamBindings) {
    const members = Array.isArray(b && b.members) ? b.members : [];
    if (b.role === 'roles/owner') ownerCount += members.length;
    if (b.role === 'roles/editor') editorCount += members.length;
    for (const m of members) {
      if (m === 'allUsers' || m === 'allAuthenticatedUsers') publicBindings++;
    }
  }
  const primitiveBindings = ownerCount + editorCount;

  const activationPct = provisionedSeats > 0 ? Number(((assignedSeats / provisionedSeats) * 100).toFixed(1)) : 0;
  const activationBlocker = provisionedSeats > 1000 && activationPct < 10;

  return {
    ok: true,
    projectId: cleanProj,
    windowDays: days,
    checkedAt: new Date().toISOString(),
    sources: {
      discoveryEngine: dsRes.ok || engRes.ok || ulRes.ok || lcRes.ok,
      cloudRun: runRes.ok,
      iamPolicy: Boolean(iamRes && iamRes.ok),
      billing: billRes.ok,
      traceBigQuery: devtoolsAvailable,
      traceDataset,
    },
    sections: {
      adoption: {
        available: lcRes.ok || ulRes.ok || engRes.ok || runRes.ok,
        error: !lcRes.ok && !ulRes.ok ? lcRes.error || ulRes.error || '' : '',
        provisionedSeats,
        assignedSeats,
        active90dUsers,
        active30dUsers,
        activationPct,
        activationBlocker,
        activeLicenseConfigs: activeConfigs.length,
        totalLicenseConfigs: licenseConfigs.length,
        engineCount: engines.length,
        cloudRunServiceCount: services.length,
        licenseConfigs,
        engines,
      },
      devtools: {
        available: devtoolsAvailable,
        dataset: traceDataset,
        error: bqSumRes.ok ? '' : bqSumRes.error || `${traceDataset}._AllSpans not linked on this project`,
        windowDays: days,
        totalOtelSpans,
        llmSpans,
        agentSpans,
        connectorSpans,
        toolSpans,
        mcpSpans,
        topOperations,
      },
      spend: {
        available: billRes.ok || lcRes.ok,
        error: billRes.ok ? '' : billRes.error || '',
        billingEnabled,
        billingAccount,
        activeSeats: provisionedSeats,
        activeLicenseConfigs: activeConfigs.length,
        maximumBytesBilled: 1073741824,
        cloudRunServiceCount: services.length,
        iapEnabledCount,
        defaultComputeSaCount,
        licenseConfigs,
      },
      users: {
        available: ulRes.ok,
        error: ulRes.ok ? '' : ulRes.error || '',
        totalUsers: users.length,
        assignedSeats,
        active30dUsers,
        active90dUsers,
        items: users,
      },
      datastores: {
        available: dsRes.ok,
        error: dsRes.ok ? '' : dsRes.error || '',
        totalDataStores: dataStores.length,
        engineCount: engines.length,
        sdpProtectedCount,
        items: dataStores,
        engines,
      },
      securitySummary: {
        cloudRunTotal: services.length,
        iapEnabledCount,
        dedicatedSaCount: services.length - defaultComputeSaCount,
        defaultComputeSaCount,
        iamAvailable: Boolean(iamRes && iamRes.ok),
        ownerCount,
        editorCount,
        primitiveBindings,
        publicBindings,
      },
    },
  };
}

// --- Wave 4 Cloud Sandbox Fleet Visibility & Gated Lifecycle Controls ---

async function gcpPostJson(urlStr, accessToken, projectId, bodyObj) {
  try {
    const bodyStr = bodyObj !== null && bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      'x-goog-user-project': projectId,
    };
    if (bodyStr) headers['Content-Type'] = 'application/json';
    const res = await httpsJsonRequest(urlStr, {
      method: 'POST',
      headers,
      bodyStr: bodyStr || null,
      timeoutMs: 12000,
      maxBytes: MAX_HUB_BYTES,
    });
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, status: res.status, data: res.json || {} };
    }
    const msg = (res.json && res.json.error && res.json.error.message) || `HTTP ${res.status}`;
    return { ok: false, status: res.status, error: msg.slice(0, 180) };
  } catch (err) {
    return { ok: false, status: 0, error: (err && err.message) || 'Request failed' };
  }
}

function extractLatestMetricByInstance(tsRes, { scale = 1 } = {}) {
  const byId = new Map();
  if (!tsRes || !tsRes.ok || !Array.isArray(tsRes.data.timeSeries)) return byId;
  for (const ts of tsRes.data.timeSeries) {
    const instId = String((ts.resource && ts.resource.labels && ts.resource.labels.instance_id) || '');
    if (!instId) continue;
    const pts = Array.isArray(ts.points) ? ts.points : [];
    if (pts.length === 0) continue;
    const latest = pts[0];
    const valObj = latest && latest.value ? latest.value : {};
    const raw =
      typeof valObj.doubleValue === 'number'
        ? valObj.doubleValue
        : typeof valObj.int64Value === 'string' || typeof valObj.int64Value === 'number'
        ? Number(valObj.int64Value)
        : NaN;
    if (!Number.isFinite(raw)) continue;
    const pct = Number(Math.max(0, Math.min(100, raw * scale)).toFixed(1));
    const endTime = String((latest.interval && latest.interval.endTime) || '');
    const prev = byId.get(instId);
    if (!prev || pct > prev.value) {
      byId.set(instId, { value: pct, sampledAt: endTime });
    }
  }
  return byId;
}

export async function fetchSandboxFleet(projectId, windowHours = 24) {
  const cleanProj = String(projectId || '').trim();
  if (!PROJECT_ID_RE.test(cleanProj)) {
    return { ok: false, status: 400, error: 'Valid GCP projectId is required.' };
  }
  const hours = [24, 168, 720].includes(Number(windowHours)) ? Number(windowHours) : 24;
  const auth = await resolveAdminAccessToken({ forceRefresh: false });
  if (!auth) {
    return {
      ok: false,
      status: 401,
      error: 'No active gcloud or ADC session detected on this workstation. Run `gcloud auth login` first.',
    };
  }

  const encProj = encodeURIComponent(cleanProj);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const sinceIso = new Date(nowMs - hours * 3600 * 1000).toISOString();
  const monSinceIso = new Date(nowMs - Math.min(hours, 24) * 3600 * 1000).toISOString();

  const cpuUrl =
    `https://monitoring.googleapis.com/v3/projects/${encProj}/timeSeries?` +
    `filter=${encodeURIComponent('metric.type="compute.googleapis.com/instance/cpu/utilization"')}` +
    `&interval.startTime=${encodeURIComponent(monSinceIso)}&interval.endTime=${encodeURIComponent(nowIso)}` +
    `&aggregation.alignmentPeriod=300s&aggregation.perSeriesAligner=ALIGN_MEAN&pageSize=100`;
  const memUrl =
    `https://monitoring.googleapis.com/v3/projects/${encProj}/timeSeries?` +
    `filter=${encodeURIComponent('metric.type="agent.googleapis.com/memory/percent_used" AND metric.labels.state="used"')}` +
    `&interval.startTime=${encodeURIComponent(monSinceIso)}&interval.endTime=${encodeURIComponent(nowIso)}` +
    `&aggregation.alignmentPeriod=300s&aggregation.perSeriesAligner=ALIGN_MEAN&pageSize=100`;
  const diskUrl =
    `https://monitoring.googleapis.com/v3/projects/${encProj}/timeSeries?` +
    `filter=${encodeURIComponent('metric.type="agent.googleapis.com/disk/percent_used" AND metric.labels.state="used"')}` +
    `&interval.startTime=${encodeURIComponent(monSinceIso)}&interval.endTime=${encodeURIComponent(nowIso)}` +
    `&aggregation.alignmentPeriod=300s&aggregation.perSeriesAligner=ALIGN_MEAN&pageSize=100`;

  const logEndpoint = 'https://logging.googleapis.com/v2/entries:list';
  const [instRes, polRes, cpuRes, memRes, diskRes, iapLogRes, hostLogRes, natLogRes] = await Promise.all([
    gcpGetJson(
      `https://compute.googleapis.com/compute/v1/projects/${encProj}/aggregated/instances?filter=${encodeURIComponent('labels.wave=wave4-cloud-sandbox')}&maxResults=200`,
      auth.token,
      cleanProj
    ),
    gcpGetJson(
      `https://compute.googleapis.com/compute/v1/projects/${encProj}/aggregated/resourcePolicies?maxResults=200`,
      auth.token,
      cleanProj
    ),
    gcpGetJson(cpuUrl, auth.token, cleanProj),
    gcpGetJson(memUrl, auth.token, cleanProj),
    gcpGetJson(diskUrl, auth.token, cleanProj),
    gcpPostJson(logEndpoint, auth.token, cleanProj, {
      resourceNames: [`projects/${cleanProj}`],
      filter: `(protoPayload.serviceName="iap.googleapis.com" OR (protoPayload.serviceName="oslogin.googleapis.com" AND NOT protoPayload.methodName:"ListLoginProfiles") OR (logName:"orbit_auth" AND jsonPayload.message:"Accepted publickey")) AND timestamp>="${sinceIso}"`,
      orderBy: 'timestamp desc',
      pageSize: 30,
    }),
    gcpPostJson(logEndpoint, auth.token, cleanProj, {
      resourceNames: [`projects/${cleanProj}`],
      filter: `(logName:"orbit_auditd" OR logName:"orbit_auth" OR logName:"orbit_lifecycle" OR logName:"shielded_vm_integrity") AND timestamp>="${sinceIso}"`,
      orderBy: 'timestamp desc',
      pageSize: 50,
    }),
    gcpPostJson(logEndpoint, auth.token, cleanProj, {
      resourceNames: [`projects/${cleanProj}`],
      filter: `logName:"compute.googleapis.com%2Fnat_flows" AND timestamp>="${sinceIso}"`,
      orderBy: 'timestamp desc',
      pageSize: 100,
    }),
  ]);

  // 1. Parse Instance Schedules (Resource Policies)
  const scheduleByName = new Map();
  const schedules = [];
  if (polRes.ok && polRes.data && polRes.data.items && typeof polRes.data.items === 'object') {
    for (const [scopeKey, scopeVal] of Object.entries(polRes.data.items)) {
      const list = Array.isArray(scopeVal && scopeVal.resourcePolicies) ? scopeVal.resourcePolicies : [];
      for (const p of list) {
        if (!p || !p.instanceSchedulePolicy) continue;
        const isp = p.instanceSchedulePolicy;
        const entry = {
          name: String(p.name || ''),
          region: String(p.region || scopeKey).split('/').pop() || '',
          status: String(p.status || 'ACTIVE'),
          vmStartSchedule: String((isp.vmStartSchedule && isp.vmStartSchedule.schedule) || ''),
          vmStopSchedule: String((isp.vmStopSchedule && isp.vmStopSchedule.schedule) || ''),
          timeZone: String(isp.timeZone || 'UTC'),
          description: String(p.description || ''),
        };
        scheduleByName.set(entry.name, entry);
        schedules.push(entry);
      }
    }
  }

  // 2. Host Metrics Maps
  const cpuByInst = extractLatestMetricByInstance(cpuRes, { scale: 100 });
  const memByInst = extractLatestMetricByInstance(memRes, { scale: 1 });
  const diskByInst = extractLatestMetricByInstance(diskRes, { scale: 1 });

  // 3. Parse Wave 4 Sandbox Instances & Compliance Posture
  const instances = [];
  if (instRes.ok && instRes.data && instRes.data.items && typeof instRes.data.items === 'object') {
    for (const [scopeKey, scopeVal] of Object.entries(instRes.data.items)) {
      const list = Array.isArray(scopeVal && scopeVal.instances) ? scopeVal.instances : [];
      for (const inst of list) {
        if (!inst || !inst.name) continue;
        const instId = String(inst.id || '');
        const zone = String(inst.zone || scopeKey).split('/').pop() || '';
        const region = zone.replace(/-[a-z]$/, '');
        const machineType = String(inst.machineType || '').split('/').pop() || 'unknown';
        const status = String(inst.status || 'UNKNOWN');
        const ni = Array.isArray(inst.networkInterfaces) && inst.networkInterfaces[0] ? inst.networkInterfaces[0] : {};
        const privateIp = String(ni.networkIP || '--');
        const publicIp =
          Array.isArray(ni.accessConfigs) && ni.accessConfigs[0] && ni.accessConfigs[0].natIP
            ? String(ni.accessConfigs[0].natIP)
            : '';
        const saEmail =
          Array.isArray(inst.serviceAccounts) && inst.serviceAccounts[0] && inst.serviceAccounts[0].email
            ? String(inst.serviceAccounts[0].email)
            : '';
        const shieldedCfg = inst.shieldedInstanceConfig || {};
        const metaItems = Array.isArray(inst.metadata && inst.metadata.items) ? inst.metadata.items : [];
        const metaMap = new Map(metaItems.map((m) => [String(m.key || ''), String(m.value || '')]));
        const osLogin = String(metaMap.get('enable-oslogin') || '').toUpperCase() === 'TRUE';
        const idleMinutes = Number(metaMap.get('orbit-idle-minutes') || 60);
        const disks = Array.isArray(inst.disks) ? inst.disks : [];
        const cmek = disks.some((d) => Boolean(d && d.diskEncryptionKey && d.diskEncryptionKey.kmsKeyName));
        const confidentialCompute = Boolean(
          inst.confidentialInstanceConfig && inst.confidentialInstanceConfig.enableConfidentialCompute
        );
        const attachedPolicyNames = (Array.isArray(inst.resourcePolicies) ? inst.resourcePolicies : []).map((u) =>
          String(u).split('/').pop()
        );
        const attachedSchedules = attachedPolicyNames
          .map((pn) => scheduleByName.get(pn) || { name: pn, vmStopSchedule: '', vmStartSchedule: '', timeZone: '' })
          .filter((x) => x && x.name);

        const noPublicIp = !publicIp;
        const shieldedVm = Boolean(
          shieldedCfg.enableSecureBoot && shieldedCfg.enableVtpm && shieldedCfg.enableIntegrityMonitoring
        );
        const dedicatedSa = Boolean(saEmail) && !saEmail.endsWith('-compute@developer.gserviceaccount.com');
        const posturePassed = noPublicIp && shieldedVm && osLogin && dedicatedSa;

        const hourlyUsd = MACHINE_HOURLY_USD[machineType] || 0.134;
        const cpuSample = cpuByInst.get(instId) || null;
        const memSample = memByInst.get(instId) || null;
        const diskSample = diskByInst.get(instId) || null;

        instances.push({
          id: instId,
          name: String(inst.name),
          zone,
          region,
          status,
          machineType,
          privateIp,
          publicIp: publicIp || null,
          serviceAccount: saEmail || '(none)',
          idleMinutes: Number.isFinite(idleMinutes) ? idleMinutes : 60,
          createdAt: String(inst.creationTimestamp || '').slice(0, 19).replace('T', ' '),
          lastStartAt: String(inst.lastStartTimestamp || '').slice(0, 19).replace('T', ' '),
          lastStopAt: String(inst.lastStopTimestamp || '').slice(0, 19).replace('T', ' '),
          schedules: attachedSchedules,
          posture: {
            noPublicIp,
            shieldedVm,
            osLogin,
            dedicatedSa,
            cmek,
            confidentialCompute,
            hasSchedule: attachedSchedules.length > 0,
            passed: posturePassed,
          },
          metrics: {
            cpuPct: cpuSample ? cpuSample.value : null,
            memPct: memSample ? memSample.value : null,
            diskPct: diskSample ? diskSample.value : null,
            sampledAt: (cpuSample && cpuSample.sampledAt) || (memSample && memSample.sampledAt) || '',
          },
          cost: {
            hourlyUsd,
            currentHourlyUsd: status === 'RUNNING' ? hourlyUsd : 0,
            monthly24x7Usd: Number((hourlyUsd * 730).toFixed(0)),
            monthlyParkedEstUsd: Number((hourlyUsd * 173).toFixed(0)),
          },
        });
      }
    }
  }
  instances.sort((a, b) => (a.status === 'RUNNING' ? -1 : 1) - (b.status === 'RUNNING' ? -1 : 1) || a.name.localeCompare(b.name));

  // 4. Parse IAP Tunnel, OS Login & SSH Publickey Access Sessions
  const iapEntries = iapLogRes.ok && Array.isArray(iapLogRes.data.entries) ? iapLogRes.data.entries : [];
  const iapPrincipals = new Set();
  const iapSessions = iapEntries.map((e) => {
    const pp = e.protoPayload || {};
    const jp = e.jsonPayload || {};
    const logRaw = decodeURIComponent(String(e.logName || ''));
    if (logRaw.includes('orbit_auth')) {
      const msg = String(jp.message || e.textPayload || '');
      const m = msg.match(/Accepted publickey for (\S+) from (\S+)/);
      const user = m ? m[1] : 'oslogin-user';
      const srcIp = m ? m[2] : 'IAP';
      if (user) iapPrincipals.add(user);
      return {
        timestamp: String(e.timestamp || '').slice(0, 19).replace('T', ' '),
        principal: user,
        method: 'SSH over IAP (' + srcIp + ')',
        target: String((e.resource && e.resource.labels && e.resource.labels.instance_id) || 'sandbox'),
        severity: 'INFO',
      };
    }
    const authInfo = pp.authenticationInfo || {};
    const principal = String(authInfo.principalEmail || '(unknown)');
    if (principal && principal !== '(unknown)') iapPrincipals.add(principal);
    const methodFull = String(pp.methodName || '');
    const methodShort = methodFull.split('.').slice(-2).join('.') || methodFull || 'AuthorizeUser';
    const resName = String(pp.resourceName || '').split('/').slice(-2).join('/') || String(pp.resourceName || '--');
    return {
      timestamp: String(e.timestamp || '').slice(0, 19).replace('T', ' '),
      principal,
      method: methodShort,
      target: resName,
      severity: String(e.severity || 'INFO'),
    };
  });

  // 5. Parse Host Audit, Auth, Lifecycle, and Shielded Integrity Events
  const hostEntries = hostLogRes.ok && Array.isArray(hostLogRes.data.entries) ? hostLogRes.data.entries : [];
  let integrityPassCount = 0;
  let integrityFailCount = 0;
  let tamperAlertCount = 0;
  const decodeAuditHex = (raw) =>
    raw.replace(/proctitle=([0-9A-Fa-f]{4,})/g, (_, hex) => {
      try {
        const buf = Buffer.from(hex.length % 2 === 0 ? hex : hex.slice(0, -1), 'hex');
        const decoded = buf.toString('utf8').replace(/\u0000+/g, ' ').replace(/[^\x20-\x7e]/g, '').trim();
        return decoded ? `cmd="${decoded.slice(0, 140)}"` : `proctitle=${hex.slice(0, 24)}`;
      } catch {
        return `proctitle=${hex.slice(0, 24)}`;
      }
    });
  const auditEvents = hostEntries.map((e) => {
    const logRaw = decodeURIComponent(String(e.logName || ''));
    const streamName = logRaw.split('/').pop() || 'unknown';
    let stream = 'other';
    if (streamName.includes('orbit_auditd')) stream = 'auditd';
    else if (streamName.includes('orbit_auth')) stream = 'auth';
    else if (streamName.includes('orbit_lifecycle')) stream = 'lifecycle';
    else if (streamName.includes('shielded_vm_integrity')) stream = 'integrity';

    const jp = e.jsonPayload || {};
    let msg = String(e.textPayload || jp.message || '');
    if (stream === 'integrity') {
      const earlyOk = jp.earlyBootReportEvent ? jp.earlyBootReportEvent.policyEvaluationPassed !== false : true;
      const lateOk = jp.lateBootReportEvent ? jp.lateBootReportEvent.policyEvaluationPassed !== false : true;
      const passed = earlyOk && lateOk;
      if (passed) integrityPassCount++;
      else integrityFailCount++;
      msg = `Shielded VM boot attestation: early=${earlyOk ? 'PASS' : 'FAIL'}, late=${lateOk ? 'PASS' : 'FAIL'}`;
    } else if (stream === 'auditd') {
      msg = decodeAuditHex(msg);
    }
    if (msg.includes('orbit_identity_config')) tamperAlertCount++;
    return {
      timestamp: String(e.timestamp || '').slice(0, 19).replace('T', ' '),
      stream,
      instanceId: String((e.resource && e.resource.labels && e.resource.labels.instance_id) || '--'),
      severity: String(e.severity || 'DEFAULT'),
      message: msg.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220) || '(structured event)',
    };
  });

  // 5b. Correlate Last Park Reason + Schedule IAM Readiness per Sandbox Instance
  const lastParkByInst = new Map();
  for (const ev of auditEvents) {
    if (ev.stream === 'lifecycle' && ev.instanceId && ev.instanceId !== '--' && !lastParkByInst.has(ev.instanceId)) {
      if (/powering off|idle|stop|park/i.test(ev.message)) {
        lastParkByInst.set(ev.instanceId, { reason: ev.message, at: ev.timestamp });
      }
    }
  }
  const hasStopRole = (bindings) =>
    Array.isArray(bindings) &&
    bindings.some(
      (b) =>
        Array.isArray(b && b.members) &&
        b.members.some((m) => /@compute-system\.iam\.gserviceaccount\.com$/i.test(String(m || ''))) &&
        /roles\/(compute\.instanceAdmin|compute\.admin|editor|owner)|custom/i.test(String(b.role || ''))
    );

  const scheduledVms = instances.filter((vm) => vm.posture.hasSchedule && vm.zone && vm.name);
  let projIamBindingsForSched = null;
  if (scheduledVms.length > 0) {
    const [projIamRes, ...instIamResults] = await Promise.all([
      gcpPostJson(`https://cloudresourcemanager.googleapis.com/v1/projects/${encProj}:getIamPolicy`, auth.token, cleanProj, {
        options: { requestedPolicyVersion: 3 },
      }),
      ...scheduledVms.map((vm) =>
        gcpGetJson(
          `https://compute.googleapis.com/compute/v1/projects/${encProj}/zones/${encodeURIComponent(vm.zone)}/instances/${encodeURIComponent(vm.name)}/getIamPolicy`,
          auth.token,
          cleanProj
        )
      ),
    ]);
    projIamBindingsForSched = projIamRes && projIamRes.ok ? projIamRes.data.bindings : [];
    const projReady = hasStopRole(projIamBindingsForSched);
    scheduledVms.forEach((vm, idx) => {
      const iRes = instIamResults[idx];
      const instReady = Boolean(iRes && iRes.ok && hasStopRole(iRes.data && iRes.data.bindings));
      vm.posture.scheduleIamReady = projReady || instReady;
    });
  }
  for (const vm of instances) {
    const pk = lastParkByInst.get(vm.id);
    if (pk) {
      vm.lastParkReason = pk.reason;
      vm.lastParkAt = pk.at;
    } else if (vm.status !== 'RUNNING' && vm.lastStopAt) {
      vm.lastParkReason = 'Stopped at ' + vm.lastStopAt + ' UTC';
      vm.lastParkAt = vm.lastStopAt;
    } else {
      vm.lastParkReason = '';
      vm.lastParkAt = '';
    }
  }
  for (const sc of schedules) {
    const attachedTo = instances.filter((vm) => vm.schedules.some((s) => s.name === sc.name));
    sc.attachedCount = attachedTo.length;
    sc.iamReady = attachedTo.length > 0 ? attachedTo.every((vm) => vm.posture.scheduleIamReady === true) : null;
  }

  // 6. Aggregate Cloud NAT Top Outbound Destinations
  const natEntries = natLogRes.ok && Array.isArray(natLogRes.data.entries) ? natLogRes.data.entries : [];
  const natAgg = new Map();
  for (const e of natEntries) {
    const conn = (e.jsonPayload && e.jsonPayload.connection) || {};
    const destIp = String(conn.dest_ip || '');
    const destPort = String(conn.dest_port || '');
    if (!destIp) continue;
    const key = `${destIp}:${destPort || '?'}`;
    const cur = natAgg.get(key) || { destIp, destPort: destPort || '--', connections: 0, srcIp: String(conn.src_ip || '') };
    cur.connections++;
    natAgg.set(key, cur);
  }
  const natTopDestinations = Array.from(natAgg.values())
    .sort((a, b) => b.connections - a.connections)
    .slice(0, 12);

  const runningCount = instances.filter((i) => i.status === 'RUNNING').length;
  const parkedCount = instances.filter((i) => i.status === 'TERMINATED' || i.status === 'STOPPED').length;
  const posturePassedCount = instances.filter((i) => i.posture.passed).length;
  const currentBurnHourlyUsd = Number(instances.reduce((a, i) => a + i.cost.currentHourlyUsd, 0).toFixed(3));
  const monthly24x7Usd = instances.reduce((a, i) => a + i.cost.monthly24x7Usd, 0);
  const monthlyParkedEstUsd = instances.reduce((a, i) => a + i.cost.monthlyParkedEstUsd, 0);

  const warnings = [
    !instRes.ok ? `Compute instances: ${instRes.error}` : '',
    !cpuRes.ok && !memRes.ok ? `Cloud Monitoring: ${cpuRes.error || memRes.error}` : '',
    !iapLogRes.ok ? `IAP Logs: ${iapLogRes.error}` : '',
    !hostLogRes.ok ? `Host Audit Logs: ${hostLogRes.error}` : '',
  ].filter(Boolean);

  return {
    ok: true,
    projectId: cleanProj,
    windowHours: hours,
    checkedAt: nowIso,
    summary: {
      totalSandboxes: instances.length,
      runningCount,
      parkedCount,
      posturePassedCount,
      scheduledCount: instances.filter((i) => i.posture.hasSchedule).length,
      iapEventsCount: iapSessions.length,
      uniqueIapPrincipals: iapPrincipals.size,
      auditEventsCount: auditEvents.length,
      tamperAlertCount,
      integrityPassCount,
      integrityFailCount,
      natDestinationsCount: natTopDestinations.length,
      currentBurnHourlyUsd,
      monthly24x7Usd,
      monthlyParkedEstUsd,
      monthlySavingsEstUsd: Math.max(0, monthly24x7Usd - monthlyParkedEstUsd),
    },
    instances,
    schedules,
    iapSessions,
    auditEvents,
    natTopDestinations,
    warnings,
  };
}

export async function controlSandboxInstance({ projectId, zone, instanceName, action }) {
  const cleanProj = String(projectId || '').trim();
  const cleanZone = String(zone || '').trim();
  const cleanName = String(instanceName || '').trim();
  const cleanAction = String(action || '').trim().toLowerCase();

  if (!PROJECT_ID_RE.test(cleanProj)) return { ok: false, status: 400, error: 'Invalid GCP projectId.' };
  if (!ZONE_RE.test(cleanZone)) return { ok: false, status: 400, error: 'Invalid GCP zone.' };
  if (!INSTANCE_RE.test(cleanName)) return { ok: false, status: 400, error: 'Invalid sandbox instance name.' };
  if (!SANDBOX_ACTIONS.has(cleanAction)) return { ok: false, status: 400, error: 'Action must be start or stop.' };

  const auth = await resolveAdminAccessToken({ forceRefresh: false });
  if (!auth) {
    return {
      ok: false,
      status: 401,
      error: 'No active gcloud or ADC session detected on this workstation. Run `gcloud auth login` first.',
    };
  }

  const base = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(cleanProj)}/zones/${encodeURIComponent(cleanZone)}/instances/${encodeURIComponent(cleanName)}`;
  const desc = await gcpGetJson(base, auth.token, cleanProj);
  if (!desc.ok) {
    return { ok: false, status: desc.status || 404, error: desc.error || 'Sandbox VM not found.' };
  }
  const labels = (desc.data && desc.data.labels) || {};
  if (labels.wave !== 'wave4-cloud-sandbox') {
    return {
      ok: false,
      status: 403,
      error: 'Refused: target VM does not carry label wave=wave4-cloud-sandbox.',
    };
  }

  const op = await gcpPostJson(`${base}/${cleanAction}`, auth.token, cleanProj, null);
  if (!op.ok) {
    return { ok: false, status: op.status || 502, error: op.error || `Failed to ${cleanAction} sandbox VM.` };
  }
  return {
    ok: true,
    projectId: cleanProj,
    zone: cleanZone,
    instanceName: cleanName,
    action: cleanAction,
    operationName: String((op.data && op.data.name) || ''),
    operationStatus: String((op.data && op.data.status) || 'RUNNING'),
    targetStatus: cleanAction === 'start' ? 'RUNNING' : 'TERMINATED',
  };
}

