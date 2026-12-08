/**
 * Fail-Closed Identity-Aware Proxy (IAP) ES256 JWT Authenticator & RBAC (`auth.mjs`)
 *
 * Production behavior (default):
 *   - Requires `X-Goog-IAP-JWT-Assertion` header and `IAP_EXPECTED_AUDIENCE` env var.
 *   - Verifies ES256 signature using Google's official JWKS endpoint via `node:crypto`
 *     (`createPublicKey({ key: jwk, format: 'jwk' })` — zero third-party JWT libraries).
 *   - Enforces `iss === 'https://cloud.google.com/iap'`, exact `aud`, `exp`, `nbf`, and `email`.
 *   - Fails closed (HTTP 401/503) on any missing header, missing audience, expired token, or key error.
 *
 * Local loopback testing ONLY:
 *   - Permitted strictly when `LOCAL_DEV_AUTH=1`, `!process.env.K_SERVICE`, and server binds to `127.0.0.1`.
 *   - Refuses to activate `LOCAL_DEV_AUTH` inside Cloud Run (`K_SERVICE` defined).
 */

import crypto from 'node:crypto';
import https from 'node:https';

const IAP_ISSUER = 'https://cloud.google.com/iap';
const IAP_JWKS_URL = 'https://www.gstatic.com/iap/verify/public_key-jwk';
const CLOCK_SKEW_SEC = 60;
const JWKS_TTL_MS = 60 * 60 * 1000;

let jwksCache = { keys: new Map(), fetchedAt: 0 };

function base64UrlDecodeToBuffer(segment) {
  if (typeof segment !== 'string' || !/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new Error('Malformed base64url segment');
  }
  const padLen = (4 - (segment.length % 4)) % 4;
  return Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen), 'base64');
}

function fetchGoogleIapJwks() {
  return new Promise((resolve, reject) => {
    const req = https.get(
      IAP_JWKS_URL,
      { minVersion: 'TLSv1.2', rejectUnauthorized: true, timeout: 8000 },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Failed to fetch IAP JWKS: HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > 256 * 1024) {
            req.destroy(new Error('IAP JWKS response exceeded cap'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
            const map = new Map();
            for (const jwk of parsed.keys || []) {
              if (jwk && jwk.kid && jwk.kty === 'EC' && jwk.crv === 'P-256') {
                map.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
              }
            }
            if (map.size === 0) {
              reject(new Error('IAP JWKS contained no usable P-256 keys'));
              return;
            }
            jwksCache = { keys: map, fetchedAt: Date.now() };
            resolve(map);
          } catch {
            reject(new Error('Invalid IAP JWKS payload'));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('IAP JWKS timeout')));
  });
}

async function getSigningKey(kid, customKeyResolver) {
  if (typeof customKeyResolver === 'function') {
    return customKeyResolver(kid);
  }
  const now = Date.now();
  if (jwksCache.keys.size === 0 || now - jwksCache.fetchedAt > JWKS_TTL_MS || !jwksCache.keys.has(kid)) {
    await fetchGoogleIapJwks();
  }
  return jwksCache.keys.get(kid) || null;
}

export async function verifyIapJwt(token, expectedAudience, { customKeyResolver = null, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (!expectedAudience || typeof expectedAudience !== 'string') {
    const err = new Error('Server auth misconfigured: IAP_EXPECTED_AUDIENCE is required');
    err.statusCode = 503;
    throw err;
  }
  if (!token || typeof token !== 'string' || token.length > 16384) {
    const err = new Error('Missing or oversized IAP JWT assertion');
    err.statusCode = 401;
    throw err;
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    const err = new Error('Invalid JWT structure');
    err.statusCode = 401;
    throw err;
  }
  let header;
  let payload;
  let signature;
  try {
    header = JSON.parse(base64UrlDecodeToBuffer(parts[0]).toString('utf-8'));
    payload = JSON.parse(base64UrlDecodeToBuffer(parts[1]).toString('utf-8'));
    signature = base64UrlDecodeToBuffer(parts[2]);
  } catch {
    const err = new Error('Malformed JWT encoding');
    err.statusCode = 401;
    throw err;
  }

  if (header.alg !== 'ES256' || typeof header.kid !== 'string' || !header.kid) {
    const err = new Error('Unsupported JWT algorithm or missing kid');
    err.statusCode = 401;
    throw err;
  }

  const publicKey = await getSigningKey(header.kid, customKeyResolver);
  if (!publicKey) {
    const err = new Error('Unknown IAP signing key');
    err.statusCode = 401;
    throw err;
  }

  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf-8');
  const verified = crypto.verify(
    'sha256',
    signingInput,
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    signature
  );
  if (!verified) {
    const err = new Error('Invalid IAP JWT signature');
    err.statusCode = 401;
    throw err;
  }

  if (payload.iss !== IAP_ISSUER) {
    const err = new Error('Invalid IAP issuer');
    err.statusCode = 401;
    throw err;
  }
  if (payload.aud !== expectedAudience) {
    const err = new Error('Invalid IAP audience');
    err.statusCode = 401;
    throw err;
  }
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SEC < nowSec) {
    const err = new Error('Expired IAP token');
    err.statusCode = 401;
    throw err;
  }
  if (typeof payload.iat !== 'number' || payload.iat - CLOCK_SKEW_SEC > nowSec) {
    const err = new Error('IAP token issued in the future');
    err.statusCode = 401;
    throw err;
  }
  if (typeof payload.nbf === 'number' && payload.nbf - CLOCK_SKEW_SEC > nowSec) {
    const err = new Error('IAP token not yet valid');
    err.statusCode = 401;
    throw err;
  }
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  if (!email || !sub) {
    const err = new Error('IAP token missing subject or email claim');
    err.statusCode = 401;
    throw err;
  }
  return { sub, email, authMode: 'iap-es256' };
}

export function createAuthenticator({
  expectedAudience = process.env.IAP_EXPECTED_AUDIENCE || '',
  adminEmailsRaw = process.env.ADMIN_EMAILS || '',
  localDevAuth = process.env.LOCAL_DEV_AUTH === '1',
  bindHost = process.env.BIND_HOST || '127.0.0.1',
  isCloudRun = Boolean(process.env.K_SERVICE),
  customKeyResolver = null,
} = {}) {
  if (localDevAuth && (isCloudRun || bindHost !== '127.0.0.1')) {
    throw new Error('SECURITY REFUSAL: LOCAL_DEV_AUTH may only be enabled outside Cloud Run on 127.0.0.1');
  }

  const adminSet = new Set(
    String(adminEmailsRaw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.includes('@'))
  );

  return async function authenticate(req) {
    if (localDevAuth) {
      const devEmail = String(req.headers['x-dev-user-email'] || '').trim().toLowerCase();
      if (!devEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(devEmail)) {
        const err = new Error('Unauthorized: provide X-Dev-User-Email in local loopback dev mode');
        err.statusCode = 401;
        throw err;
      }
      return {
        sub: `local:${devEmail}`,
        email: devEmail,
        role: adminSet.has(devEmail) ? 'admin' : 'builder',
        authMode: 'local-loopback-dev',
      };
    }

    const assertion = req.headers['x-goog-iap-jwt-assertion'];
    const token = Array.isArray(assertion) ? assertion[0] : assertion;
    const identity = await verifyIapJwt(token, expectedAudience, { customKeyResolver });
    return {
      ...identity,
      role: adminSet.has(identity.email) ? 'admin' : 'builder',
    };
  };
}
