/**
 * Pure-Node Corporate Proxy TLS CA Bundle Loader (`tls_ca.mjs`)
 *
 * Zero `child_process` calls, enforces TLS 1.2+ with `rejectUnauthorized: true`.
 * Reads PEM roots ONLY from standard environment variables or read-only OS / MDM
 * system paths (intentionally never from agent-writable plugin directories).
 */

import fs from 'node:fs';
import https from 'node:https';
import tls from 'node:tls';

const MAX_CA_FILE_BYTES = 2 * 1024 * 1024;

function extractPemCerts(text) {
  const matches = String(text || '').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  return matches || [];
}

export function buildCorporateTlsAgent() {
  const certs = [...(tls.rootCertificates || [])];
  const candidatePaths = [
    process.env.NODE_EXTRA_CA_CERTS,
    process.env.SSL_CERT_FILE,
    process.env.CURL_CA_BUNDLE,
    '/Library/Application Support/Google/Antigravity/corp-ca.pem',
    '/etc/antigravity/corp-ca.pem',
    '/etc/ssl/cert.pem',
    '/etc/ssl/certs/ca-certificates.crt',
    '/etc/pki/tls/certs/ca-bundle.crt',
  ].filter((p) => typeof p === 'string' && p.trim().length > 0);

  const seenPaths = new Set();
  for (const rawPath of candidatePaths) {
    const p = rawPath.trim();
    if (seenPaths.has(p)) continue;
    seenPaths.add(p);
    try {
      if (!fs.existsSync(p)) continue;
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > MAX_CA_FILE_BYTES) continue;
      const pem = fs.readFileSync(p, 'utf-8');
      const extracted = extractPemCerts(pem);
      if (extracted.length > 0) {
        certs.push(...extracted);
      }
    } catch {
      // Ignore unreadable system candidate paths and continue with remaining trust anchors.
    }
  }

  return new https.Agent({
    ca: certs,
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
    keepAlive: false,
  });
}

const SENSITIVE_HEADER_RE = /^(?:authorization|proxy-authorization|cookie)$/i;

export function stripSensitiveHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (!SENSITIVE_HEADER_RE.test(k)) out[k] = v;
  }
  return out;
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
      'User-Agent': 'Antigravity-Public-Sector-Kit/1.4.0',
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
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`Timeout after ${timeoutMs}ms`)));
  });
}
