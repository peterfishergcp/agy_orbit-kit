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
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_ID_RE, SA_EMAIL_RE } from './agency_config_loader.mjs';
import {
  formatSafeNetworkError,
  httpsJsonRequestWithCorporateTls,
  loadMergedCorporateCaCerts,
  resolveHttpsProxyUrl,
  sanitizeErrorSecretText,
} from './tls_ca.mjs';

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
let lastAuthDiagnostics = [];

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

export function resolveGcloudCommand({
  platform = process.platform,
  env = process.env,
  lstatFn = lstatSafe,
} = {}) {
  if (platform !== 'win32') return 'gcloud';
  const candidates = [];
  const userProfile = env && typeof env.USERPROFILE === 'string' ? env.USERPROFILE.trim() : '';
  const localAppData = env && typeof env.LOCALAPPDATA === 'string' ? env.LOCALAPPDATA.trim() : '';
  const programFiles = env && typeof env.ProgramFiles === 'string' ? env.ProgramFiles.trim() : '';
  if (userProfile) {
    candidates.push(path.win32.join(userProfile, 'g', 'google-cloud-sdk', 'bin', 'gcloud.cmd'));
  }
  if (localAppData) {
    candidates.push(path.win32.join(localAppData, 'Google', 'Cloud SDK', 'google-cloud-sdk', 'bin', 'gcloud.cmd'));
  }
  if (programFiles) {
    candidates.push(path.win32.join(programFiles, 'Google', 'Cloud SDK', 'google-cloud-sdk', 'bin', 'gcloud.cmd'));
  }
  for (const cand of candidates) {
    const st = lstatFn(cand);
    if (st && st.isFile() && !st.isSymbolicLink()) return cand;
  }
  return 'gcloud.cmd';
}

export function resolveWindowsGcloudPython(gcloudCmdPath, { lstatFn = lstatSafe } = {}) {
  const raw = String(gcloudCmdPath || '').trim();
  if (!/\\bin\\gcloud\.cmd$/i.test(raw)) return null;
  const sdkRoot = raw.slice(0, -'\\bin\\gcloud.cmd'.length);
  const gcloudPy = path.win32.join(sdkRoot, 'lib', 'gcloud.py');
  const pySt = lstatFn(gcloudPy);
  if (!pySt || !pySt.isFile() || pySt.isSymbolicLink()) return null;
  const pyBin = path.win32.join(sdkRoot, 'platform', 'bundledpython', 'python.exe');
  const st = lstatFn(pyBin);
  if (st && st.isFile() && !st.isSymbolicLink()) {
    return { pythonExec: pyBin, gcloudPy };
  }
  return null;
}

function formatGcloudError(err, stderr) {
  const rawErr = stderr ? String(stderr) : (err && err.message) || '';
  const code = err && err.code ? String(err.code) : '';
  if (code === 'ENOENT') {
    return 'gcloud CLI was not found on PATH or standard Windows SDK folders';
  }
  if (/CERTIFICATE_VERIFY_FAILED|SSLError|ssl\.SSLCertVerificationError/i.test(rawErr)) {
    return (
      'gcloud Python SSL verification failed (CERTIFICATE_VERIFY_FAILED). Configure corporate CA PEM ' +
      '(NODE_EXTRA_CA_CERTS, ~/.gemini/config/.corp-ca.pem, or C:\\ProgramData\\Google\\corp-ca.pem) or use ADC / Cloud Run + IAP.'
    );
  }
  return sanitizeErrorSecretText(rawErr).slice(0, 180) || (code ? `gcloud exited (${code})` : 'No active gcloud token');
}

function runGcloudWithDiag(args, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const gcloudBin = resolveGcloudCommand();
    const isBareCommand = gcloudBin === 'gcloud' || gcloudBin === 'gcloud.cmd';
    if (isBareCommand && (!process.env.PATH || !process.env.PATH.trim())) {
      resolve({ ok: false, stdout: '', error: 'PATH is unset and gcloud was not found in standard SDK folders' });
      return;
    }
    try {
      execFile(gcloudBin, args, { shell: false, timeout: timeoutMs, maxBuffer: 128 * 1024 }, (err, stdout, stderr) => {
        const out = stdout ? String(stdout).trim() : '';
        if (!err && out) {
          resolve({ ok: true, stdout: out, error: '' });
          return;
        }
        if (process.platform === 'win32' && err && err.code === 'EINVAL') {
          const winPy = resolveWindowsGcloudPython(gcloudBin);
          if (winPy) {
            const winPyExec = winPy.pythonExec;
            execFile(winPyExec, [winPy.gcloudPy, ...args], { shell: false, timeout: timeoutMs, maxBuffer: 128 * 1024 }, (pyErr, pyStdout, pyStderr) => {
              const pyOut = pyStdout ? String(pyStdout).trim() : '';
              if (!pyErr && pyOut) {
                resolve({ ok: true, stdout: pyOut, error: '' });
                return;
              }
              resolve({ ok: false, stdout: '', error: formatGcloudError(pyErr, pyStderr) });
            });
            return;
          }
        }
        resolve({ ok: false, stdout: '', error: formatGcloudError(err, stderr) });
      });
    } catch (err) {
      resolve({ ok: false, stdout: '', error: sanitizeErrorSecretText((err && err.message) || 'gcloud execution error').slice(0, 140) });
    }
  });
}

async function runGcloudSafe(args, timeoutMs = 12000) {
  const res = await runGcloudWithDiag(args, timeoutMs);
  return res.ok ? res.stdout : '';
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

function httpsJsonRequest(urlStr, opts = {}) {
  return httpsJsonRequestWithCorporateTls(urlStr, {
    method: opts.method || 'GET',
    headers: opts.headers || {},
    bodyStr: opts.bodyStr !== undefined ? opts.bodyStr : null,
    timeoutMs: opts.timeoutMs || 15000,
    maxBytes: opts.maxBytes || MAX_HUB_BYTES,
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
    const apiErr = (res.json && (res.json.error_description || res.json.error)) || `HTTP ${res.status}`;
    throw new Error(`ADC token refresh failed (${sanitizeErrorSecretText(apiErr).slice(0, 120)})`);
  }
  const expiresInSec = Math.max(60, Number(res.json.expires_in) || 3500);
  return {
    token: res.json.access_token,
    expiresAt: Date.now() + expiresInSec * 1000,
    source: 'adc-refresh',
  };
}

export function getLastAuthDiagnostics() {
  return [...lastAuthDiagnostics];
}

function buildNoAuthMessage() {
  const diags = lastAuthDiagnostics.filter(Boolean);
  const detail = diags.length > 0 ? ` Details: ${diags.slice(0, 3).join(' | ')}` : '';
  return (
    'No active Google Cloud session detected on this workstation. Run `gcloud auth login` or `gcloud auth application-default login` ' +
    '(for locked-down zero-gcloud workstations, deploy the read-only Admin Dashboards web app on Cloud Run + IAP).' +
    detail
  );
}

export async function resolveAdminAccessToken({ forceRefresh = false } = {}) {
  lastAuthDiagnostics = [];
  if (process.env.GOOGLE_OAUTH_ACCESS_TOKEN && process.env.GOOGLE_OAUTH_ACCESS_TOKEN.trim()) {
    return { token: process.env.GOOGLE_OAUTH_ACCESS_TOKEN.trim(), source: 'env-token' };
  }
  if (!forceRefresh && cachedAccessToken && cachedAccessToken.token && cachedAccessToken.expiresAt > Date.now() + 120_000) {
    return cachedAccessToken;
  }
  // 1. Prefer active gcloud admin login (matches `gcloud auth login` on workstations, with Windows gcloud.cmd discovery).
  const userCliRes = await runGcloudWithDiag(['auth', 'print-access-token']);
  if (userCliRes.ok && userCliRes.stdout.length > 20 && !/\s/.test(userCliRes.stdout)) {
    cachedAccessToken = { token: userCliRes.stdout, expiresAt: Date.now() + 45 * 60 * 1000, source: 'gcloud-user' };
    return cachedAccessToken;
  }
  if (userCliRes.error) {
    lastAuthDiagnostics.push(`gcloud user: ${userCliRes.error}`);
  }
  // 2. Pure-Node ADC refresh over corporate TLS CA bundle (works even if gcloud Python SSL is broken).
  const adc = readAdcJsonSafe();
  if (adc && adc.type === 'authorized_user' && adc.client_id && adc.client_secret && adc.refresh_token) {
    try {
      const refreshed = await refreshAdcAccessToken(adc);
      cachedAccessToken = refreshed;
      return cachedAccessToken;
    } catch (err) {
      lastAuthDiagnostics.push(`ADC refresh: ${formatSafeNetworkError(err, 'oauth2.googleapis.com')}`);
    }
  }
  // 3. Final fallback: gcloud ADC print-access-token.
  const adcCliRes = await runGcloudWithDiag(['auth', 'application-default', 'print-access-token']);
  if (adcCliRes.ok && adcCliRes.stdout.length > 20 && !/\s/.test(adcCliRes.stdout)) {
    cachedAccessToken = { token: adcCliRes.stdout, expiresAt: Date.now() + 45 * 60 * 1000, source: 'gcloud-adc' };
    return cachedAccessToken;
  }
  if (adcCliRes.error && !lastAuthDiagnostics.some((d) => d.includes(adcCliRes.error))) {
    lastAuthDiagnostics.push(`gcloud ADC: ${adcCliRes.error}`);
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
  cachedOperatorAccount = null;
  lastAuthDiagnostics = [];
}

export function getAdminAuthSummary({ configDir = path.join(os.homedir(), '.gemini', 'config') } = {}) {
  const caInfo = loadMergedCorporateCaCerts({ configDir });
  const proxyUrl = resolveHttpsProxyUrl('oauth2.googleapis.com');
  const adcPresent = Boolean(readAdcJsonSafe());
  const gcloudCommand = resolveGcloudCommand();
  const cachedSource =
    cachedAccessToken && cachedAccessToken.token && cachedAccessToken.expiresAt > Date.now()
      ? cachedAccessToken.source
      : '';
  const signedIn = Boolean(cachedSource) || Boolean(process.env.GOOGLE_OAUTH_ACCESS_TOKEN);
  const activeSource = process.env.GOOGLE_OAUTH_ACCESS_TOKEN
    ? 'env-token'
    : cachedSource || (adcPresent ? 'adc-available' : 'none');
  const activeEmail =
    cachedOperatorAccount && cachedOperatorAccount.email && cachedOperatorAccount.email !== 'local-admin'
      ? cachedOperatorAccount.email
      : '';
  return {
    signedIn,
    email: activeEmail,
    source: activeSource,
    gcloudCommand,
    adcPresent,
    diagnostics: getLastAuthDiagnostics(),
    caPathsLoaded: caInfo.loadedPaths,
    skippedCaSymlinks: caInfo.skippedSymlinks,
    proxyDetected: Boolean(proxyUrl),
  };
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
    throw new Error(buildNoAuthMessage());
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
const BAIC_TABLE_NAME = 'businessaicode_googleapis_com_inference_response';
const VERTEX_SERVICE_ID = 'services/C7E2-9256-1C43';
const CLOUD_RUN_SERVICE_ID = 'services/152E-C115-5142';

async function listProjectBqDatasets(cleanProj, accessToken) {
  const encProj = encodeURIComponent(cleanProj);
  const dsListRes = await gcpGetJson(
    `https://bigquery.googleapis.com/bigquery/v2/projects/${encProj}/datasets?maxResults=80`,
    accessToken,
    cleanProj
  );
  if (!dsListRes.ok || !Array.isArray(dsListRes.data.datasets)) return [];
  return dsListRes.data.datasets
    .map((d) => String((d && d.datasetReference && d.datasetReference.datasetId) || ''))
    .filter((id) => id && BQ_DATASET_RE.test(id));
}

async function discoverTraceDataset(cleanProj, accessToken, preferredDataset = '', allDatasets = []) {
  const encProj = encodeURIComponent(cleanProj);
  const candidates = [];
  const pushUnique = (id) => {
    const clean = String(id || '').trim();
    if (clean && BQ_DATASET_RE.test(clean) && !candidates.includes(clean)) candidates.push(clean);
  };
  pushUnique(preferredDataset);
  pushUnique('trace_link');

  for (const dsId of candidates) {
    const chk = await gcpGetJson(
      `https://bigquery.googleapis.com/bigquery/v2/projects/${encProj}/datasets/${encodeURIComponent(dsId)}/tables/_AllSpans`,
      accessToken,
      cleanProj
    );
    if (chk.ok) return { found: true, dataset: dsId };
  }

  const extra = allDatasets.filter((id) => !candidates.includes(id));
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
  return { found: false, dataset: candidates[0] || 'trace_link' };
}

async function discoverBaicInferenceSource(cleanProj, accessToken, allDatasets = []) {
  const encProj = encodeURIComponent(cleanProj);
  const sinkOrder = [...allDatasets].sort((a, b) => {
    const score = (s) => {
      if (/^ai_token_analytics$/i.test(s)) return 0;
      if (/token|baic|antigravity/i.test(s)) return 1;
      if (/ediscovery|audit|telemetry/i.test(s)) return 2;
      if (/log/i.test(s)) return 3;
      return 4;
    };
    return score(a) - score(b) || a.localeCompare(b);
  });

  // 1. Check for dedicated BigQuery Log Sink table businessaicode_googleapis_com_inference_response
  const sinkChecks = await Promise.all(
    sinkOrder.slice(0, 12).map(async (dsId) => {
      const chk = await gcpGetJson(
        `https://bigquery.googleapis.com/bigquery/v2/projects/${encProj}/datasets/${encodeURIComponent(dsId)}/tables/${BAIC_TABLE_NAME}`,
        accessToken,
        cleanProj
      );
      return chk.ok ? dsId : '';
    })
  );
  const foundSinkDs = sinkChecks.find(Boolean);
  if (foundSinkDs) {
    return { mode: 'bq-sink', dataset: foundSinkDs, table: BAIC_TABLE_NAME, tableRef: `${foundSinkDs}.${BAIC_TABLE_NAME}` };
  }

  // 2. Check for Observability Analytics linked _Default log bucket (_AllLogs)
  const logLinkOrder = [...allDatasets]
    .filter((s) => /default|log|analytics/i.test(s) && !/^trace_link$/i.test(s))
    .sort((a, b) => {
      const score = (s) => (/default.*log|logs_link/i.test(s) ? 0 : 1);
      return score(a) - score(b) || a.localeCompare(b);
    });
  const linkChecks = await Promise.all(
    logLinkOrder.slice(0, 6).map(async (dsId) => {
      const chk = await gcpGetJson(
        `https://bigquery.googleapis.com/bigquery/v2/projects/${encProj}/datasets/${encodeURIComponent(dsId)}/tables/_AllLogs`,
        accessToken,
        cleanProj
      );
      return chk.ok ? dsId : '';
    })
  );
  const foundLinkDs = linkChecks.find(Boolean);
  if (foundLinkDs) {
    return { mode: 'bq-log-analytics', dataset: foundLinkDs, table: '_AllLogs', tableRef: `${foundLinkDs}._AllLogs` };
  }

  return { mode: 'logging-probe', dataset: '', table: '', tableRef: '' };
}

function aggregateBaicRows(rawRows, sourceMeta) {
  const byUser = new Map();
  const byModel = new Map();
  let totalCalls = 0;
  let totalInputTokens = 0;
  let totalCachedTokens = 0;
  let totalOutputTokens = 0;
  let totalThoughtsTokens = 0;
  let totalTokens = 0;
  let totalWtu = 0;
  let totalEstPaygUsd = 0;
  let thirdPartySpendUsd = 0;
  let thirdPartyTokens = 0;
  let thirdPartyCalls = 0;

  for (const r of rawRows) {
    const rawUser = String(r.userId || 'unattributed').trim();
    const displayUser = rawUser.replace(/^user:/i, '') || 'unattributed';
    const provider = String(r.provider || 'Google').trim() || 'Google';
    const model = String(r.model || 'unknown').trim() || 'unknown';
    const surface = String(r.surface || 'antigravity').trim() || 'antigravity';
    const quotaType = String(r.quotaType || 'REGULAR_QUOTA').trim() || 'REGULAR_QUOTA';
    const calls = Number(r.calls) || 0;
    const sessions = Number(r.sessions) || 0;
    const inputTokens = Number(r.inputTokens) || 0;
    const cachedTokens = Number(r.cachedTokens) || 0;
    const outputTokens = Number(r.outputTokens) || 0;
    const thoughtsTokens = Number(r.thoughtsTokens) || 0;
    // Official rule: cachedContentTokenCount is a SUBSET of promptTokenCount; never double-add
    const rowTotal = Number(r.totalTokens) || (inputTokens + outputTokens + thoughtsTokens);
    const wtu = Number(r.wtu) || 0;
    const estPaygUsd = Number(r.estPaygUsd) || 0;
    const isThirdParty = provider.toLowerCase() !== 'google';

    totalCalls += calls;
    totalInputTokens += inputTokens;
    totalCachedTokens += cachedTokens;
    totalOutputTokens += outputTokens;
    totalThoughtsTokens += thoughtsTokens;
    totalTokens += rowTotal;
    totalWtu += wtu;
    totalEstPaygUsd += estPaygUsd;
    if (isThirdParty) {
      thirdPartyCalls += calls;
      thirdPartyTokens += rowTotal;
      thirdPartySpendUsd += estPaygUsd;
    }

    const uKey = `${displayUser}||${provider}`;
    if (!byUser.has(uKey)) {
      byUser.set(uKey, {
        user: displayUser,
        provider,
        isThirdParty,
        models: new Map(),
        surfaces: new Set(),
        quotaTypes: new Set(),
        calls: 0,
        sessions: 0,
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        thoughtsTokens: 0,
        totalTokens: 0,
        wtu: 0,
        estPaygUsd: 0,
      });
    }
    const uAcc = byUser.get(uKey);
    uAcc.calls += calls;
    uAcc.sessions += sessions;
    uAcc.inputTokens += inputTokens;
    uAcc.cachedTokens += cachedTokens;
    uAcc.outputTokens += outputTokens;
    uAcc.thoughtsTokens += thoughtsTokens;
    uAcc.totalTokens += rowTotal;
    uAcc.wtu += wtu;
    uAcc.estPaygUsd += estPaygUsd;
    uAcc.models.set(model, (uAcc.models.get(model) || 0) + rowTotal);
    uAcc.surfaces.add(surface);
    uAcc.quotaTypes.add(quotaType);

    const mKey = `${model}||${provider}`;
    if (!byModel.has(mKey)) {
      byModel.set(mKey, {
        model,
        provider,
        isThirdParty,
        source: sourceMeta.mode === 'cloud-logging-sample' ? 'Cloud Logging (Sample)' : 'Antigravity (BAIC)',
        calls: 0,
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        thoughtsTokens: 0,
        totalTokens: 0,
        wtu: 0,
        estPaygUsd: 0,
      });
    }
    const mAcc = byModel.get(mKey);
    mAcc.calls += calls;
    mAcc.inputTokens += inputTokens;
    mAcc.cachedTokens += cachedTokens;
    mAcc.outputTokens += outputTokens;
    mAcc.thoughtsTokens += thoughtsTokens;
    mAcc.totalTokens += rowTotal;
    mAcc.wtu += wtu;
    mAcc.estPaygUsd += estPaygUsd;
  }

  const perUserBreakdown = Array.from(byUser.values())
    .map((u) => {
      const sortedModels = Array.from(u.models.entries()).sort((a, b) => b[1] - a[1]);
      return {
        user: u.user,
        provider: u.provider,
        isThirdParty: u.isThirdParty,
        topModel: sortedModels[0] ? sortedModels[0][0] : 'unknown',
        models: sortedModels.slice(0, 4).map((x) => x[0]),
        surfaces: Array.from(u.surfaces),
        quotaTypes: Array.from(u.quotaTypes),
        calls: u.calls,
        sessions: u.sessions,
        inputTokens: u.inputTokens,
        cachedTokens: u.cachedTokens,
        cacheHitPct: u.inputTokens > 0 ? Number(((u.cachedTokens / u.inputTokens) * 100).toFixed(1)) : 0,
        outputTokens: u.outputTokens,
        thoughtsTokens: u.thoughtsTokens,
        totalTokens: u.totalTokens,
        wtu: u.wtu,
        estPaygUsd: Number(u.estPaygUsd.toFixed(4)),
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const baicModels = Array.from(byModel.values())
    .map((m) => ({
      ...m,
      cacheHitPct: m.inputTokens > 0 ? Number(((m.cachedTokens / m.inputTokens) * 100).toFixed(1)) : 0,
      estPaygUsd: Number(m.estPaygUsd.toFixed(4)),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const uniqueUsers = new Set(perUserBreakdown.map((u) => u.user)).size;
  const cacheHitPct = totalInputTokens > 0 ? Number(((totalCachedTokens / totalInputTokens) * 100).toFixed(1)) : 0;
  // Conservative illustrative prompt-cache discount estimate (~75% off $1.25/1M uncached input blend = ~$0.9375/1M cached tokens)
  const estCacheSavingsUsd = Number(((totalCachedTokens / 1e6) * 0.9375).toFixed(2));

  return {
    available: perUserBreakdown.length > 0 || baicModels.length > 0,
    mode: sourceMeta.mode,
    tableRef: sourceMeta.tableRef || '',
    note: sourceMeta.note || '',
    error: sourceMeta.error || '',
    summary: {
      totalCalls,
      totalUsers: uniqueUsers,
      totalInputTokens,
      totalCachedTokens,
      cacheHitPct,
      totalOutputTokens,
      totalThoughtsTokens,
      totalTokens,
      totalWtu,
      totalEstPaygUsd: Number(totalEstPaygUsd.toFixed(4)),
      thirdPartySpendUsd: Number(thirdPartySpendUsd.toFixed(4)),
      thirdPartyTokens,
      thirdPartyCalls,
      estCacheSavingsUsd,
    },
    perUserBreakdown,
    baicModels,
  };
}

async function fetchBaicTokenomics(cleanProj, accessToken, windowDays, baicSource) {
  if (baicSource.mode === 'bq-sink') {
    const sql =
      `SELECT ` +
      `COALESCE(NULLIF(labels.user_id, ''), 'unattributed') AS user_id, ` +
      `COALESCE(NULLIF(labels.model_provider, ''), 'Google') AS provider, ` +
      `COALESCE(NULLIF(labels.model, ''), 'unknown') AS model, ` +
      `COALESCE(NULLIF(labels.client_name, ''), 'antigravity') AS surface, ` +
      `COALESCE(NULLIF(jsonpayload_v1_inferenceresponselog.metadata.quotaType, ''), 'REGULAR_QUOTA') AS quota_type, ` +
      `COUNT(*) AS calls, ` +
      `COUNT(DISTINCT NULLIF(labels.trajectory_id, '')) AS sessions, ` +
      `SUM(COALESCE(SAFE_CAST(jsonpayload_v1_inferenceresponselog.metadata.promptTokenCount AS INT64), 0)) AS input_tokens, ` +
      `SUM(COALESCE(SAFE_CAST(jsonpayload_v1_inferenceresponselog.metadata.cachedContentTokenCount AS INT64), 0)) AS cached_tokens, ` +
      `SUM(COALESCE(SAFE_CAST(jsonpayload_v1_inferenceresponselog.metadata.candidatesTokenCount AS INT64), 0)) AS output_tokens, ` +
      `SUM(COALESCE(SAFE_CAST(jsonpayload_v1_inferenceresponselog.metadata.thoughtsTokenCount AS INT64), 0)) AS thoughts_tokens, ` +
      `SUM(COALESCE(SAFE_CAST(jsonpayload_v1_inferenceresponselog.metadata.totalTokenCount AS INT64), 0)) AS total_tokens, ` +
      `SUM(COALESCE(SAFE_CAST(jsonpayload_v1_inferenceresponselog.metadata.quotaUnitsConsumedWtu AS INT64), 0)) AS total_wtu, ` +
      `SUM(COALESCE(SAFE_CAST(jsonpayload_v1_inferenceresponselog.metadata.estimatedPaygCostUsd AS FLOAT64), 0.0)) AS est_payg_usd ` +
      `FROM \`${cleanProj}.${baicSource.dataset}.${BAIC_TABLE_NAME}\` ` +
      `WHERE timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @windowDays DAY) ` +
      `GROUP BY 1, 2, 3, 4, 5 ORDER BY total_tokens DESC LIMIT 200`;
    const bqRes = await runProjectReadOnlyBq(cleanProj, accessToken, sql, windowDays);
    if (bqRes.ok) {
      const mapped = bqRes.rows.map((r) => ({
        userId: r.f?.[0]?.v,
        provider: r.f?.[1]?.v,
        model: r.f?.[2]?.v,
        surface: r.f?.[3]?.v,
        quotaType: r.f?.[4]?.v,
        calls: Number(r.f?.[5]?.v || 0),
        sessions: Number(r.f?.[6]?.v || 0),
        inputTokens: Number(r.f?.[7]?.v || 0),
        cachedTokens: Number(r.f?.[8]?.v || 0),
        outputTokens: Number(r.f?.[9]?.v || 0),
        thoughtsTokens: Number(r.f?.[10]?.v || 0),
        totalTokens: Number(r.f?.[11]?.v || 0),
        wtu: Number(r.f?.[12]?.v || 0),
        estPaygUsd: Number(r.f?.[13]?.v || 0),
      }));
      return aggregateBaicRows(mapped, { mode: 'bq-sink', tableRef: baicSource.tableRef });
    }
    return aggregateBaicRows([], { mode: 'unconfigured', tableRef: baicSource.tableRef, error: bqRes.error });
  }

  if (baicSource.mode === 'bq-log-analytics') {
    const sql =
      `SELECT ` +
      `COALESCE(NULLIF(JSON_VALUE(labels.user_id), ''), 'unattributed') AS user_id, ` +
      `COALESCE(NULLIF(JSON_VALUE(labels.model_provider), ''), 'Google') AS provider, ` +
      `COALESCE(NULLIF(JSON_VALUE(labels.model), ''), 'unknown') AS model, ` +
      `COALESCE(NULLIF(JSON_VALUE(labels.client_name), ''), 'antigravity') AS surface, ` +
      `COALESCE(NULLIF(JSON_VALUE(json_payload.metadata.quotaType), ''), 'REGULAR_QUOTA') AS quota_type, ` +
      `COUNT(*) AS calls, ` +
      `COUNT(DISTINCT NULLIF(JSON_VALUE(labels.trajectory_id), '')) AS sessions, ` +
      `SUM(COALESCE(SAFE_CAST(JSON_VALUE(json_payload.metadata.promptTokenCount) AS INT64), 0)) AS input_tokens, ` +
      `SUM(COALESCE(SAFE_CAST(JSON_VALUE(json_payload.metadata.cachedContentTokenCount) AS INT64), 0)) AS cached_tokens, ` +
      `SUM(COALESCE(SAFE_CAST(JSON_VALUE(json_payload.metadata.candidatesTokenCount) AS INT64), 0)) AS output_tokens, ` +
      `SUM(COALESCE(SAFE_CAST(JSON_VALUE(json_payload.metadata.thoughtsTokenCount) AS INT64), 0)) AS thoughts_tokens, ` +
      `SUM(COALESCE(SAFE_CAST(JSON_VALUE(json_payload.metadata.totalTokenCount) AS INT64), 0)) AS total_tokens, ` +
      `SUM(COALESCE(SAFE_CAST(JSON_VALUE(json_payload.metadata.quotaUnitsConsumedWtu) AS INT64), 0)) AS total_wtu, ` +
      `SUM(COALESCE(SAFE_CAST(JSON_VALUE(json_payload.metadata.estimatedPaygCostUsd) AS FLOAT64), 0.0)) AS est_payg_usd ` +
      `FROM \`${cleanProj}.${baicSource.dataset}._AllLogs\` ` +
      `WHERE log_id = 'businessaicode.googleapis.com/inference_response' ` +
      `AND timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @windowDays DAY) ` +
      `GROUP BY 1, 2, 3, 4, 5 ORDER BY total_tokens DESC LIMIT 200`;
    const bqRes = await runProjectReadOnlyBq(cleanProj, accessToken, sql, windowDays);
    if (bqRes.ok && bqRes.rows.length > 0) {
      const mapped = bqRes.rows.map((r) => ({
        userId: r.f?.[0]?.v,
        provider: r.f?.[1]?.v,
        model: r.f?.[2]?.v,
        surface: r.f?.[3]?.v,
        quotaType: r.f?.[4]?.v,
        calls: Number(r.f?.[5]?.v || 0),
        sessions: Number(r.f?.[6]?.v || 0),
        inputTokens: Number(r.f?.[7]?.v || 0),
        cachedTokens: Number(r.f?.[8]?.v || 0),
        outputTokens: Number(r.f?.[9]?.v || 0),
        thoughtsTokens: Number(r.f?.[10]?.v || 0),
        totalTokens: Number(r.f?.[11]?.v || 0),
        wtu: Number(r.f?.[12]?.v || 0),
        estPaygUsd: Number(r.f?.[13]?.v || 0),
      }));
      return aggregateBaicRows(mapped, { mode: 'bq-log-analytics', tableRef: baicSource.tableRef });
    }
  }

  // Fallback read-only Cloud Logging probe (detects live Metadata logging even before BigQuery link/sink)
  const sinceIso = new Date(Date.now() - windowDays * 86400 * 1000).toISOString();
  const logRes = await gcpPostJson('https://logging.googleapis.com/v2/entries:list', accessToken, cleanProj, {
    resourceNames: [`projects/${cleanProj}`],
    filter: `logName="projects/${cleanProj}/logs/businessaicode.googleapis.com%2Finference_response" AND timestamp>="${sinceIso}"`,
    orderBy: 'timestamp desc',
    pageSize: 100,
  });
  const entries = logRes.ok && Array.isArray(logRes.data.entries) ? logRes.data.entries : [];
  if (entries.length > 0) {
    const mapped = entries.map((e) => {
      const lbl = e.labels || {};
      const md = (e.jsonPayload && e.jsonPayload.metadata) || {};
      return {
        userId: lbl.user_id || 'unattributed',
        provider: lbl.model_provider || 'Google',
        model: lbl.model || 'unknown',
        surface: lbl.client_name || 'antigravity',
        quotaType: md.quotaType || 'REGULAR_QUOTA',
        calls: 1,
        sessions: lbl.trajectory_id ? 1 : 0,
        inputTokens: Number(md.promptTokenCount || 0),
        cachedTokens: Number(md.cachedContentTokenCount || 0),
        outputTokens: Number(md.candidatesTokenCount || 0),
        thoughtsTokens: Number(md.thoughtsTokenCount || 0),
        totalTokens: Number(md.totalTokenCount || 0),
        wtu: Number(md.quotaUnitsConsumedWtu || 0),
        estPaygUsd: Number(md.estimatedPaygCostUsd || 0),
      };
    });
    return aggregateBaicRows(mapped, {
      mode: 'cloud-logging-sample',
      tableRef: 'Cloud Logging (latest ' + entries.length + ' entries)',
      note: 'Metadata logging is active. Link _Default to BigQuery or create a BigQuery sink for full 30-90d FinOps totals.',
    });
  }

  return aggregateBaicRows([], {
    mode: 'unconfigured',
    note: 'Enable AI Developer Tools Metadata logging + route businessaicode.googleapis.com/inference_response to BigQuery to unlock per-user tokens, WTU, and 1P/3P cost.',
  });
}

async function fetchProjectSpendCaps(cleanProj, accessToken, billingAccountId, projectNumber) {
  if (!billingAccountId) {
    return { available: false, status: 'no-billing', error: 'No active Cloud Billing account linked.', aiPlatformCap: null, cloudRunCap: null, projectBudgets: [] };
  }
  const url = `https://billingbudgets.googleapis.com/v1/billingAccounts/${encodeURIComponent(billingAccountId)}/budgets?pageSize=100`;
  const res = await gcpGetJson(url, accessToken, cleanProj);
  if (!res.ok) {
    const err = String(res.error || '');
    const status = /not enabled|has not been used|disabled/i.test(err)
      ? 'api-disabled'
      : res.status === 403
      ? 'permission-denied'
      : 'unavailable';
    return { available: false, status, error: err, aiPlatformCap: null, cloudRunCap: null, projectBudgets: [] };
  }
  const allBudgets = Array.isArray(res.data.budgets) ? res.data.budgets : [];
  const projMatchA = `projects/${cleanProj}`;
  const projMatchB = projectNumber ? `projects/${projectNumber}` : '';

  let aiPlatformCap = null;
  let cloudRunCap = null;
  const projectBudgets = [];

  for (const b of allBudgets) {
    const filter = b.budgetFilter || {};
    const projs = Array.isArray(filter.projects) ? filter.projects : [];
    const matchesProject =
      projs.includes(projMatchA) || (projMatchB && projs.includes(projMatchB));
    if (!matchesProject) continue;

    const services = Array.isArray(filter.services) ? filter.services : [];
    const specAmt = b.amount && b.amount.specifiedAmount ? b.amount.specifiedAmount : null;
    const amountUsd = specAmt ? Number(specAmt.units || 0) + Number(specAmt.nanos || 0) / 1e9 : null;
    const currencyCode = (specAmt && specAmt.currencyCode) || 'USD';
    const spendCap = b.spendCap || null;
    const item = {
      displayName: String(b.displayName || 'Project Budget'),
      amountUsd,
      currencyCode,
      calendarPeriod: String(filter.calendarPeriod || 'MONTH'),
      services,
      isHardSpendCap: Boolean(spendCap),
      spendCapState: spendCap ? String(spendCap.outputState || spendCap.inputState || 'CONFIGURED') : 'ALERT_ONLY',
    };
    projectBudgets.push(item);

    if (services.length === 1 && services[0] === VERTEX_SERVICE_ID) {
      if (!aiPlatformCap || item.isHardSpendCap) aiPlatformCap = item;
    } else if (services.length === 1 && services[0] === CLOUD_RUN_SERVICE_ID) {
      if (!cloudRunCap || item.isHardSpendCap) cloudRunCap = item;
    }
  }

  return {
    available: true,
    status: aiPlatformCap && aiPlatformCap.isHardSpendCap ? 'configured' : 'not-set',
    error: '',
    aiPlatformCap,
    cloudRunCap,
    projectBudgets,
  };
}

function decodeFirestoreValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return String(v.stringValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('timestampValue' in v) return String(v.timestampValue);
  if ('mapValue' in v && v.mapValue && v.mapValue.fields) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields)) {
      out[k] = decodeFirestoreValue(val);
    }
    return out;
  }
  return null;
}

export function formatBillingMonthTz(nowMs = Date.now(), timeZone = 'America/Los_Angeles') {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: String(timeZone || 'America/Los_Angeles').trim(),
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(new Date(nowMs));
    let y = '';
    let m = '';
    for (const p of parts) {
      if (p.type === 'year') y = p.value;
      if (p.type === 'month') m = p.value;
    }
    if (y && m) return `${y}-${m}`;
  } catch {}
  return new Date(nowMs).toISOString().slice(0, 7);
}

const RATEV2_TIER_SPECS = [
  {
    tierId: 'enterprise_plus',
    tierLabel: 'Enterprise Plus',
    netUsageMetric: 'discoveryengine.googleapis.com/quota/ratev2/agentic_wtu_tier_enterprise_plus_pp_weekly_regional/net_usage',
    limitMetric: 'discoveryengine.googleapis.com/quota/ratev2/agentic_wtu_tier_enterprise_plus_pp_weekly_regional/limit',
  },
  {
    tierId: 'enterprise_standard',
    tierLabel: 'Enterprise Standard',
    netUsageMetric: 'discoveryengine.googleapis.com/quota/ratev2/agentic_wtu_tier_enterprise_standard_pp_weekly_regional/net_usage',
    limitMetric: 'discoveryengine.googleapis.com/quota/ratev2/agentic_wtu_tier_enterprise_standard_pp_weekly_regional/limit',
  },
];

function parseWindowDurationSec(windowSize) {
  const s = String(windowSize || '7d').trim().toLowerCase();
  const m = s.match(/^(\d+)\s*([dhms])$/);
  if (!m) return 7 * 86400;
  const n = Number(m[1]);
  if (m[2] === 'd') return n * 86400;
  if (m[2] === 'h') return n * 3600;
  if (m[2] === 'm') return n * 60;
  return n;
}

function readMonitoringPointValue(point) {
  if (!point || !point.value) return 0;
  const raw = point.value.int64Value ?? point.value.doubleValue ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

export function parseRatev2PooledQuota(tierPayloads = [], nowMs = Date.now()) {
  const checkedAt = new Date(nowMs).toISOString();
  const tiers = [];
  let anyApiOk = false;
  let firstError = '';

  for (const item of tierPayloads) {
    const usageRes = item && item.usageRes;
    const limitRes = item && item.limitRes;
    if ((usageRes && usageRes.ok) || (limitRes && limitRes.ok)) anyApiOk = true;
    if (!firstError && usageRes && !usageRes.ok && usageRes.error) firstError = usageRes.error;
    if (!firstError && limitRes && !limitRes.ok && limitRes.error) firstError = limitRes.error;

    const limitByLoc = new Map();
    const limitSeries = limitRes && limitRes.ok && Array.isArray(limitRes.data?.timeSeries) ? limitRes.data.timeSeries : [];
    for (const s of limitSeries) {
      const labels = (s && s.metric && s.metric.labels) || {};
      const loc = String(labels.regional_location || s?.resource?.labels?.location || 'global');
      const pt = Array.isArray(s.points) && s.points[0] ? s.points[0] : null;
      const val = readMonitoringPointValue(pt);
      const sampleAt = String(pt?.interval?.endTime || pt?.interval?.startTime || '');
      const prev = limitByLoc.get(loc);
      if (!prev || val > prev.limit) {
        limitByLoc.set(loc, {
          limit: val,
          limitName: String(labels.limit_name || ''),
          windowSize: String(labels.window_size || '7d'),
          latestSampleAt: sampleAt,
        });
      }
    }

    const usageByLoc = new Map();
    const usageSeries = usageRes && usageRes.ok && Array.isArray(usageRes.data?.timeSeries) ? usageRes.data.timeSeries : [];
    for (const s of usageSeries) {
      const labels = (s && s.metric && s.metric.labels) || {};
      const loc = String(labels.regional_location || s?.resource?.labels?.location || 'global');
      const windowSize = String(labels.window_size || '7d');
      const windowDurSec = parseWindowDurationSec(windowSize);
      const wstSec = Number(labels.window_start_time || 0);
      const pt = Array.isArray(s.points) && s.points[0] ? s.points[0] : null;
      const val = readMonitoringPointValue(pt);
      const sampleAt = String(pt?.interval?.endTime || pt?.interval?.startTime || '');
      const resetMs = Number.isFinite(wstSec) && wstSec > 0 ? (wstSec + windowDurSec) * 1000 : 0;

      // Keep strictly active (unexpired) 7-day floating windows.
      if (resetMs > 0 && resetMs <= nowMs) continue;

      let agg = usageByLoc.get(loc);
      if (!agg) {
        agg = {
          netUsage: 0,
          activeBuckets: 0,
          dominantVal: -1,
          windowStartSec: 0,
          windowResetMs: 0,
          windowSize,
          limitName: String(labels.limit_name || ''),
          latestSampleAt: sampleAt,
        };
        usageByLoc.set(loc, agg);
      }
      agg.netUsage += val;
      agg.activeBuckets += 1;
      if (sampleAt && (!agg.latestSampleAt || sampleAt > agg.latestSampleAt)) agg.latestSampleAt = sampleAt;
      if (wstSec > 0 && (val > agg.dominantVal || (val === agg.dominantVal && wstSec > agg.windowStartSec))) {
        agg.dominantVal = val;
        agg.windowStartSec = wstSec;
        agg.windowResetMs = resetMs;
        agg.windowSize = windowSize;
      }
    }

    const allLocs = Array.from(new Set([...limitByLoc.keys(), ...usageByLoc.keys()])).sort();
    for (const loc of allLocs) {
      const lim = limitByLoc.get(loc) || { limit: 0, limitName: '', windowSize: '7d', latestSampleAt: '' };
      const usg = usageByLoc.get(loc) || null;
      const netUsage = usg ? Math.round(usg.netUsage) : 0;
      const limit = Math.round(lim.limit || 0);
      if (limit <= 0 && netUsage <= 0) continue;
      const utilizationPct = limit > 0 ? Number(((netUsage / limit) * 100).toFixed(2)) : 0;
      const windowStartSec = usg ? usg.windowStartSec : 0;
      const windowResetMs = usg ? usg.windowResetMs : 0;
      tiers.push({
        tierId: item.tierId,
        tierLabel: item.tierLabel,
        location: loc,
        limitName: (usg && usg.limitName) || lim.limitName || '',
        windowSize: (usg && usg.windowSize) || lim.windowSize || '7d',
        netUsage,
        limit,
        utilizationPct,
        windowStartSec,
        windowStartAt: windowStartSec > 0 ? new Date(windowStartSec * 1000).toISOString() : '',
        windowResetAt: windowResetMs > 0 ? new Date(windowResetMs).toISOString() : '',
        msUntilReset: windowResetMs > nowMs ? windowResetMs - nowMs : 0,
        activeBuckets: usg ? usg.activeBuckets : 0,
        windowState: usg && usg.activeBuckets > 0 ? 'active' : 'idle',
        latestSampleAt: (usg && usg.latestSampleAt) || lim.latestSampleAt || '',
      });
    }
  }

  const totalNetUsage = tiers.reduce((acc, t) => acc + t.netUsage, 0);
  const totalLimit = tiers.reduce((acc, t) => acc + t.limit, 0);
  const overallUtilizationPct = totalLimit > 0 ? Number(((totalNetUsage / totalLimit) * 100).toFixed(2)) : 0;
  const activeResetTiers = tiers.filter((t) => t.windowResetAt).sort((a, b) => b.netUsage - a.netUsage);

  return {
    available: tiers.length > 0,
    status: tiers.length > 0 ? 'live' : anyApiOk ? 'no-data' : 'unavailable',
    error: tiers.length > 0 || anyApiOk ? '' : firstError,
    checkedAt,
    tiers,
    primaryResetAt: activeResetTiers[0]?.windowResetAt || '',
    totalNetUsage,
    totalLimit,
    overallUtilizationPct,
  };
}

async function fetchPooledWtuQuota(cleanProj, accessToken, nowMs = Date.now()) {
  const encProj = encodeURIComponent(cleanProj);
  const startIso = new Date(nowMs - 7 * 86400 * 1000).toISOString();
  const endIso = new Date(nowMs).toISOString();
  const buildUrl = (metricType) => {
    const qs = new URLSearchParams({
      filter: `metric.type="${metricType}"`,
      'interval.startTime': startIso,
      'interval.endTime': endIso,
      'aggregation.alignmentPeriod': '3600s',
      'aggregation.perSeriesAligner': 'ALIGN_MAX',
    });
    return `https://monitoring.googleapis.com/v3/projects/${encProj}/timeSeries?${qs.toString()}`;
  };

  const results = await Promise.all(
    RATEV2_TIER_SPECS.map(async (spec) => {
      const [usageRes, limitRes] = await Promise.all([
        gcpGetJson(buildUrl(spec.netUsageMetric), accessToken, cleanProj),
        gcpGetJson(buildUrl(spec.limitMetric), accessToken, cleanProj),
      ]);
      return { ...spec, usageRes, limitRes };
    })
  );
  return parseRatev2PooledQuota(results, nowMs);
}

export function parseUserCapsStatusDoc(res, nowMs = Date.now()) {
  if (!res || !res.ok) {
    return {
      available: false,
      status: res && res.status ? res.status : 0,
      mode: 'unknown',
      enforcementBackend: '',
      monthlyCapUsd: null,
      weeklyQuotaCapUsd: null,
      velocityCapUsd: null,
      costBasis: '',
      billingTimezone: '',
      currentMonth: '',
      currentWeekKey: '',
      weeklyWindowStart: '',
      weeklyWindowResetAt: '',
      adminUnblockEnabled: false,
      updatedAt: '',
      stale: false,
    };
  }
  const f = (res.data && res.data.fields) || {};
  const modeRaw = String(decodeFirestoreValue(f.mode) || '').trim().toLowerCase();
  const mode = modeRaw === 'monitor' || modeRaw === 'enforce' ? modeRaw : 'unknown';
  const capVal = decodeFirestoreValue(f.monthlyCapUsd);
  const weeklyCapVal = decodeFirestoreValue(f.weeklyQuotaCapUsd);
  const velVal = decodeFirestoreValue(f.velocityCapUsd);
  const monthlyCapUsd = capVal !== null && capVal !== undefined && Number.isFinite(Number(capVal)) ? Number(capVal) : null;
  const weeklyQuotaCapUsd =
    weeklyCapVal !== null && weeklyCapVal !== undefined && Number.isFinite(Number(weeklyCapVal)) && Number(weeklyCapVal) > 0
      ? Number(weeklyCapVal)
      : null;
  const velocityCapUsd = velVal !== null && velVal !== undefined && Number.isFinite(Number(velVal)) ? Number(velVal) : null;
  const costBasis = String(decodeFirestoreValue(f.costBasis) || '');
  const billingTimezone = String(decodeFirestoreValue(f.billingTimezone) || '');
  const currentMonth = String(decodeFirestoreValue(f.currentMonth) || '');
  const currentWeekKey = String(decodeFirestoreValue(f.currentWeekKey) || '');
  const weeklyWindowStart = String(decodeFirestoreValue(f.weeklyWindowStart) || '');
  const weeklyWindowResetAt = String(decodeFirestoreValue(f.weeklyWindowResetAt) || '');
  const enforcementBackend = String(decodeFirestoreValue(f.enforcementBackend) || '');
  const adminUnblockEnabled = Boolean(decodeFirestoreValue(f.adminUnblockEnabled));
  const updatedAtRaw = decodeFirestoreValue(f.updatedAt);
  const updatedAt = updatedAtRaw ? String(updatedAtRaw) : '';
  const updatedMs = updatedAt ? Date.parse(updatedAt) : NaN;
  const stale = Number.isFinite(updatedMs) ? nowMs - updatedMs > 15 * 60 * 1000 : false;
  return {
    available: true,
    status: 200,
    mode,
    enforcementBackend,
    monthlyCapUsd,
    weeklyQuotaCapUsd,
    velocityCapUsd,
    costBasis,
    billingTimezone,
    currentMonth,
    currentWeekKey,
    weeklyWindowStart,
    weeklyWindowResetAt,
    adminUnblockEnabled,
    updatedAt,
    stale,
  };
}

export function parseUserCapsDocuments(res, currentMonth = formatBillingMonthTz(Date.now()), activeWeekKey = '') {
  if (!res || !res.ok) return [];
  const targetMonth = String(currentMonth || '').trim() || formatBillingMonthTz(Date.now());
  const docs = Array.isArray(res.data && res.data.documents) ? res.data.documents : [];
  const rows = [];
  for (const d of docs) {
    const f = (d && d.fields) || {};
    const docId = String((d && d.name) || '').split('/').pop() || '';
    const user = String(decodeFirestoreValue(f.user) || docId.replace(/^\d{4}-\d{2}_/, '') || '(unknown)');
    const month = String(decodeFirestoreValue(f.month) || (docId.match(/^(\d{4}-\d{2})_/)?.[1] || ''));
    if (month !== targetMonth) continue;
    const usdRaw = Number(decodeFirestoreValue(f.usd) || 0);
    const usd = Number.isFinite(usdRaw) ? usdRaw : 0;
    const inQuotaUsdRaw = Number(decodeFirestoreValue(f.inQuotaUsd) || 0);
    const overageUsdRaw = Number(decodeFirestoreValue(f.overageUsd) || 0);
    const thirdPartyUsdRaw = Number(decodeFirestoreValue(f.thirdPartyUsd) || 0);
    const docWeekKey = String(decodeFirestoreValue(f.weekKey) || '');
    const wkMap = decodeFirestoreValue(f.wk);
    const targetWeek = String(activeWeekKey || docWeekKey || '');
    let weeklyInQuotaUsd = 0;
    if (wkMap && typeof wkMap === 'object' && targetWeek && Number.isFinite(Number(wkMap[targetWeek]))) {
      weeklyInQuotaUsd = Number(wkMap[targetWeek]);
    } else if (!activeWeekKey || docWeekKey === activeWeekKey) {
      const wRaw = Number(decodeFirestoreValue(f.weeklyInQuotaUsd) || 0);
      weeklyInQuotaUsd = Number.isFinite(wRaw) ? wRaw : 0;
    }

    const resetOffsetMonth = String(decodeFirestoreValue(f.resetOffsetMonth) || '');
    const resetOffsetMonthlyRaw = Number(decodeFirestoreValue(f.resetOffsetMonthlyUsd) || 0);
    const resetOffsetMonthlyUsd =
      resetOffsetMonth === month && Number.isFinite(resetOffsetMonthlyRaw) && resetOffsetMonthlyRaw > 0
        ? resetOffsetMonthlyRaw
        : 0;
    const effectiveMonthlyUsd = Math.max(0, Number((usd - resetOffsetMonthlyUsd).toFixed(4)));

    const resetOffsetWeekKey = String(decodeFirestoreValue(f.resetOffsetWeekKey) || '');
    const resetOffsetWeeklyRaw = Number(decodeFirestoreValue(f.resetOffsetWeeklyUsd) || 0);
    const resetOffsetWeeklyUsd =
      targetWeek && resetOffsetWeekKey === targetWeek && Number.isFinite(resetOffsetWeeklyRaw) && resetOffsetWeeklyRaw > 0
        ? resetOffsetWeeklyRaw
        : 0;
    const effectiveWeeklyUsd = Math.max(0, Number((weeklyInQuotaUsd - resetOffsetWeeklyUsd).toFixed(4)));

    const wtu = Number(decodeFirestoreValue(f.wtu) || 0);
    const tokens = Number(decodeFirestoreValue(f.tokens) || 0);
    const calls = Number(decodeFirestoreValue(f.calls) || 0);
    const state = String(decodeFirestoreValue(f.state) || 'ok').toLowerCase();
    const capReason = String(decodeFirestoreValue(f.capReason) || '').toLowerCase();
    const principalKind = String(decodeFirestoreValue(f.principalKind) || 'google').toLowerCase();
    const cooldownUntil = decodeFirestoreValue(f.cooldownUntil);
    const updatedAt = decodeFirestoreValue(f.updatedAt);
    rows.push({
      user,
      month,
      usd,
      effectiveMonthlyUsd,
      resetOffsetMonthlyUsd,
      inQuotaUsd: Number.isFinite(inQuotaUsdRaw) ? inQuotaUsdRaw : 0,
      overageUsd: Number.isFinite(overageUsdRaw) ? overageUsdRaw : 0,
      thirdPartyUsd: Number.isFinite(thirdPartyUsdRaw) ? thirdPartyUsdRaw : 0,
      weeklyInQuotaUsd,
      effectiveWeeklyUsd,
      resetOffsetWeeklyUsd,
      weekKey: targetWeek,
      wtu: Number.isFinite(wtu) ? wtu : 0,
      tokens: Number.isFinite(tokens) ? tokens : 0,
      calls: Number.isFinite(calls) ? calls : 0,
      state,
      capReason,
      principalKind,
      cooldownUntil: cooldownUntil ? String(cooldownUntil) : '',
      updatedAt: updatedAt ? String(updatedAt) : '',
    });
  }
  rows.sort((a, b) => {
    if (b.usd !== a.usd) return b.usd - a.usd;
    return a.user.localeCompare(b.user);
  });
  return rows;
}

export function diagnoseGcpApiError(sourceLabel, res) {
  if (!res || res.ok) return '';
  const status = Number(res.status || 0);
  const rawErr = sanitizeErrorSecretText(res.error || '');
  if (!rawErr && !status) return '';
  if (/TLS certificate|SELF_SIGNED|UNABLE_TO_VERIFY|proxy|DNS lookup|ECONNREFUSED|ETIMEDOUT/i.test(rawErr)) {
    return `${sourceLabel}: ${rawErr}`;
  }
  if (
    /serviceusage\.services\.use|USER_PROJECT_DENIED|SERVICE_USAGE_CONSUMER|quota project/i.test(rawErr)
  ) {
    return (
      `${sourceLabel} (HTTP ${status || 403}): Missing roles/serviceusage.serviceUsageConsumer on this project ` +
      `(required for x-goog-user-project REST quota billing). Grant roles/serviceusage.serviceUsageConsumer alongside roles/viewer.`
    );
  }
  if (
    status === 403 &&
    /User Licenses|License Configs/i.test(sourceLabel)
  ) {
    return (
      `${sourceLabel} (HTTP 403): ${rawErr || 'Permission denied'}. Note: roles/discoveryengine.viewer omits seat-license list permissions ` +
      `(discoveryengine.userLicenses.list / licenseConfigs.list) - grant roles/discoveryengine.admin or a custom read-only license-viewer role.`
    );
  }
  if (status === 403) {
    return `${sourceLabel} (HTTP 403): ${rawErr || 'Permission denied'} (verify roles/viewer + roles/serviceusage.serviceUsageConsumer).`;
  }
  if (status === 401) {
    return `${sourceLabel} (HTTP 401): Session token rejected or expired - run gcloud auth login or gcloud auth application-default login.`;
  }
  return `${sourceLabel}${status ? ` (HTTP ${status})` : ''}: ${rawErr || 'Request failed'}`;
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
      code: 'AUTH_REQUIRED',
      error: buildNoAuthMessage(),
      diagnostics: getLastAuthDiagnostics(),
    };
  }

  const encProj = encodeURIComponent(cleanProj);
  const preferredTraceDs = String((opts && opts.traceDataset) || '').trim();
  const allDatasets = await listProjectBqDatasets(cleanProj, auth.token);
  const [traceDiscovery, baicSource] = await Promise.all([
    discoverTraceDataset(cleanProj, auth.token, preferredTraceDs, allDatasets),
    discoverBaicInferenceSource(cleanProj, auth.token, allDatasets),
  ]);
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
  const geModelsSql =
    `SELECT ` +
    `COALESCE(NULLIF(STRING(attributes['gen_ai.request.model']), ''), name) AS model, ` +
    `COUNT(*) AS calls, ` +
    `SUM(COALESCE(SAFE_CAST(STRING(attributes['gen_ai.usage.input_tokens']) AS INT64), 0)) AS input_tokens, ` +
    `SUM(COALESCE(SAFE_CAST(STRING(attributes['gen_ai.usage.output_tokens']) AS INT64), 0)) AS output_tokens ` +
    `FROM \`${cleanProj}.${traceDataset}._AllSpans\` ` +
    `WHERE start_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @windowDays DAY) ` +
    `AND (STRING(attributes['gen_ai.request.model']) IS NOT NULL OR STARTS_WITH(name, 'generate_content')) ` +
    `GROUP BY model ORDER BY calls DESC LIMIT 15`;

  const [
    dsGlobalRes, dsUsRes,
    engGlobalRes, engUsRes,
    ulGlobalRes, ulUsRes,
    lcGlobalRes, lcUsRes,
    billRes, projRes, runRes, iamRes,
    bqSumRes, bqTopRes, bqGeModelsRes, baicTokenomics,
    userCapsRes, userCapsStatusRes, pooledQuota,
  ] = await Promise.all([
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/collections/default_collection/dataStores?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://us-discoveryengine.googleapis.com/v1/projects/${encProj}/locations/us/collections/default_collection/dataStores?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/collections/default_collection/engines?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://us-discoveryengine.googleapis.com/v1/projects/${encProj}/locations/us/collections/default_collection/engines?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/userStores/default_user_store/userLicenses?pageSize=200`, auth.token, cleanProj),
    gcpGetJson(`https://us-discoveryengine.googleapis.com/v1/projects/${encProj}/locations/us/userStores/default_user_store/userLicenses?pageSize=200`, auth.token, cleanProj),
    gcpGetJson(`https://discoveryengine.googleapis.com/v1/projects/${encProj}/locations/global/licenseConfigs?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://us-discoveryengine.googleapis.com/v1/projects/${encProj}/locations/us/licenseConfigs?pageSize=100`, auth.token, cleanProj),
    gcpGetJson(`https://cloudbilling.googleapis.com/v1/projects/${encProj}/billingInfo`, auth.token, cleanProj),
    gcpGetJson(`https://cloudresourcemanager.googleapis.com/v3/projects/${encProj}`, auth.token, cleanProj),
    gcpGetJson(`https://run.googleapis.com/v2/projects/${encProj}/locations/-/services?pageSize=100`, auth.token, cleanProj),
    gcpPostJson(`https://cloudresourcemanager.googleapis.com/v1/projects/${encProj}:getIamPolicy`, auth.token, cleanProj, { options: { requestedPolicyVersion: 3 } }),
    traceDiscovery.found ? runProjectReadOnlyBq(cleanProj, auth.token, summarySql, days) : Promise.resolve({ ok: false, error: `No linked Log Analytics _AllSpans dataset found on ${cleanProj}. Link _Trace to BigQuery to enable OTel span telemetry.`, rows: [] }),
    traceDiscovery.found ? runProjectReadOnlyBq(cleanProj, auth.token, topOpsSql, days) : Promise.resolve({ ok: false, error: '', rows: [] }),
    traceDiscovery.found ? runProjectReadOnlyBq(cleanProj, auth.token, geModelsSql, days) : Promise.resolve({ ok: false, error: '', rows: [] }),
    fetchBaicTokenomics(cleanProj, auth.token, days, baicSource),
    gcpGetJson(`https://firestore.googleapis.com/v1/projects/${encProj}/databases/agy-spend-caps/documents/usage?pageSize=300`, auth.token, cleanProj),
    gcpGetJson(`https://firestore.googleapis.com/v1/projects/${encProj}/databases/agy-spend-caps/documents/status/service`, auth.token, cleanProj),
    fetchPooledWtuQuota(cleanProj, auth.token, Date.now()),
  ]);

  const dsRes = { ok: dsGlobalRes.ok || dsUsRes.ok, status: dsGlobalRes.ok ? 200 : (dsGlobalRes.status || dsUsRes.status || 0), error: dsGlobalRes.error || dsUsRes.error || '' };
  const engRes = { ok: engGlobalRes.ok || engUsRes.ok, status: engGlobalRes.ok ? 200 : (engGlobalRes.status || engUsRes.status || 0), error: engGlobalRes.error || engUsRes.error || '' };
  const ulRes = { ok: ulGlobalRes.ok || ulUsRes.ok, status: ulGlobalRes.ok ? 200 : (ulGlobalRes.status || ulUsRes.status || 0), error: ulGlobalRes.error || ulUsRes.error || '' };
  const lcRes = { ok: lcGlobalRes.ok || lcUsRes.ok, status: lcGlobalRes.ok ? 200 : (lcGlobalRes.status || lcUsRes.status || 0), error: lcGlobalRes.error || lcUsRes.error || '' };

  const activeDeLocations = [];
  const hasGlobal =
    (dsGlobalRes.ok && Array.isArray(dsGlobalRes.data.dataStores) && dsGlobalRes.data.dataStores.length > 0) ||
    (engGlobalRes.ok && Array.isArray(engGlobalRes.data.engines) && engGlobalRes.data.engines.length > 0) ||
    (lcGlobalRes.ok && Array.isArray(lcGlobalRes.data.licenseConfigs) && lcGlobalRes.data.licenseConfigs.length > 0);
  const hasUs =
    (dsUsRes.ok && Array.isArray(dsUsRes.data.dataStores) && dsUsRes.data.dataStores.length > 0) ||
    (engUsRes.ok && Array.isArray(engUsRes.data.engines) && engUsRes.data.engines.length > 0) ||
    (lcUsRes.ok && Array.isArray(lcUsRes.data.licenseConfigs) && lcUsRes.data.licenseConfigs.length > 0);
  if (hasGlobal) activeDeLocations.push('global');
  if (hasUs) activeDeLocations.push('us');
  if (activeDeLocations.length === 0 && (dsRes.ok || engRes.ok || lcRes.ok)) activeDeLocations.push('global');

  const nowMs = Date.now();
  const dayMs = 86400 * 1000;

  // 1. License configs (deduplicated by config ID across global + us so seats are NEVER double-counted)
  const lcById = new Map();
  for (const [loc, res] of [['global', lcGlobalRes], ['us', lcUsRes]]) {
    const list = res.ok && Array.isArray(res.data.licenseConfigs) ? res.data.licenseConfigs : [];
    for (const c of list) {
      const id = String(c.name || '').split('/').pop() || 'config';
      const entry = {
        id,
        licenseCount: Number(c.licenseCount) || 0,
        tier: String(c.subscriptionTier || 'UNSPECIFIED').replace(/^SUBSCRIPTION_TIER_/, ''),
        state: String(c.state || 'UNKNOWN'),
        term: String(c.subscriptionTerm || '').replace(/^SUBSCRIPTION_TERM_/, ''),
        freeTrial: Boolean(c.freeTrial),
        geminiBundle: Boolean(c.geminiBundle),
        locations: [loc],
      };
      const prev = lcById.get(id);
      if (!prev) {
        lcById.set(id, entry);
      } else {
        const mergedLocs = Array.from(new Set([...prev.locations, loc]));
        const pickNew = (entry.state === 'ACTIVE' && prev.state !== 'ACTIVE') ||
          (entry.state === prev.state && entry.licenseCount > prev.licenseCount);
        lcById.set(id, { ...(pickNew ? entry : prev), locations: mergedLocs });
      }
    }
  }
  const licenseConfigs = Array.from(lcById.values());
  const activeConfigs = licenseConfigs.filter((c) => c.state === 'ACTIVE');
  const provisionedSeats = activeConfigs.reduce((acc, c) => acc + c.licenseCount, 0);
  const trialSeats = activeConfigs.filter((c) => c.freeTrial).reduce((acc, c) => acc + c.licenseCount, 0);
  const paidSeats = activeConfigs.filter((c) => !c.freeTrial).reduce((acc, c) => acc + c.licenseCount, 0);

  // Managed Users (deduplicated by lowercase userPrincipal across global + us; keep ASSIGNED & newest login)
  const usersByKey = new Map();
  for (const [loc, res] of [['global', ulGlobalRes], ['us', ulUsRes]]) {
    const list = res.ok && Array.isArray(res.data.userLicenses) ? res.data.userLicenses : [];
    for (const u of list) {
      const principal = String(u.userPrincipal || '(unknown)').trim();
      const key = principal.toLowerCase();
      const stateStr = String(u.licenseAssignmentState || 'UNKNOWN');
      const loginMs = u.lastLoginTime ? Date.parse(u.lastLoginTime) : NaN;
      const daysSinceLogin = Number.isFinite(loginMs) ? Math.floor((nowMs - loginMs) / dayMs) : null;
      const candidate = {
        principal,
        state: stateStr,
        licenseConfig: String(u.licenseConfig || '').split('/').pop() || '',
        createdAt: String(u.createTime || '').slice(0, 10),
        lastLoginAt: u.lastLoginTime ? String(u.lastLoginTime).slice(0, 10) : 'Never',
        daysSinceLogin,
        _loginMs: Number.isFinite(loginMs) ? loginMs : -1,
        locations: [loc],
      };
      const prev = usersByKey.get(key);
      if (!prev) {
        usersByKey.set(key, candidate);
      } else {
        const mergedLocs = Array.from(new Set([...prev.locations, loc]));
        const bestState = prev.state === 'ASSIGNED' || candidate.state === 'ASSIGNED' ? 'ASSIGNED' : prev.state;
        const newer = candidate._loginMs > prev._loginMs ? candidate : prev;
        usersByKey.set(key, {
          ...newer,
          state: bestState,
          locations: mergedLocs,
        });
      }
    }
  }
  let assignedSeats = 0;
  let active30dUsers = 0;
  let active90dUsers = 0;
  const users = Array.from(usersByKey.values()).map((u) => {
    if (u.state === 'ASSIGNED') assignedSeats++;
    if (u.daysSinceLogin !== null && u.daysSinceLogin <= 30) active30dUsers++;
    if (u.daysSinceLogin !== null && u.daysSinceLogin <= 90) active90dUsers++;
    return {
      principal: u.principal,
      state: u.state,
      licenseConfig: u.licenseConfig,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
      daysSinceLogin: u.daysSinceLogin,
      locations: u.locations,
    };
  });

  // 2. Engines & Data Stores (union across global + us, keyed by "<location>:<id>")
  const dsToEngines = new Map();
  const enginesByKey = new Map();
  for (const [loc, res] of [['global', engGlobalRes], ['us', engUsRes]]) {
    const list = res.ok && Array.isArray(res.data.engines) ? res.data.engines : [];
    for (const e of list) {
      const id = String(e.name || '').split('/').pop() || 'engine';
      const key = `${loc}:${id}`;
      if (enginesByKey.has(key)) continue;
      const displayName = String(e.displayName || id);
      const dsIds = Array.isArray(e.dataStoreIds) ? e.dataStoreIds : [];
      for (const dsId of dsIds) {
        const dsKey = `${loc}:${dsId}`;
        if (!dsToEngines.has(dsKey)) dsToEngines.set(dsKey, []);
        dsToEngines.get(dsKey).push(displayName);
      }
      enginesByKey.set(key, {
        id,
        location: loc,
        displayName,
        solutionType: String(e.solutionType || '').replace(/^SOLUTION_TYPE_/, ''),
        dataStoreCount: dsIds.length,
        createdAt: String(e.createTime || '').slice(0, 10),
      });
    }
  }
  const engines = Array.from(enginesByKey.values());

  const storesByKey = new Map();
  let sdpProtectedCount = 0;
  for (const [loc, res] of [['global', dsGlobalRes], ['us', dsUsRes]]) {
    const list = res.ok && Array.isArray(res.data.dataStores) ? res.data.dataStores : [];
    for (const d of list) {
      const id = String(d.name || '').split('/').pop() || 'datastore';
      const key = `${loc}:${id}`;
      if (storesByKey.has(key)) continue;
      const hasSdp = Boolean(d.dataProtectionPolicy && Object.keys(d.dataProtectionPolicy).length > 0);
      if (hasSdp) sdpProtectedCount++;
      storesByKey.set(key, {
        id,
        location: loc,
        displayName: String(d.displayName || id),
        vertical: String(d.industryVertical || 'GENERIC'),
        solutions: Array.isArray(d.solutionTypes)
          ? d.solutionTypes.map((s) => String(s).replace(/^SOLUTION_TYPE_/, '')).join(', ')
          : '',
        engines: (dsToEngines.get(key) || []).join(', ') || 'Unattached',
        sdpProtected: hasSdp,
        createdAt: String(d.createTime || '').slice(0, 10),
      });
    }
  }
  const dataStores = Array.from(storesByKey.values());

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
  const geModels = bqGeModelsRes.ok
    ? bqGeModelsRes.rows.map((r) => {
        const inputTokens = Number(r.f?.[2]?.v || 0);
        const outputTokens = Number(r.f?.[3]?.v || 0);
        return {
          model: String(r.f?.[0]?.v || 'unknown'),
          provider: 'Google (GE)',
          isThirdParty: false,
          source: `${traceDataset}._AllSpans`,
          calls: Number(r.f?.[1]?.v || 0),
          inputTokens,
          cachedTokens: 0,
          cacheHitPct: 0,
          outputTokens,
          thoughtsTokens: 0,
          totalTokens: inputTokens + outputTokens,
          wtu: 0,
          estPaygUsd: 0,
        };
      })
    : [];

  // 5. Billing, Spend Caps & IAM Policy Hygiene
  const billingEnabled = Boolean(billRes.ok && billRes.data.billingEnabled);
  const billingAccount = billRes.ok ? String(billRes.data.billingAccountName || '').replace(/^billingAccounts\//, '') : '';
  const projectNumber = projRes.ok ? String(projRes.data.name || '').replace(/^projects\//, '') : '';
  const spendCaps = await fetchProjectSpendCaps(cleanProj, auth.token, billingAccount, projectNumber);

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
  const geTotalInputTokens = geModels.reduce((acc, m) => acc + m.inputTokens, 0);
  const geTotalOutputTokens = geModels.reduce((acc, m) => acc + m.outputTokens, 0);
  const geTotalCalls = geModels.reduce((acc, m) => acc + m.calls, 0);
  const unifiedModels = [...baicTokenomics.baicModels, ...geModels].sort((a, b) => (b.totalTokens - a.totalTokens) || (b.calls - a.calls));

  const checkedAt = new Date(nowMs).toISOString();
  const userCapsService = parseUserCapsStatusDoc(userCapsStatusRes, nowMs);
  const billingTimezone = userCapsService.billingTimezone || 'America/Los_Angeles';
  const currentMonthBilling = userCapsService.currentMonth || formatBillingMonthTz(nowMs, billingTimezone);
  const userCapsRows = parseUserCapsDocuments(userCapsRes, currentMonthBilling, userCapsService.currentWeekKey);
  const userCapsOk = Boolean(userCapsRes && userCapsRes.ok);
  const userCapsCapped = userCapsRows.filter((r) => r.state === 'capped').length;
  const userCapsCooldown = userCapsRows.filter((r) => r.state === 'cooldown').length;
  const userCapsTotalUsd = Number(userCapsRows.reduce((acc, r) => acc + r.usd, 0).toFixed(4));
  const userCapsTotalEffectiveUsd = Number(userCapsRows.reduce((acc, r) => acc + r.effectiveMonthlyUsd, 0).toFixed(4));
  const userCaps = {
    available: userCapsOk,
    status: userCapsOk ? 'configured' : 'not-set-up',
    database: 'agy-spend-caps',
    collection: 'usage',
    currentMonth: currentMonthBilling,
    billingTimezone,
    currentWeekKey: userCapsService.currentWeekKey,
    weeklyWindowStart: userCapsService.weeklyWindowStart,
    weeklyWindowResetAt: userCapsService.weeklyWindowResetAt,
    mode: userCapsService.mode,
    enforcementBackend: userCapsService.enforcementBackend,
    monthlyCapUsd: userCapsService.monthlyCapUsd,
    weeklyQuotaCapUsd: userCapsService.weeklyQuotaCapUsd,
    velocityCapUsd: userCapsService.velocityCapUsd,
    costBasis: userCapsService.costBasis,
    adminUnblockEnabled: userCapsService.adminUnblockEnabled,
    updatedAt: userCapsService.updatedAt,
    stale: userCapsService.stale,
    serviceStatusAvailable: userCapsService.available,
    rows: userCapsRows,
    summary: {
      month: currentMonthBilling,
      totalUsers: userCapsRows.length,
      totalUsd: userCapsTotalUsd,
      totalEffectiveUsd: userCapsTotalEffectiveUsd,
      cappedCount: userCapsCapped,
      cooldownCount: userCapsCooldown,
    },
  };

  const diagnostics = [
    diagnoseGcpApiError('Discovery Engine User Licenses', ulRes),
    diagnoseGcpApiError('Discovery Engine License Configs', lcRes),
    diagnoseGcpApiError('Discovery Engine Data Stores', dsRes),
    diagnoseGcpApiError('Cloud Run Services', runRes),
    diagnoseGcpApiError('IAM Policy', iamRes),
    diagnoseGcpApiError('Cloud Billing', billRes),
    pooledQuota && !pooledQuota.available && pooledQuota.error ? `Cloud Monitoring Pooled WTU (ratev2): ${pooledQuota.error}` : '',
  ].filter(Boolean);

  return {
    ok: true,
    projectId: cleanProj,
    windowDays: days,
    checkedAt,
    authSource: auth.source || '',
    diagnostics,
    sources: {
      discoveryEngine: dsRes.ok || engRes.ok || ulRes.ok || lcRes.ok,
      discoveryEngineLocations: activeDeLocations,
      cloudRun: runRes.ok,
      iamPolicy: Boolean(iamRes && iamRes.ok),
      billing: billRes.ok,
      traceBigQuery: devtoolsAvailable,
      traceDataset,
      perUserTokenLogs: baicTokenomics.available,
      perUserTokenMode: baicTokenomics.mode,
      spendCaps: spendCaps.available,
      pooledQuota: Boolean(pooledQuota && pooledQuota.available),
      userCaps: userCapsOk,
      userCapsMode: userCapsOk ? userCapsService.mode : 'not-set-up',
      userCapsStale: userCapsOk ? userCapsService.stale : false,
    },
    sections: {
      adoption: {
        available: lcRes.ok || ulRes.ok || engRes.ok || runRes.ok,
        error: !lcRes.ok && !ulRes.ok ? lcRes.error || ulRes.error || '' : '',
        provisionedSeats,
        paidSeats,
        trialSeats,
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
        geModels,
      },
      spend: {
        available: billRes.ok || lcRes.ok,
        error: billRes.ok ? '' : billRes.error || '',
        billingEnabled,
        billingAccount,
        activeSeats: provisionedSeats,
        paidSeats,
        trialSeats,
        activeLicenseConfigs: activeConfigs.length,
        maximumBytesBilled: 1073741824,
        cloudRunServiceCount: services.length,
        iapEnabledCount,
        defaultComputeSaCount,
        licenseConfigs,
        spendCaps,
        pooledQuota,
        userCaps,
      },
      tokenomics: {
        windowDays: days,
        billingEnabled,
        billingAccount,
        seats: {
          provisioned: provisionedSeats,
          paid: paidSeats,
          trial: trialSeats,
          allTrial: provisionedSeats > 0 && paidSeats === 0,
          activeConfigs: activeConfigs.length,
        },
        baic: baicTokenomics,
        ge: {
          available: geModels.length > 0,
          dataset: traceDataset,
          totalCalls: geTotalCalls,
          totalInputTokens: geTotalInputTokens,
          totalOutputTokens: geTotalOutputTokens,
          totalTokens: geTotalInputTokens + geTotalOutputTokens,
          models: geModels,
        },
        unifiedModels,
        combinedTotalTokens: baicTokenomics.summary.totalTokens + geTotalInputTokens + geTotalOutputTokens,
        spendCaps,
        pooledQuota,
        userCaps,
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
        locations: activeDeLocations,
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

export function buildSandboxLogQueries(cleanProj, sinceIso) {
  return {
    iapQuery: {
      resourceNames: [`projects/${cleanProj}`],
      filter: `(protoPayload.serviceName="iap.googleapis.com" OR (protoPayload.serviceName="oslogin.googleapis.com" AND NOT protoPayload.methodName:"ListLoginProfiles") OR (logName:"orbit_auth" AND jsonPayload.message:"Accepted publickey")) AND timestamp>="${sinceIso}"`,
      orderBy: 'timestamp desc',
      pageSize: 30,
    },
    hostQuery: {
      resourceNames: [`projects/${cleanProj}`],
      filter: `(logName:"orbit_auditd" OR logName:"orbit_auth" OR logName:"orbit_lifecycle") AND timestamp>="${sinceIso}"`,
      orderBy: 'timestamp desc',
      pageSize: 50,
    },
    integrityQuery: {
      resourceNames: [`projects/${cleanProj}`],
      filter: `logName:"shielded_vm_integrity" AND timestamp>="${sinceIso}"`,
      orderBy: 'timestamp desc',
      pageSize: 10,
    },
    natQuery: {
      resourceNames: [`projects/${cleanProj}`],
      filter: `logName:"compute.googleapis.com%2Fnat_flows" AND timestamp>="${sinceIso}"`,
      orderBy: 'timestamp desc',
      pageSize: 100,
    },
  };
}

export function parseSandboxHostAndIntegrityLogs(hostLogRes, integrityLogRes) {
  const hostEntries = hostLogRes && hostLogRes.ok && Array.isArray(hostLogRes.data && hostLogRes.data.entries)
    ? hostLogRes.data.entries
    : [];
  const integrityEntries = integrityLogRes && integrityLogRes.ok && Array.isArray(integrityLogRes.data && integrityLogRes.data.entries)
    ? integrityLogRes.data.entries
    : [];

  const merged = [];
  const seenKeys = new Set();
  for (const e of [...hostEntries, ...integrityEntries]) {
    if (!e || typeof e !== 'object') continue;
    const dedupKey = e.insertId
      ? `${String(e.logName || '')}|${String(e.insertId)}`
      : `${String(e.logName || '')}|${String(e.timestamp || '')}|${String(e.textPayload || '')}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    merged.push(e);
  }
  merged.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));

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

  const auditEvents = [];
  for (const e of merged) {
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
      const hasEarly = Boolean(jp.earlyBootReportEvent && typeof jp.earlyBootReportEvent === 'object');
      const hasLate = Boolean(jp.lateBootReportEvent && typeof jp.lateBootReportEvent === 'object');
      if (!hasEarly && !hasLate) {
        // Skip blank/informational shielded_vm_integrity entries without boot attestation reports.
        continue;
      }
      const earlyOk = hasEarly ? jp.earlyBootReportEvent.policyEvaluationPassed !== false : true;
      const lateOk = hasLate ? jp.lateBootReportEvent.policyEvaluationPassed !== false : true;
      const passed = earlyOk && lateOk;
      if (passed) integrityPassCount++;
      else integrityFailCount++;
      const parts = [];
      if (hasEarly) parts.push(`early=${earlyOk ? 'PASS' : 'FAIL'}`);
      if (hasLate) parts.push(`late=${lateOk ? 'PASS' : 'FAIL'}`);
      msg = `Shielded VM boot attestation: ${parts.join(', ')}`;
    } else if (stream === 'auditd') {
      msg = decodeAuditHex(msg);
    }
    if (msg.includes('orbit_identity_config')) tamperAlertCount++;
    auditEvents.push({
      timestamp: String(e.timestamp || '').slice(0, 19).replace('T', ' '),
      stream,
      instanceId: String((e.resource && e.resource.labels && e.resource.labels.instance_id) || '--'),
      severity: String(e.severity || 'DEFAULT'),
      message: msg.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220) || '(structured event)',
    });
  }

  return { auditEvents, integrityPassCount, integrityFailCount, tamperAlertCount };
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
      code: 'AUTH_REQUIRED',
      error: buildNoAuthMessage(),
      diagnostics: getLastAuthDiagnostics(),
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
  const { iapQuery, hostQuery, integrityQuery, natQuery } = buildSandboxLogQueries(cleanProj, sinceIso);
  const [instRes, polRes, cpuRes, memRes, diskRes, iapLogRes, hostLogRes, integrityLogRes, natLogRes] = await Promise.all([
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
    gcpPostJson(logEndpoint, auth.token, cleanProj, iapQuery),
    gcpPostJson(logEndpoint, auth.token, cleanProj, hostQuery),
    gcpPostJson(logEndpoint, auth.token, cleanProj, integrityQuery),
    gcpPostJson(logEndpoint, auth.token, cleanProj, natQuery),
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

  // 5. Parse Host Audit, Auth, Lifecycle, and dedicated Shielded Integrity Events
  const { auditEvents, integrityPassCount, integrityFailCount, tamperAlertCount } =
    parseSandboxHostAndIntegrityLogs(hostLogRes, integrityLogRes);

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
    !integrityLogRes.ok ? `Shielded Integrity Logs: ${integrityLogRes.error}` : '',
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
      code: 'AUTH_REQUIRED',
      error: buildNoAuthMessage(),
      diagnostics: getLastAuthDiagnostics(),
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

