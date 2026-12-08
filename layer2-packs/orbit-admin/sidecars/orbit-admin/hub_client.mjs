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

function runGcloudSafe(args, timeoutMs = 4500) {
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

export async function fetchLiveProjectDashboards(projectId, windowDays = 30) {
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
  const summarySql =
    `SELECT COUNT(*) AS total_spans, ` +
    `COUNTIF(STARTS_WITH(name, 'generate_content')) AS llm_spans, ` +
    `COUNTIF(STARTS_WITH(name, 'invoke_agent')) AS agent_spans, ` +
    `COUNTIF(STARTS_WITH(name, 'invoke_connector')) AS connector_spans, ` +
    `COUNTIF(STARTS_WITH(name, 'execute_tool')) AS tool_spans, ` +
    `COUNTIF(CONTAINS_SUBSTR(LOWER(name), 'mcp')) AS mcp_spans ` +
    `FROM \`${cleanProj}.trace_link._AllSpans\` ` +
    `WHERE start_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @windowDays DAY)`;
  const topOpsSql =
    `SELECT name, COUNT(*) AS span_count ` +
    `FROM \`${cleanProj}.trace_link._AllSpans\` ` +
    `WHERE start_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @windowDays DAY) ` +
    `GROUP BY name ORDER BY span_count DESC LIMIT 12`;

  const [dsRes, engRes, ulRes, lcRes, billRes, runRes, bqSumRes, bqTopRes] = await Promise.all([
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/collections/default_collection/dataStores?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/collections/default_collection/engines?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/userStores/default_user_store/userLicenses?pageSize=200`, auth.token, cleanProj),
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/licenseConfigs?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://cloudbilling.googleapis.com/v1/projects/${encProj}/billingInfo`, auth.token, cleanProj),
    gcpGetJson(`https://run.googleapis.com/v2/projects/${encProj}/locations/-/services?pageSize=100`, auth.token, cleanProj),
    runProjectReadOnlyBq(cleanProj, auth.token, summarySql, days),
    runProjectReadOnlyBq(cleanProj, auth.token, topOpsSql, days),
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

  // 5. Billing Info
  const billingEnabled = Boolean(billRes.ok && billRes.data.billingEnabled);
  const billingAccount = billRes.ok ? String(billRes.data.billingAccountName || '').replace(/^billingAccounts\//, '') : '';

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
      billing: billRes.ok,
      traceBigQuery: devtoolsAvailable,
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
        error: bqSumRes.ok ? '' : bqSumRes.error || 'trace_link._AllSpans not linked on this project',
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
      },
    },
  };
}

