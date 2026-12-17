/**
 * Pure-Node Corporate Proxy TLS CA Bundle Loader (`tls_ca.mjs`)
 *
 * Zero `child_process` calls, enforces TLS 1.2+ with `rejectUnauthorized: true`.
 * Merges `tls.rootCertificates` + `NODE_EXTRA_CA_CERTS` + `SSL_CERT_FILE` + `~/.gemini/config/.corp-ca.pem`
 * + OS MDM-managed `corp-ca.pem` (`C:\ProgramData\Google\corp-ca.pem`, etc.) + standard system trust stores
 * (strictly rejecting symlinks). Supports optional pure-Node `HTTPS_PROXY` HTTP CONNECT tunneling and sanitized diagnostics.
 */

import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

const MAX_CA_FILE_BYTES = 2 * 1024 * 1024;
const SENSITIVE_HEADER_RE = /^(?:authorization|proxy-authorization|cookie)$/i;

function extractPemCerts(text) {
  const matches = String(text || '').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  return matches || [];
}

export function getManagedCorpCaPaths({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') {
    const programData = (env && env.ProgramData) || 'C:\\ProgramData';
    return [
      path.win32.join(programData, 'Google', 'corp-ca.pem'),
      path.win32.join(programData, 'Google', 'Antigravity', 'corp-ca.pem'),
      path.win32.join(programData, 'Antigravity', 'corp-ca.pem'),
    ];
  }
  if (platform === 'darwin') {
    return [
      '/Library/Application Support/Google/Antigravity/corp-ca.pem',
      '/Library/Application Support/Antigravity/corp-ca.pem',
      '/etc/antigravity/corp-ca.pem',
    ];
  }
  return [
    '/etc/antigravity/corp-ca.pem',
    '/Library/Application Support/Google/Antigravity/corp-ca.pem',
  ];
}

export function loadMergedCorporateCaCerts({
  configDir = path.join(os.homedir(), '.gemini', 'config'),
  platform = process.platform,
  env = process.env,
  extraPaths = [],
} = {}) {
  const certs = [...(tls.rootCertificates || [])];
  const userCorpCa = configDir ? path.join(path.resolve(configDir), '.corp-ca.pem') : '';
  const candidatePaths = [
    env && env.NODE_EXTRA_CA_CERTS,
    env && env.SSL_CERT_FILE,
    env && env.CURL_CA_BUNDLE,
    userCorpCa,
    ...getManagedCorpCaPaths({ platform, env }),
    '/etc/ssl/cert.pem',
    '/etc/ssl/certs/ca-certificates.crt',
    '/etc/pki/tls/certs/ca-bundle.crt',
    ...(Array.isArray(extraPaths) ? extraPaths : []),
  ].filter((p) => typeof p === 'string' && p.trim().length > 0);

  const seenPaths = new Set();
  const loadedPaths = [];
  const skippedSymlinks = [];

  for (const rawPath of candidatePaths) {
    const p = rawPath.trim();
    if (seenPaths.has(p)) continue;
    seenPaths.add(p);
    try {
      if (!fs.existsSync(p)) continue;
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) {
        skippedSymlinks.push(p);
        continue;
      }
      if (!st.isFile() || st.size === 0 || st.size > MAX_CA_FILE_BYTES) continue;
      const pem = fs.readFileSync(p, 'utf-8');
      const extracted = extractPemCerts(pem);
      if (extracted.length > 0) {
        certs.push(...extracted);
        loadedPaths.push(p);
      }
    } catch {
      // Ignore unreadable system candidate paths and continue with remaining trust anchors.
    }
  }

  return { certs, loadedPaths, skippedSymlinks };
}

export function buildCorporateTlsAgent(opts = {}) {
  const { certs, loadedPaths, skippedSymlinks } = loadMergedCorporateCaCerts(opts);
  const agent = new https.Agent({
    ca: certs,
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
    keepAlive: false,
  });
  agent.orbitCaInfo = { loadedPaths, skippedSymlinks, certCount: certs.length };
  return agent;
}

export function sanitizeErrorSecretText(raw) {
  return String(raw || '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(?:client_secret|refresh_token|access_token|id_token)=[^&\s]+/gi, (m) => `${m.split('=')[0]}=[REDACTED]`)
    .replace(/https?:\/\/[^/\s:@]+:[^/\s@]+@/gi, 'https://[REDACTED]@')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim();
}

export function formatSafeNetworkError(err, targetHost = '') {
  const code = String((err && err.code) || '').toUpperCase();
  const rawMsg = sanitizeErrorSecretText((err && err.message) || String(err || 'Network request failed'));
  const hostLabel = targetHost ? ` (${targetHost})` : '';

  const tlsCertCodes = new Set([
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'UNABLE_TO_GET_ISSUER_CERT',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'CERT_HAS_EXPIRED',
    'ERR_TLS_CERT_ALTNAME_INVALID',
  ]);
  if (
    tlsCertCodes.has(code) ||
    /self[- ]signed|unable to verify|certificate verify failed|issuer certificate/i.test(rawMsg)
  ) {
    return (
      `TLS certificate verification failed${hostLabel} [${code || 'TLS_CERT_ERROR'}]: ${rawMsg.slice(0, 140)}. ` +
      'A corporate TLS-inspecting proxy may be signing HTTPS traffic. Export your agency root CA PEM to ' +
      'NODE_EXTRA_CA_CERTS, ~/.gemini/config/.corp-ca.pem, or managed corp-ca.pem (never disable TLS verification).'
    );
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return (
      `DNS lookup failed${hostLabel} [${code}]: check network connectivity or set HTTPS_PROXY if behind a corporate proxy.`
    );
  }
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || /timed out|timeout/i.test(rawMsg)) {
    return (
      `HTTPS connection failed${hostLabel} [${code || 'TIMEOUT'}]: ${rawMsg.slice(0, 140)}. ` +
      'Verify corporate proxy (HTTPS_PROXY) and firewall allowlist for *.googleapis.com.'
    );
  }
  if (code === 'EPROTO' || /ssl|tls|handshake/i.test(rawMsg)) {
    return (
      `TLS handshake error${hostLabel} [${code || 'TLS_HANDSHAKE'}]: ${rawMsg.slice(0, 140)}. ` +
      'Check corporate proxy TLS 1.2+ inspection and agency CA bundle (NODE_EXTRA_CA_CERTS or ~/.gemini/config/.corp-ca.pem).'
    );
  }
  return `${rawMsg.slice(0, 220)}${code && !rawMsg.includes(code) ? ` [${code}]` : ''}`;
}

function hostMatchesNoProxy(targetHost, noProxyRaw) {
  const host = String(targetHost || '').trim().toLowerCase();
  if (!host || !noProxyRaw) return false;
  const entries = String(noProxyRaw)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry === '*') return true;
    const clean = entry.replace(/:\d+$/, '');
    if (!clean) continue;
    if (clean.startsWith('.')) {
      if (host === clean.slice(1) || host.endsWith(clean)) return true;
    } else if (host === clean || host.endsWith('.' + clean)) {
      return true;
    }
  }
  return false;
}

export function resolveHttpsProxyUrl(targetHost, env = process.env) {
  if (!env || typeof env !== 'object') return null;
  const rawProxy = String(env.HTTPS_PROXY || env.https_proxy || '').trim();
  if (!rawProxy) return null;
  if (hostMatchesNoProxy(targetHost, env.NO_PROXY || env.no_proxy || '')) return null;
  try {
    const u = new URL(rawProxy);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u;
  } catch {
    return null;
  }
}

function connectViaHttpProxy(proxyUrl, targetHost, targetPort, certs, timeoutMs) {
  return new Promise((resolve, reject) => {
    const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : proxyUrl.protocol === 'https:' ? 443 : 8080;
    const rawSock =
      proxyUrl.protocol === 'https:'
        ? tls.connect({
            host: proxyUrl.hostname,
            port: proxyPort,
            servername: proxyUrl.hostname,
            ca: certs,
            minVersion: 'TLSv1.2',
            rejectUnauthorized: true,
          })
        : net.connect({ host: proxyUrl.hostname, port: proxyPort });

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try {
        rawSock.destroy();
      } catch {}
      reject(err);
    };
    const timer = setTimeout(() => fail(Object.assign(new Error('Proxy CONNECT timed out'), { code: 'ETIMEDOUT' })), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    rawSock.once('error', (err) => {
      clearTimeout(timer);
      fail(err);
    });

    const connectEvent = proxyUrl.protocol === 'https:' ? 'secureConnect' : 'connect';
    rawSock.once(connectEvent, () => {
      const lines = [`CONNECT ${targetHost}:${targetPort} HTTP/1.1`, `Host: ${targetHost}:${targetPort}`];
      if (proxyUrl.username || proxyUrl.password) {
        const creds = Buffer.from(
          `${decodeURIComponent(proxyUrl.username || '')}:${decodeURIComponent(proxyUrl.password || '')}`,
          'utf-8'
        ).toString('base64');
        lines.push(`Proxy-Authorization: Basic ${creds}`);
      }
      lines.push('Connection: keep-alive', '', '');
      rawSock.write(lines.join('\r\n'));
    });

    let headerBuf = '';
    const onData = (chunk) => {
      headerBuf += chunk.toString('latin1');
      if (headerBuf.length > 16384) {
        clearTimeout(timer);
        rawSock.removeListener('data', onData);
        fail(new Error('Corporate proxy CONNECT header exceeded limit'));
        return;
      }
      const sepIdx = headerBuf.indexOf('\r\n\r\n');
      if (sepIdx === -1) return;
      clearTimeout(timer);
      rawSock.removeListener('data', onData);
      const statusLine = headerBuf.slice(0, headerBuf.indexOf('\r\n'));
      if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
        fail(new Error(`Corporate proxy CONNECT rejected (${sanitizeErrorSecretText(statusLine).slice(0, 80)})`));
        return;
      }
      const tlsSock = tls.connect({
        socket: rawSock,
        servername: targetHost,
        ca: certs,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      });
      tlsSock.once('error', fail);
      tlsSock.once('secureConnect', () => {
        if (settled) return;
        settled = true;
        resolve(tlsSock);
      });
    };
    rawSock.on('data', onData);
  });
}

export function stripSensitiveHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (!SENSITIVE_HEADER_RE.test(k)) out[k] = v;
  }
  return out;
}

export async function httpsJsonRequestWithCorporateTls(
  urlStr,
  {
    method = 'GET',
    headers = {},
    bodyStr = null,
    timeoutMs = 15000,
    maxBytes = 2 * 1024 * 1024,
    agent = null,
    httpsImpl = https,
    env = process.env,
    configDir = undefined,
  } = {}
) {
  let parsedUrl;
  try {
    parsedUrl = new URL(urlStr);
  } catch {
    throw new Error('Invalid target URL');
  }
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
    throw new Error('HTTPS without embedded credentials is strictly required');
  }

  const targetPort = parsedUrl.port ? Number(parsedUrl.port) : 443;
  const reqHeaders = Object.assign({ Accept: 'application/json' }, headers);
  if (bodyStr !== null) {
    reqHeaders['Content-Length'] = Buffer.byteLength(bodyStr, 'utf-8');
  } else if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    reqHeaders['Content-Length'] = 0;
  }

  const tlsOpts = {};
  const proxyUrl = httpsImpl === https && !agent ? resolveHttpsProxyUrl(parsedUrl.hostname, env) : null;
  if (proxyUrl) {
    const { certs } = loadMergedCorporateCaCerts({ configDir, env });
    const tunneledSocket = await connectViaHttpProxy(proxyUrl, parsedUrl.hostname, targetPort, certs, timeoutMs).catch((err) => {
      throw new Error(formatSafeNetworkError(err, parsedUrl.hostname));
    });
    tlsOpts.createConnection = () => tunneledSocket;
    tlsOpts.agent = false;
  } else {
    tlsOpts.agent = agent || buildCorporateTlsAgent({ configDir, env });
  }

  return new Promise((resolve, reject) => {
    const req = httpsImpl.request(
      {
        hostname: parsedUrl.hostname,
        port: targetPort,
        path: parsedUrl.pathname + parsedUrl.search,
        method,
        headers: reqHeaders,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
        timeout: timeoutMs,
        ...tlsOpts,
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
    req.on('timeout', () => req.destroy(Object.assign(new Error('HTTPS request timed out'), { code: 'ETIMEDOUT' })));
    req.on('error', (err) => reject(new Error(formatSafeNetworkError(err, parsedUrl.hostname))));
    if (bodyStr !== null) req.write(bodyStr, 'utf-8');
    req.end();
  });
}

export function httpsGetBuffer(
  urlStr,
  {
    allowedHosts = null,
    maxBytes = 5 * 1024 * 1024,
    timeoutMs = 15000,
    redirectsLeft = 3,
    headers = {},
    authHost = '',
    agent = null,
    httpsImpl = https,
  } = {}
) {
  const tlsAgent = agent || buildCorporateTlsAgent();
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      reject(new Error('Invalid URL'));
      return;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      reject(new Error(`Refusing non-HTTPS or credentialed URL: ${parsed.origin}`));
      return;
    }
    const currentHost = parsed.hostname.toLowerCase();
    if (allowedHosts && !allowedHosts.has(currentHost)) {
      reject(new Error(`Refusing host outside allowlist: ${parsed.hostname}`));
      return;
    }
    const requiredAuthHost = String(authHost || '').trim().toLowerCase();
    const safeCallerHeaders =
      requiredAuthHost && currentHost !== requiredAuthHost ? stripSensitiveHeaders(headers) : { ...(headers || {}) };
    const reqHeaders = {
      'User-Agent': 'Antigravity-Public-Sector-Kit/1.5.2',
      Accept: 'application/json, */*',
      ...safeCallerHeaders,
    };
    const req = httpsImpl.get(
      parsed,
      {
        agent: tlsAgent,
        timeout: timeoutMs,
        headers: reqHeaders,
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many HTTPS redirects'));
            return;
          }
          let nextParsed;
          try {
            nextParsed = new URL(res.headers.location, urlStr);
          } catch {
            reject(new Error('Invalid redirect URL'));
            return;
          }
          const sameHost = nextParsed.hostname.toLowerCase() === currentHost && nextParsed.origin === parsed.origin;
          const nextHeaders = sameHost ? safeCallerHeaders : stripSensitiveHeaders(safeCallerHeaders);
          resolve(
            httpsGetBuffer(nextParsed.toString(), {
              allowedHosts,
              maxBytes,
              timeoutMs,
              redirectsLeft: redirectsLeft - 1,
              headers: nextHeaders,
              authHost: sameHost ? authHost : '',
              agent: tlsAgent,
              httpsImpl,
            })
          );
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          const err = new Error(`HTTP ${res.statusCode} fetching ${parsed.hostname}${parsed.pathname}`);
          err.statusCode = res.statusCode;
          err.hostname = currentHost;
          reject(err);
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy(new Error(`Response exceeded ${maxBytes} byte cap`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
      }
    );
    req.on('error', (err) => reject(new Error(formatSafeNetworkError(err, parsed.hostname))));
    req.on('timeout', () => req.destroy(Object.assign(new Error(`Timeout after ${timeoutMs}ms`), { code: 'ETIMEDOUT' })));
  });
}
