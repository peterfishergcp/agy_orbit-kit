/**
 * Zero-gcloud OAuth 2.0 PKCE Loopback Browser Sign-In (`oauth_loopback.mjs`)
 *
 * Pure Node.js (`node:http`, `node:crypto`, `node:fs`, `node:os`, `node:path`) with:
 *   - ZERO `child_process` calls (browser opened by sidecar UI via openExternal).
 *   - ZERO hardcoded OAuth client IDs or client secrets anywhere in source.
 *   - Ephemeral `127.0.0.1:0` loopback listener with PKCE S256 + 192-bit `state` CSRF
 *     check (`timingSafeEqual`) + automatic timeout cleanup.
 *   - Access & refresh tokens kept STRICTLY in Node process memory (NEVER written to
 *     disk, NEVER stored in localStorage/sessionStorage, NEVER returned to the DOM).
 *   - Optional user-local client secret read ONLY from env `ORBIT_ADMIN_OAUTH_CLIENT_SECRET`
 *     or a non-symlink `0600` file (`~/.gemini/config/.orbit-admin-oauth-secret`).
 *   - Optional WIF OIDC -> Google STS token exchange (`sts.googleapis.com/v1/token`).
 *   - Enforces corporate CA bundle (`tls_ca.mjs`) with TLS 1.2+ and `rejectUnauthorized: true`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { OAUTH_CLIENT_ID_RE, WIF_PROVIDER_RE } from './agency_config_loader.mjs';
import {
  formatSafeNetworkError,
  httpsJsonRequestWithCorporateTls,
  sanitizeErrorSecretText,
} from './tls_ca.mjs';

export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo';
export const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
export const GOOGLE_STS_ENDPOINT = 'https://sts.googleapis.com/v1/token';
export const DEFAULT_OAUTH_SCOPES = 'openid email https://www.googleapis.com/auth/cloud-platform';

const CALLBACK_PATH = '/oauth/callback';
const DEFAULT_TIMEOUT_MS = 180_000;
const REFRESH_BUFFER_MS = 120_000;
const MAX_SECRET_BYTES = 4096;
const MAX_AUTH_RESPONSE_BYTES = 256 * 1024;

// Strictly in-memory session & active loopback flow state (NEVER written to disk or DOM).
let inMemorySession = null; // { accessToken, refreshToken, expiresAt, email, clientId, wifProvider, source, signedInAt }
let pendingFlow = null; // { server, timer, port, redirectUri, state, codeVerifier, clientId, wifProvider, startedAt, expiresAt, configDir, env, requestImpl }
let lastAuthError = '';

const CALLBACK_OK_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Orbit Admin Sign-In Complete</title>' +
  '<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f4f6f8;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}' +
  '.card{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:28px 32px;max-width:440px;box-shadow:0 4px 16px rgba(15,23,42,.08)}' +
  'h1{margin:0 0 8px;font-size:19px;color:#053254}p{margin:0;font-size:14px;line-height:1.5;color:#334155}</style></head>' +
  '<body><div class="card"><h1>Sign-in complete</h1><p>Your Orbit Admin session is active in local process memory. You can close this browser tab and return to Antigravity.</p></div></body></html>';

const CALLBACK_ERR_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Orbit Admin Sign-In Failed</title>' +
  '<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f4f6f8;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}' +
  '.card{background:#fff;border:1px solid #fecaca;border-radius:12px;padding:28px 32px;max-width:440px;box-shadow:0 4px 16px rgba(15,23,42,.08)}' +
  'h1{margin:0 0 8px;font-size:19px;color:#991b1b}p{margin:0;font-size:14px;line-height:1.5;color:#334155}</style></head>' +
  '<body><div class="card"><h1>Sign-in did not complete</h1><p>Return to Orbit Admin inside Antigravity to view the sanitized diagnostic message and retry.</p></div></body></html>';

export function generatePkcePair() {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  const state = crypto.randomBytes(24).toString('base64url');
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: 'S256',
    state,
  };
}

function timingSafeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function resolveOAuthClientId({ explicitClientId = '', agencyConfig = null, env = process.env } = {}) {
  const candidates = [
    explicitClientId,
    agencyConfig && agencyConfig.gcp && agencyConfig.gcp.oauthClientId,
    env && env.ORBIT_ADMIN_OAUTH_CLIENT_ID,
  ];
  for (const raw of candidates) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (clean && OAUTH_CLIENT_ID_RE.test(clean)) return clean;
  }
  return '';
}

export function resolveWifProvider({ explicitWifProvider = '', agencyConfig = null, env = process.env } = {}) {
  const candidates = [
    explicitWifProvider,
    agencyConfig && agencyConfig.gcp && agencyConfig.gcp.wifProvider,
    env && env.ORBIT_ADMIN_WIF_PROVIDER,
  ];
  for (const raw of candidates) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (clean && WIF_PROVIDER_RE.test(clean)) return clean;
  }
  return '';
}

export function readOptionalLocalClientSecret({
  configDir = path.join(os.homedir(), '.gemini', 'config'),
  env = process.env,
  platform = process.platform,
} = {}) {
  if (env && typeof env.ORBIT_ADMIN_OAUTH_CLIENT_SECRET === 'string' && env.ORBIT_ADMIN_OAUTH_CLIENT_SECRET.trim()) {
    return { secret: env.ORBIT_ADMIN_OAUTH_CLIENT_SECRET.trim(), source: 'env', warning: '' };
  }
  const explicitPath =
    env && typeof env.ORBIT_ADMIN_OAUTH_CLIENT_SECRET_FILE === 'string' && env.ORBIT_ADMIN_OAUTH_CLIENT_SECRET_FILE.trim()
      ? path.resolve(env.ORBIT_ADMIN_OAUTH_CLIENT_SECRET_FILE.trim())
      : '';
  const defaultPath = configDir ? path.join(path.resolve(configDir), '.orbit-admin-oauth-secret') : '';
  const target = explicitPath || defaultPath;
  if (!target || !fs.existsSync(target)) {
    return { secret: '', source: 'none', warning: '' };
  }
  let st;
  try {
    st = fs.lstatSync(target);
  } catch {
    return { secret: '', source: 'none', warning: 'Unable to stat local OAuth client secret file.' };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { secret: '', source: 'rejected', warning: 'Refused symlink or non-regular local OAuth client secret file.' };
  }
  if (st.size === 0 || st.size > MAX_SECRET_BYTES) {
    return { secret: '', source: 'rejected', warning: 'Local OAuth client secret file is empty or exceeds 4 KB.' };
  }
  if (platform !== 'win32' && (st.mode & 0o077) !== 0) {
    return {
      secret: '',
      source: 'rejected',
      warning: 'Refused local OAuth client secret file with group/world permissions; run chmod 600 on the file.',
    };
  }
  try {
    const val = fs.readFileSync(target, 'utf-8').replace(/^\uFEFF/, '').trim();
    if (!val || /[\r\n]/.test(val)) {
      return { secret: '', source: 'rejected', warning: 'Local OAuth client secret file must contain a single line.' };
    }
    return { secret: val, source: 'file', warning: '' };
  } catch {
    return { secret: '', source: 'none', warning: 'Unable to read local OAuth client secret file.' };
  }
}

function extractEmailFromIdToken(idToken) {
  if (typeof idToken !== 'string') return '';
  const parts = idToken.split('.');
  if (parts.length !== 3) return '';
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    return email && email.includes('@') && !/\s/.test(email) ? email : '';
  } catch {
    return '';
  }
}

async function fetchUserEmail(accessToken, { requestImpl, configDir, env }) {
  try {
    const res = await requestImpl(GOOGLE_USERINFO_ENDPOINT, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      timeoutMs: 8000,
      maxBytes: MAX_AUTH_RESPONSE_BYTES,
      configDir,
      env,
    });
    if (res && res.status >= 200 && res.status < 300 && res.json && typeof res.json.email === 'string') {
      const email = res.json.email.trim().toLowerCase();
      if (email.includes('@') && !/\s/.test(email)) return email;
    }
  } catch {
    // Email lookup is informational only; access token remains usable.
  }
  return '';
}

export async function exchangeWifStsToken({
  idToken,
  wifProvider,
  scope = 'https://www.googleapis.com/auth/cloud-platform',
  timeoutMs = 10000,
  requestImpl = httpsJsonRequestWithCorporateTls,
  configDir = undefined,
  env = process.env,
} = {}) {
  const cleanProvider = String(wifProvider || '').trim();
  if (!WIF_PROVIDER_RE.test(cleanProvider)) {
    throw new Error('Invalid Workforce Identity Federation provider resource name.');
  }
  if (typeof idToken !== 'string' || !idToken.trim()) {
    throw new Error('OIDC ID token is required for WIF STS exchange.');
  }
  const audience = cleanProvider.startsWith('//iam.googleapis.com/')
    ? cleanProvider
    : `//iam.googleapis.com/${cleanProvider}`;
  const bodyStr = JSON.stringify({
    audience,
    grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
    requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
    scope,
    subjectTokenType: 'urn:ietf:params:oauth:token-type:id_token',
    subjectToken: idToken.trim(),
  });
  const res = await requestImpl(GOOGLE_STS_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    bodyStr,
    timeoutMs,
    maxBytes: MAX_AUTH_RESPONSE_BYTES,
    configDir,
    env,
  });
  if (!res || res.status < 200 || res.status >= 300 || !res.json || typeof res.json.access_token !== 'string') {
    const apiErr =
      (res && res.json && (res.json.error_description || res.json.error || (res.json.error && res.json.error.message))) ||
      `HTTP ${res ? res.status : 0}`;
    throw new Error(`WIF STS exchange failed: ${sanitizeErrorSecretText(apiErr).slice(0, 160)}`);
  }
  const expiresInSec = Math.max(60, Number(res.json.expires_in) || 3500);
  return {
    accessToken: res.json.access_token,
    expiresAt: Date.now() + expiresInSec * 1000,
    source: 'browser-wif-sts',
  };
}

function closePendingFlow() {
  if (!pendingFlow) return;
  const flow = pendingFlow;
  pendingFlow = null;
  if (flow.timer) clearTimeout(flow.timer);
  try {
    flow.server.close();
  } catch {}
}

export function cancelPendingSignIn() {
  const hadPending = Boolean(pendingFlow);
  closePendingFlow();
  return { ok: true, cancelled: hadPending };
}

function sendCallbackHtml(res, statusCode, html) {
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  });
  res.end(html);
}

export async function startBrowserSignIn({
  clientId = '',
  wifProvider = '',
  agencyConfig = null,
  configDir = path.join(os.homedir(), '.gemini', 'config'),
  env = process.env,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  scopes = DEFAULT_OAUTH_SCOPES,
  requestImpl = httpsJsonRequestWithCorporateTls,
} = {}) {
  const resolvedClientId = resolveOAuthClientId({ explicitClientId: clientId, agencyConfig, env });
  if (!resolvedClientId) {
    const err =
      'Configure your agency OAuth 2.0 Desktop Client ID in Configurations -> Step 2 (gcp.oauthClientId) or env ORBIT_ADMIN_OAUTH_CLIENT_ID before starting browser sign-in. Orbit Kit never ships hardcoded OAuth credentials.';
    lastAuthError = err;
    return { ok: false, status: 400, code: 'OAUTH_CLIENT_ID_UNSET', error: err };
  }
  const resolvedWif = resolveWifProvider({ explicitWifProvider: wifProvider, agencyConfig, env });
  const secretInfo = readOptionalLocalClientSecret({ configDir, env });
  if (secretInfo.source === 'rejected') {
    lastAuthError = secretInfo.warning;
    return { ok: false, status: 400, code: 'OAUTH_SECRET_FILE_UNSAFE', error: secretInfo.warning };
  }

  closePendingFlow();
  lastAuthError = '';

  const pkce = generatePkcePair();
  const safeTimeoutMs = Math.max(200, Math.min(300_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET' });
        res.end('Method Not Allowed');
        return;
      }
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname !== CALLBACK_PATH) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const active = pendingFlow;
      if (!active) {
        sendCallbackHtml(res, 410, CALLBACK_ERR_HTML);
        return;
      }

      const returnedState = reqUrl.searchParams.get('state') || '';
      if (!timingSafeStringEqual(returnedState, active.state)) {
        lastAuthError = 'OAuth callback rejected: state mismatch (CSRF protection). Retry sign-in from Orbit Admin.';
        sendCallbackHtml(res, 400, CALLBACK_ERR_HTML);
        return;
      }

      const oauthErr = reqUrl.searchParams.get('error');
      if (oauthErr) {
        const desc = reqUrl.searchParams.get('error_description') || oauthErr;
        lastAuthError = `Google sign-in declined: ${sanitizeErrorSecretText(desc).slice(0, 140)}`;
        closePendingFlow();
        sendCallbackHtml(res, 400, CALLBACK_ERR_HTML);
        return;
      }

      const code = reqUrl.searchParams.get('code') || '';
      if (!code || code.length > 2048) {
        lastAuthError = 'OAuth callback missing authorization code.';
        closePendingFlow();
        sendCallbackHtml(res, 400, CALLBACK_ERR_HTML);
        return;
      }

      // Single-use callback: tear down loopback immediately before exchanging the code.
      const { redirectUri, codeVerifier, clientId: cid, wifProvider: wif } = active;
      closePendingFlow();

      const params = new URLSearchParams({
        code,
        client_id: cid,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      });
      const localSecret = readOptionalLocalClientSecret({ configDir: active.configDir, env: active.env });
      if (localSecret.secret) {
        params.set('client_secret', localSecret.secret);
      }

      const tokenRes = await active.requestImpl(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        bodyStr: params.toString(),
        timeoutMs: 12000,
        maxBytes: MAX_AUTH_RESPONSE_BYTES,
        configDir: active.configDir,
        env: active.env,
      });

      if (!tokenRes || tokenRes.status < 200 || tokenRes.status >= 300 || !tokenRes.json || typeof tokenRes.json.access_token !== 'string') {
        const apiErr =
          (tokenRes && tokenRes.json && (tokenRes.json.error_description || tokenRes.json.error)) ||
          `HTTP ${tokenRes ? tokenRes.status : 0}`;
        const secretHint =
          !localSecret.secret && /client_secret/i.test(String(apiErr))
            ? ' Set env ORBIT_ADMIN_OAUTH_CLIENT_SECRET or place it in chmod 600 ~/.gemini/config/.orbit-admin-oauth-secret.'
            : '';
        lastAuthError = `OAuth token exchange failed: ${sanitizeErrorSecretText(apiErr).slice(0, 160)}.${secretHint}`;
        sendCallbackHtml(res, 502, CALLBACK_ERR_HTML);
        return;
      }

      let accessToken = tokenRes.json.access_token;
      const refreshToken = typeof tokenRes.json.refresh_token === 'string' ? tokenRes.json.refresh_token : '';
      let expiresAt = Date.now() + Math.max(60, Number(tokenRes.json.expires_in) || 3500) * 1000;
      let source = 'browser-oauth';

      const idToken = typeof tokenRes.json.id_token === 'string' ? tokenRes.json.id_token : '';
      let email = extractEmailFromIdToken(idToken);
      if (!email) {
        email = await fetchUserEmail(accessToken, {
          requestImpl: active.requestImpl,
          configDir: active.configDir,
          env: active.env,
        });
      }

      if (wif && idToken && active.env && active.env.ORBIT_ADMIN_WIF_STS_EXCHANGE === '1') {
        const sts = await exchangeWifStsToken({
          idToken,
          wifProvider: wif,
          requestImpl: active.requestImpl,
          configDir: active.configDir,
          env: active.env,
        });
        accessToken = sts.accessToken;
        expiresAt = sts.expiresAt;
        source = sts.source;
      }

      inMemorySession = {
        accessToken,
        refreshToken,
        expiresAt,
        email: email || 'signed-in-admin',
        clientId: cid,
        wifProvider: wif,
        source,
        signedInAt: new Date().toISOString(),
      };
      lastAuthError = '';
      sendCallbackHtml(res, 200, CALLBACK_OK_HTML);
    } catch (err) {
      lastAuthError = formatSafeNetworkError(err, 'oauth2.googleapis.com');
      closePendingFlow();
      try {
        sendCallbackHtml(res, 500, CALLBACK_ERR_HTML);
      } catch {}
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  if (!port) {
    try {
      server.close();
    } catch {}
    throw new Error('Failed to bind ephemeral 127.0.0.1 loopback port for OAuth callback.');
  }
  const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
  const authUrlObj = new URL(GOOGLE_AUTH_ENDPOINT);
  authUrlObj.searchParams.set('client_id', resolvedClientId);
  authUrlObj.searchParams.set('redirect_uri', redirectUri);
  authUrlObj.searchParams.set('response_type', 'code');
  authUrlObj.searchParams.set('scope', scopes);
  authUrlObj.searchParams.set('state', pkce.state);
  authUrlObj.searchParams.set('code_challenge', pkce.codeChallenge);
  authUrlObj.searchParams.set('code_challenge_method', pkce.codeChallengeMethod);
  authUrlObj.searchParams.set('access_type', 'offline');
  authUrlObj.searchParams.set('prompt', 'select_account');

  const expiresAt = Date.now() + safeTimeoutMs;
  const timer = setTimeout(() => {
    if (pendingFlow && pendingFlow.server === server) {
      lastAuthError = 'Browser sign-in timed out before completing. Click "Sign in with Google" to try again.';
      closePendingFlow();
    }
  }, safeTimeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  pendingFlow = {
    server,
    timer,
    port,
    redirectUri,
    state: pkce.state,
    codeVerifier: pkce.codeVerifier,
    clientId: resolvedClientId,
    wifProvider: resolvedWif,
    startedAt: Date.now(),
    expiresAt,
    configDir,
    env,
    requestImpl,
  };

  return {
    ok: true,
    pending: true,
    authUrl: authUrlObj.toString(),
    redirectUri,
    expiresInSec: Math.round(safeTimeoutMs / 1000),
    codeChallengeMethod: pkce.codeChallengeMethod,
  };
}

export async function getBrowserAccessToken({
  forceRefresh = false,
  configDir = path.join(os.homedir(), '.gemini', 'config'),
  env = process.env,
  requestImpl = httpsJsonRequestWithCorporateTls,
} = {}) {
  if (!inMemorySession || !inMemorySession.accessToken) return null;
  if (!forceRefresh && inMemorySession.expiresAt > Date.now() + REFRESH_BUFFER_MS) {
    return {
      token: inMemorySession.accessToken,
      expiresAt: inMemorySession.expiresAt,
      email: inMemorySession.email,
      source: inMemorySession.source,
    };
  }
  if (!inMemorySession.refreshToken) {
    if (inMemorySession.expiresAt > Date.now() + 15_000) {
      return {
        token: inMemorySession.accessToken,
        expiresAt: inMemorySession.expiresAt,
        email: inMemorySession.email,
        source: inMemorySession.source,
      };
    }
    inMemorySession = null;
    lastAuthError = 'Browser OAuth session expired. Click "Sign in with Google" to renew.';
    return null;
  }

  try {
    const params = new URLSearchParams({
      client_id: inMemorySession.clientId,
      refresh_token: inMemorySession.refreshToken,
      grant_type: 'refresh_token',
    });
    const localSecret = readOptionalLocalClientSecret({ configDir, env });
    if (localSecret.secret) params.set('client_secret', localSecret.secret);

    const res = await requestImpl(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      bodyStr: params.toString(),
      timeoutMs: 10000,
      maxBytes: MAX_AUTH_RESPONSE_BYTES,
      configDir,
      env,
    });
    if (!res || res.status < 200 || res.status >= 300 || !res.json || typeof res.json.access_token !== 'string') {
      const apiErr = (res && res.json && (res.json.error_description || res.json.error)) || `HTTP ${res ? res.status : 0}`;
      lastAuthError = `Browser OAuth token refresh failed: ${sanitizeErrorSecretText(apiErr).slice(0, 140)}`;
      inMemorySession = null;
      return null;
    }
    const expiresInSec = Math.max(60, Number(res.json.expires_in) || 3500);
    inMemorySession = {
      ...inMemorySession,
      accessToken: res.json.access_token,
      expiresAt: Date.now() + expiresInSec * 1000,
    };
    lastAuthError = '';
    return {
      token: inMemorySession.accessToken,
      expiresAt: inMemorySession.expiresAt,
      email: inMemorySession.email,
      source: inMemorySession.source,
    };
  } catch (err) {
    lastAuthError = formatSafeNetworkError(err, 'oauth2.googleapis.com');
    return null;
  }
}

export function getBrowserAuthStatus({
  agencyConfig = null,
  configDir = path.join(os.homedir(), '.gemini', 'config'),
  env = process.env,
} = {}) {
  const oauthClientId = resolveOAuthClientId({ agencyConfig, env });
  const wifProvider = resolveWifProvider({ agencyConfig, env });
  const active = Boolean(inMemorySession && inMemorySession.accessToken && inMemorySession.expiresAt > Date.now());
  return {
    signedIn: active,
    email: active ? inMemorySession.email : '',
    source: active ? inMemorySession.source : 'none',
    expiresAt: active ? new Date(inMemorySession.expiresAt).toISOString() : '',
    signedInAt: active ? inMemorySession.signedInAt : '',
    pending: Boolean(pendingFlow),
    pendingExpiresAt: pendingFlow ? new Date(pendingFlow.expiresAt).toISOString() : '',
    oauthConfigured: Boolean(oauthClientId),
    oauthClientId,
    wifProvider,
    lastError: lastAuthError,
  };
}

export async function signOutBrowserSession({
  revoke = false,
  requestImpl = httpsJsonRequestWithCorporateTls,
  configDir = undefined,
  env = process.env,
} = {}) {
  const tokenToRevoke = inMemorySession && (inMemorySession.refreshToken || inMemorySession.accessToken);
  inMemorySession = null;
  lastAuthError = '';
  closePendingFlow();

  let revoked = false;
  if (revoke && tokenToRevoke) {
    try {
      const bodyStr = new URLSearchParams({ token: tokenToRevoke }).toString();
      const res = await requestImpl(GOOGLE_REVOKE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        bodyStr,
        timeoutMs: 5000,
        maxBytes: 16 * 1024,
        configDir,
        env,
      });
      revoked = Boolean(res && res.status >= 200 && res.status < 300);
    } catch {
      // Best-effort revoke; local in-memory tokens are already wiped.
    }
  }
  return { ok: true, signedOut: true, revoked };
}

export function __resetOAuthLoopbackForTests() {
  inMemorySession = null;
  lastAuthError = '';
  closePendingFlow();
}
