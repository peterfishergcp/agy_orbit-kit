#!/usr/bin/env node
/**
 * Unit tests for Orbit Kit updater private-repo sign-in (`scripts/incremental-sync.mjs` + `layer1-core/shared/tls_ca.mjs`).
 * Verifies:
 *   1. Token source precedence: GITHUB_TOKEN -> GH_TOKEN -> `gh auth token` via execFile (no shell).
 *   2. `Authorization: Bearer` sent ONLY to https://raw.githubusercontent.com (never to mirror/other hosts).
 *   3. `Authorization` / `Proxy-Authorization` / `Cookie` stripped on cross-host redirects.
 *   4. Token never appears in stdout, stderr, errors, or persisted files; 404 with no token prints sign-in hint.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildGitHubRawHeaders,
  buildManagedFetchOptions,
  formatSyncFetchError,
  resolveGitHubToken,
} from './incremental-sync.mjs';
import { httpsGetBuffer, stripSensitiveHeaders } from '../layer1-core/shared/tls_ca.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const FAKE_TOKEN = 'orbit-unit-test-token-sentinel-9988';

function createMockHttps(handler) {
  const calls = [];
  return {
    calls,
    get(parsedUrl, options, cb) {
      const req = new EventEmitter();
      req.destroy = (err) => {
        if (err) queueMicrotask(() => req.emit('error', err));
      };
      calls.push({
        url: parsedUrl.toString(),
        hostname: parsedUrl.hostname,
        headers: { ...(options.headers || {}) },
      });
      queueMicrotask(() => {
        const spec = handler(parsedUrl, options, calls.length);
        const res = new EventEmitter();
        res.statusCode = spec.statusCode || 200;
        res.headers = spec.headers || {};
        res.resume = () => {};
        cb(res);
        if (spec.body !== undefined) {
          res.emit('data', Buffer.from(spec.body));
        }
        res.emit('end');
      });
      return req;
    },
  };
}

function runNodeCli(scriptPath, args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [scriptPath, ...args], { env, shell: false, timeout: 10000 }, (err, stdout, stderr) => {
      resolve({
        code: err && typeof err.code === 'number' ? err.code : err ? 1 : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

test('resolveGitHubToken prefers GITHUB_TOKEN, then GH_TOKEN, then gh fallback without calling gh unnecessarily', async () => {
  let ghCalls = 0;
  const runGhToken = async () => {
    ghCalls++;
    return 'from-gh-cli-token';
  };

  const t1 = await resolveGitHubToken({
    env: { GITHUB_TOKEN: `  ${FAKE_TOKEN}  `, GH_TOKEN: 'secondary-token' },
    runGhToken,
  });
  assert.equal(t1, FAKE_TOKEN);
  assert.equal(ghCalls, 0);

  const t2 = await resolveGitHubToken({
    env: { GITHUB_TOKEN: '   ', GH_TOKEN: 'secondary-token' },
    runGhToken,
  });
  assert.equal(t2, 'secondary-token');
  assert.equal(ghCalls, 0);

  const t3 = await resolveGitHubToken({
    env: {},
    runGhToken,
  });
  assert.equal(t3, 'from-gh-cli-token');
  assert.equal(ghCalls, 1);
});

test('resolveGitHubToken returns empty string cleanly when no env var and gh is unavailable on PATH', async () => {
  const emptyBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-no-gh-'));
  try {
    const tok = await resolveGitHubToken({
      env: { PATH: emptyBinDir },
      timeoutMs: 1500,
    });
    assert.equal(tok, '');
  } finally {
    fs.rmSync(emptyBinDir, { recursive: true, force: true });
  }
});

test('Authorization: Bearer header is sent ONLY to https://raw.githubusercontent.com and NEVER to mirror or other hosts', () => {
  assert.deepEqual(
    buildGitHubRawHeaders('https://raw.githubusercontent.com/org/repo/orbit-v1.4.0/catalog-manifest.json', FAKE_TOKEN),
    { Authorization: `Bearer ${FAKE_TOKEN}` }
  );

  // Must NEVER send to mirror host, spoofed subdomain/suffix, HTTP downgrade, or empty token
  assert.deepEqual(buildGitHubRawHeaders('https://mirror.agency.gov/orbit/catalog-manifest.json', FAKE_TOKEN), {});
  assert.deepEqual(buildGitHubRawHeaders('https://raw.githubusercontent.com.evil.example/a/b', FAKE_TOKEN), {});
  assert.deepEqual(buildGitHubRawHeaders('https://github.com/org/repo/releases', FAKE_TOKEN), {});
  assert.deepEqual(buildGitHubRawHeaders('http://raw.githubusercontent.com/org/repo/file', FAKE_TOKEN), {});
  assert.deepEqual(buildGitHubRawHeaders('https://raw.githubusercontent.com/org/repo/file', ''), {});

  // Mirror mode (--release-base-url) forces isGitHubRaw=false -> empty headers and empty authHost
  const mirrorOpts = buildManagedFetchOptions('https://mirror.agency.gov/orbit/orbit-v1.4.0/catalog-manifest.json', {
    isGitHubRaw: false,
    token: FAKE_TOKEN,
    allowedHosts: new Set(['mirror.agency.gov']),
  });
  assert.deepEqual(mirrorOpts.headers, {});
  assert.equal(mirrorOpts.authHost, '');
});

test('httpsGetBuffer sends Authorization only to matching authHost and strips it on mirror hosts', async () => {
  const mockRaw = createMockHttps(() => ({ statusCode: 200, body: '{"ok":true}' }));
  const buf1 = await httpsGetBuffer('https://raw.githubusercontent.com/org/repo/orbit-v1.4.0/catalog-manifest.json', {
    allowedHosts: new Set(['raw.githubusercontent.com']),
    headers: { Authorization: `Bearer ${FAKE_TOKEN}`, 'X-Orbit-Test': '1' },
    authHost: 'raw.githubusercontent.com',
    httpsImpl: mockRaw,
  });
  assert.equal(buf1.toString('utf-8'), '{"ok":true}');
  assert.equal(mockRaw.calls.length, 1);
  assert.equal(mockRaw.calls[0].headers.Authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(mockRaw.calls[0].headers['X-Orbit-Test'], '1');

  // Even if caller passes Authorization alongside authHost='raw.githubusercontent.com', mirror host never receives it
  const mockMirror = createMockHttps(() => ({ statusCode: 200, body: '{"mirror":true}' }));
  const buf2 = await httpsGetBuffer('https://mirror.agency.gov/orbit/orbit-v1.4.0/catalog-manifest.json', {
    allowedHosts: new Set(['mirror.agency.gov']),
    headers: {
      Authorization: `Bearer ${FAKE_TOKEN}`,
      'Proxy-Authorization': 'Basic c2VjcmV0',
      Cookie: 'session=abc',
      'X-Orbit-Test': '1',
    },
    authHost: 'raw.githubusercontent.com',
    httpsImpl: mockMirror,
  });
  assert.equal(buf2.toString('utf-8'), '{"mirror":true}');
  assert.equal(mockMirror.calls.length, 1);
  assert.equal(mockMirror.calls[0].headers.Authorization, undefined);
  assert.equal(mockMirror.calls[0].headers['Proxy-Authorization'], undefined);
  assert.equal(mockMirror.calls[0].headers.Cookie, undefined);
  assert.equal(mockMirror.calls[0].headers['X-Orbit-Test'], '1');
});

test('httpsGetBuffer drops Authorization, Proxy-Authorization, and Cookie on cross-host redirect', async () => {
  const mock = createMockHttps((parsedUrl) => {
    if (parsedUrl.hostname === 'raw.githubusercontent.com') {
      return {
        statusCode: 302,
        headers: { location: 'https://objects.githubusercontent.com/download/blob-123' },
      };
    }
    return { statusCode: 200, body: 'redirect-payload' };
  });

  const buf = await httpsGetBuffer('https://raw.githubusercontent.com/org/repo/orbit-v1.4.0/file.txt', {
    allowedHosts: new Set(['raw.githubusercontent.com', 'objects.githubusercontent.com']),
    headers: {
      Authorization: `Bearer ${FAKE_TOKEN}`,
      'Proxy-Authorization': 'Bearer proxy-tok',
      Cookie: 'sid=123',
      'X-Keep': 'yes',
    },
    authHost: 'raw.githubusercontent.com',
    httpsImpl: mock,
  });

  assert.equal(buf.toString('utf-8'), 'redirect-payload');
  assert.equal(mock.calls.length, 2);
  assert.equal(mock.calls[0].hostname, 'raw.githubusercontent.com');
  assert.equal(mock.calls[0].headers.Authorization, `Bearer ${FAKE_TOKEN}`);
  assert.equal(mock.calls[1].hostname, 'objects.githubusercontent.com');
  assert.equal(mock.calls[1].headers.Authorization, undefined);
  assert.equal(mock.calls[1].headers['Proxy-Authorization'], undefined);
  assert.equal(mock.calls[1].headers.Cookie, undefined);
  assert.equal(mock.calls[1].headers['X-Keep'], 'yes');
});

test('stripSensitiveHeaders removes auth/cookie headers case-insensitively', () => {
  const cleaned = stripSensitiveHeaders({
    authorization: `Bearer ${FAKE_TOKEN}`,
    'Proxy-Authorization': 'Basic 123',
    COOKIE: 'a=b',
    Accept: 'application/json',
  });
  assert.deepEqual(cleaned, { Accept: 'application/json' });
});

test('formatSyncFetchError appends one-line sign-in hint on 404 without token, and never prints token', () => {
  const err404 = Object.assign(new Error('HTTP 404 fetching raw.githubusercontent.com/org/repo/orbit-v1.4.0/catalog-manifest.json'), {
    statusCode: 404,
    hostname: 'raw.githubusercontent.com',
  });

  const noTokMsg = formatSyncFetchError(err404, { hasToken: false, isGitHubRaw: true });
  assert.match(noTokMsg, /gh auth login/i);
  assert.match(noTokMsg, /GITHUB_TOKEN/);
  assert.equal(noTokMsg.includes(FAKE_TOKEN), false);

  const withTokMsg = formatSyncFetchError(err404, { hasToken: true, isGitHubRaw: true });
  assert.doesNotMatch(withTokMsg, /gh auth login/i);
  assert.equal(withTokMsg.includes(FAKE_TOKEN), false);

  const mirrorMsg = formatSyncFetchError(err404, { hasToken: false, isGitHubRaw: false });
  assert.doesNotMatch(mirrorMsg, /gh auth login/i);
});

test('CLI output and scratch directories never print, log, or persist the token', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-updater-token-leak-'));
  const cfgDir = path.join(tmpRoot, 'config');
  const dataDir = path.join(tmpRoot, 'data');
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    const syncCopies = [
      path.join(REPO_ROOT, 'scripts', 'incremental-sync.mjs'),
      path.join(REPO_ROOT, 'layer1-core', 'orbit-onboarding', 'skills', 'ob-update', 'scripts', 'incremental-sync.mjs'),
      path.join(REPO_ROOT, 'layer2-packs', 'orbit-admin', 'skills', 'ob-admin-update', 'scripts', 'incremental-sync.mjs'),
    ];
    for (const scriptPath of syncCopies) {
      const res = await runNodeCli(
        scriptPath,
        ['--repo', 'org/private-repo', '--ref', 'main', '--config-dir', cfgDir, '--data-dir', dataDir],
        {
          HOME: tmpRoot,
          PATH: path.dirname(process.execPath),
          GITHUB_TOKEN: FAKE_TOKEN,
          GH_TOKEN: FAKE_TOKEN,
        }
      );
      assert.notEqual(res.code, 0);
      assert.equal(res.stdout.includes(FAKE_TOKEN), false, `token leaked to stdout in ${scriptPath}`);
      assert.equal(res.stderr.includes(FAKE_TOKEN), false, `token leaked to stderr in ${scriptPath}`);
    }

    // Confirm zero files written containing the token
    const walkAll = (dir) => {
      const found = [];
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) found.push(...walkAll(full));
        else if (ent.isFile()) found.push(full);
      }
      return found;
    };
    for (const f of walkAll(tmpRoot)) {
      const content = fs.readFileSync(f, 'utf-8');
      assert.equal(content.includes(FAKE_TOKEN), false, `token persisted in ${f}`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
