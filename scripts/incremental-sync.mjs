#!/usr/bin/env node
/**
 * Provenance: Created by Peter Fisher (github.com/peterfishergcp/agy_orbit-kit) | PF-ORBIT-KIT
 * Hardened Pure-Node Incremental File Sync (`incremental-sync.mjs`)
 *
 * Security guarantees:
 *   - Subprocess use strictly confined to optional `execFile('gh', ['auth', 'token'], { shell: false })`
 *     with short timeout for private GitHub repos; zero shell interpolation.
 *   - `Authorization: Bearer` is sent ONLY to `https://raw.githubusercontent.com` (never to
 *     `--release-base-url` mirror hosts, any other host, or cross-host redirects), and tokens are
 *     never printed, logged, or persisted.
 *   - Strict plugin allowlist (`ALLOWED_PLUGINS`) - never touches unrelated plugin suites.
 *   - Reads MDM / Layer 3 `agency-config.json` defaults (`packs.upstreamRepo`, `packs.releaseTag`,
 *     `packs.releaseBaseUrl`, `enterpriseHub.catalogMirrorUrl`, `skillSharing.gitRepo`).
 *   - Tag-only `--ref` pinning (`/^[o]rbit-v\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/`); refuses mutable `main`
 *     unless `--allow-untagged-dev-ref` is explicitly supplied.
 *   - Pure-Node TLS 1.2+ with env/read-only OS/MDM CA bundle support (`tls_ca.mjs`).
 *   - SHA-256 verification of every downloaded file against the pinned `catalog-manifest.json`.
 *   - Safe orphan pruning via per-plugin `.orbit-manifest-files.json` ledger (preserves `.disabled`
 *     toggles, personal skills, `agency-config.json`, and memory files).
 *   - Path confinement, symlink refusal, 15s timeout, redirect cap 3, and 10 MB payload cap.
 */

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadAgencyConfig } from '../layer1-core/shared/agency_config_loader.mjs';
import {
  resolveAgencyMirrorBaseUrl,
  syncAgencyFromMirror,
  validateMirrorBaseUrl,
} from '../layer1-core/shared/agency_sync.mjs';
import { fetchDisplayOnlyBulletin } from '../layer1-core/shared/bulletin_loader.mjs';
import { httpsGetBuffer } from '../layer1-core/shared/tls_ca.mjs';

const GITHUB_RAW_HOST = 'raw.githubusercontent.com';
const GH_TOKEN_TIMEOUT_MS = 4000;
const TAG_REF_RE = /^orbit-v\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/;
const DEV_REF_RE = /^[a-zA-Z0-9._/-]{1,80}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 15000;
const LEDGER_NAME = '.orbit-manifest-files.json';

export function resolveGitHubToken({ env = process.env, runGhToken = null, timeoutMs = GH_TOKEN_TIMEOUT_MS } = {}) {
  const fromEnv = String((env && env.GITHUB_TOKEN) || '').trim() || String((env && env.GH_TOKEN) || '').trim();
  if (fromEnv && !/[\s\r\n]/.test(fromEnv)) {
    return Promise.resolve(fromEnv);
  }
  if (typeof runGhToken === 'function') {
    return Promise.resolve()
      .then(() => runGhToken())
      .then((out) => {
        const tok = String(out || '').trim();
        return tok && !/[\s\r\n]/.test(tok) ? tok : '';
      })
      .catch(() => '');
  }
  return new Promise((resolve) => {
    if (!env || !env.PATH || !String(env.PATH).trim()) {
      resolve('');
      return;
    }
    try {
      execFile('gh', ['auth', 'token'], { shell: false, timeout: timeoutMs, maxBuffer: 64 * 1024, env }, (err, stdout) => {
        if (err || !stdout) {
          resolve('');
          return;
        }
        const tok = String(stdout).trim();
        resolve(tok && !/[\s\r\n]/.test(tok) ? tok : '');
      });
    } catch {
      resolve('');
    }
  });
}

export function buildGitHubRawHeaders(urlStr, token) {
  if (!token || typeof token !== 'string') return {};
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === GITHUB_RAW_HOST) {
      return { Authorization: `Bearer ${token}` };
    }
  } catch {
    return {};
  }
  return {};
}

export function buildManagedFetchOptions(
  targetUrl,
  { isGitHubRaw = false, token = '', allowedHosts = null, maxBytes = MAX_FILE_BYTES, timeoutMs = TIMEOUT_MS } = {}
) {
  const sendAuth = Boolean(isGitHubRaw);
  return {
    allowedHosts,
    maxBytes,
    timeoutMs,
    headers: sendAuth ? buildGitHubRawHeaders(targetUrl, token) : {},
    authHost: sendAuth ? GITHUB_RAW_HOST : '',
  };
}

export function formatSyncFetchError(err, { hasToken = false, isGitHubRaw = false } = {}) {
  const baseMsg = String((err && err.message) || err || 'Download failed');
  const is404 = (err && err.statusCode === 404) || /\bHTTP 404\b/.test(baseMsg);
  if (isGitHubRaw && !hasToken && is404) {
    return `${baseMsg}\nHint: If this repository is private, run \`gh auth login\` or set GITHUB_TOKEN and retry.`;
  }
  return baseMsg;
}

const ALLOWED_PLUGINS = new Set([
  'orbit-hub',
  'orbit-onboarding',
  'orbit-design',
  'orbit-cloud',
  'orbit-security',
  'orbit-automations',
  'orbit-pack-gov',
  'orbit-pack-higher-ed',
  'orbit-pack-deepmind-science',
  'orbit-admin',
]);

function parseArgs(argv) {
  const opts = {
    repo: '',
    ref: '',
    releaseBaseUrl: '',
    allowUntaggedDevRef: false,
    configDir: path.join(os.homedir(), '.gemini', 'config'),
    dataDir: path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'orbit-kit'),
    plugins: [],
    skill: '',
    dryRun: false,
    syncBulletin: false,
    syncAgency: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo') opts.repo = String(argv[++i] || '').trim();
    else if (a === '--ref') opts.ref = String(argv[++i] || '').trim();
    else if (a === '--release-base-url') opts.releaseBaseUrl = String(argv[++i] || '').trim();
    else if (a === '--allow-untagged-dev-ref') opts.allowUntaggedDevRef = true;
    else if (a === '--config-dir') opts.configDir = path.resolve(String(argv[++i] || ''));
    else if (a === '--data-dir') opts.dataDir = path.resolve(String(argv[++i] || ''));
    else if (a === '--plugins') opts.plugins = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--skill') opts.skill = String(argv[++i] || '').trim().toLowerCase();
    else if (a === '--dry-run' || a === '--check') opts.dryRun = true;
    else if (a === '--sync-bulletin') opts.syncBulletin = true;
    else if (a === '--sync-agency') opts.syncAgency = true;
    else if (a === '-h' || a === '--help') {
      console.log(
        'Usage: node incremental-sync.mjs [--repo <owner/repo>] [--ref orbit-v1.6.3] ' +
          '[--release-base-url https://mirror.agency.gov/orbit] [--plugins orbit-hub,...] ' +
          '[--skill <slug>] [--sync-agency] [--sync-bulletin] [--dry-run]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown flag: ${a}`);
    }
  }
  return opts;
}

function confine(rootDir, relPath) {
  if (!relPath || relPath.startsWith('/') || relPath.includes('\\') || relPath.split('/').includes('..')) {
    throw new Error(`Unsafe relative path in manifest: ${relPath}`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolved = path.resolve(resolvedRoot, relPath);
  if (!resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path escape blocked: ${relPath}`);
  }
  return resolved;
}

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function assertNoSymlinkAncestors(targetFile, stopRoot) {
  let cur = path.dirname(targetFile);
  const root = path.resolve(stopRoot);
  while (cur.startsWith(root)) {
    if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
      throw new Error(`Refusing symlink directory: ${cur}`);
    }
    if (cur === root) break;
    cur = path.dirname(cur);
  }
  if (fs.existsSync(targetFile) && fs.lstatSync(targetFile).isSymbolicLink()) {
    throw new Error(`Refusing symlink file: ${targetFile}`);
  }
}

function readManagedLedger(pluginDest) {
  const p = confine(pluginDest, LEDGER_NAME);
  if (!fs.existsSync(p) || fs.lstatSync(p).isSymbolicLink()) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'));
    return Array.isArray(parsed.files) ? parsed.files.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeManagedLedger(pluginDest, relFiles, pluginsRoot) {
  const p = confine(pluginDest, LEDGER_NAME);
  assertNoSymlinkAncestors(p, pluginsRoot);
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: '1.0', files: relFiles.slice().sort() }, null, 2) + '\n', {
    mode: 0o600,
  });
  fs.renameSync(tmp, p);
}

function pruneEmptyParents(filePath, stopDir) {
  let cur = path.dirname(filePath);
  const stop = path.resolve(stopDir);
  while (cur.startsWith(stop + path.sep)) {
    try {
      if (fs.lstatSync(cur).isSymbolicLink()) break;
      if (fs.readdirSync(cur).length === 0) {
        fs.rmdirSync(cur);
        cur = path.dirname(cur);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const agency = loadAgencyConfig({ configDir: opts.configDir });
  const cfgPacks = (agency && agency.config && agency.config.packs) || {};
  const pluginsRoot = path.join(opts.configDir, 'plugins');

  if (opts.skill && !SLUG_RE.test(opts.skill)) {
    throw new Error(`Invalid --skill slug: ${opts.skill}`);
  }

  // Pull approved agency skills + display-only bulletins from configured read-only mirror / Git repo
  const mirrorInfo = resolveAgencyMirrorBaseUrl(agency.config);
  const shouldSyncAgency = opts.syncAgency || (!opts.skill && Boolean(mirrorInfo.baseUrl));
  if (shouldSyncAgency) {
    try {
      const agencyRes = await syncAgencyFromMirror(agency.config, {
        pluginsRoot,
        dataDir: opts.dataDir,
        dryRun: opts.dryRun,
      });
      if (agencyRes.synced) {
        console.log(
          `Agency catalog sync (${agencyRes.source}, dryRun=${opts.dryRun}): ` +
            `${agencyRes.installed} updated, ${agencyRes.unchanged} unchanged, ${agencyRes.pruned} retired` +
            (agencyRes.bulletinUpdated ? ', bulletins synced.' : '.')
        );
      } else if (opts.syncAgency) {
        console.log(`Agency catalog sync skipped: ${agencyRes.message || 'no mirror configured.'}`);
      }
    } catch (err) {
      if (opts.syncAgency) throw err;
      console.warn(`WARN: Agency mirror sync skipped (${err.message})`);
    }
  }

  if (opts.syncBulletin) {
    const feedUrl = agency.config.bulletins.feedUrl || '';
    const allowedHosts = feedUrl ? new Set([new URL(feedUrl).hostname.toLowerCase()]) : new Set();
    const res = await fetchDisplayOnlyBulletin(feedUrl, { allowedHosts });
    const outPath = confine(opts.dataDir, 'bulletins/mwf-bulletin.json');
    if (!opts.dryRun) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true, mode: 0o700 });
      assertNoSymlinkAncestors(outPath, opts.dataDir);
      const tmp = `${outPath}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(res.feed, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, outPath);
    }
    console.log(`Bulletin sync (${res.source}): ${res.feed.items.length} display-only items.`);
  }

  const effectiveRepo = opts.repo || cfgPacks.upstreamRepo || '';
  const effectiveRef = opts.ref || cfgPacks.releaseTag || 'orbit-v1.6.3';
  const effectiveReleaseBase = validateMirrorBaseUrl(opts.releaseBaseUrl || cfgPacks.releaseBaseUrl || '');

  // Allow agency-only or bulletin-only sync runs when no upstream core repo/mirror is set
  if (!effectiveRepo && !effectiveReleaseBase) {
    if (opts.syncAgency || opts.syncBulletin) return;
    throw new Error(
      'Provide --repo <owner/repo> (or set packs.upstreamRepo / packs.releaseBaseUrl in agency-config.json).'
    );
  }

  if (!TAG_REF_RE.test(effectiveRef)) {
    if (!opts.allowUntaggedDevRef || !DEV_REF_RE.test(effectiveRef)) {
      throw new Error(
        `Ref "${effectiveRef}" rejected: must match pinned release tag /^orbit-v\\d+\\.\\d+\\.\\d+(?:-[a-z0-9.]+)?$/ ` +
          '(or pass --allow-untagged-dev-ref explicitly).'
      );
    }
  }

  let baseUrl;
  let allowedHosts;
  let isGitHubRaw = false;
  if (effectiveReleaseBase) {
    baseUrl = `${effectiveReleaseBase}/${encodeURIComponent(effectiveRef)}`;
    allowedHosts = new Set([new URL(effectiveReleaseBase).hostname.toLowerCase()]);
  } else {
    if (!REPO_RE.test(effectiveRepo)) {
      throw new Error('Provide --repo <owner/repo> matching GitHub owner/name syntax.');
    }
    baseUrl = `https://${GITHUB_RAW_HOST}/${effectiveRepo}/${encodeURIComponent(effectiveRef)}`;
    allowedHosts = new Set([GITHUB_RAW_HOST]);
    isGitHubRaw = true;
  }

  const ghToken = isGitHubRaw ? await resolveGitHubToken() : '';
  const fetchManagedBuffer = async (targetUrl, maxBytes) => {
    try {
      return await httpsGetBuffer(
        targetUrl,
        buildManagedFetchOptions(targetUrl, {
          isGitHubRaw,
          token: ghToken,
          allowedHosts,
          maxBytes,
          timeoutMs: TIMEOUT_MS,
        })
      );
    } catch (err) {
      throw new Error(formatSyncFetchError(err, { hasToken: Boolean(ghToken), isGitHubRaw }));
    }
  };

  const manifestBuf = await fetchManagedBuffer(`${baseUrl}/catalog-manifest.json`, 2 * 1024 * 1024);
  const manifest = JSON.parse(manifestBuf.toString('utf-8').replace(/^\uFEFF/, ''));
  if (!manifest || manifest.schemaVersion !== '1.0' || !manifest.plugins) {
    throw new Error('Invalid remote catalog-manifest.json');
  }

  const installed = fs.existsSync(pluginsRoot)
    ? fs.readdirSync(pluginsRoot).filter((p) => ALLOWED_PLUGINS.has(p))
    : [];
  const targets = opts.plugins.length > 0 ? opts.plugins : installed;

  if (targets.length === 0) {
    console.log('No installed orbit-* plugins found to sync. Use install-orbit-kit.sh for initial installation.');
    return;
  }

  let updated = 0;
  let unchanged = 0;
  let pruned = 0;
  for (const pluginName of targets) {
    if (!ALLOWED_PLUGINS.has(pluginName)) {
      throw new Error(`Refusing disallowed plugin name: ${pluginName}`);
    }
    const meta = manifest.plugins[pluginName];
    if (!meta || !meta.files || typeof meta.path !== 'string') {
      throw new Error(`Plugin "${pluginName}" missing from remote manifest`);
    }
    const pluginDest = confine(pluginsRoot, pluginName);
    const allManifestFiles = Object.keys(meta.files);
    const selectedEntries = Object.entries(meta.files).filter(([relFile]) => {
      if (!opts.skill) return true;
      return relFile.startsWith(`skills/${opts.skill}/`);
    });

    for (const [relFile, expectedHash] of selectedEntries) {
      if (!SHA256_RE.test(String(expectedHash || ''))) {
        throw new Error(`Invalid SHA-256 entry for ${pluginName}/${relFile}`);
      }
      let localRel = relFile;
      if (relFile.endsWith('/SKILL.md')) {
        const disabledCandidate = confine(pluginDest, relFile + '.disabled');
        if (fs.existsSync(disabledCandidate) && !fs.existsSync(confine(pluginDest, relFile))) {
          localRel = relFile + '.disabled'; // Preserve user disable toggle
        }
      }
      const destFile = confine(pluginDest, localRel);
      assertNoSymlinkAncestors(destFile, pluginsRoot);
      if (fs.existsSync(destFile) && sha256Buf(fs.readFileSync(destFile)) === expectedHash) {
        unchanged++;
        continue;
      }
      if (opts.dryRun) {
        console.log(`[dry-run] update ${pluginName}/${localRel}`);
        updated++;
        continue;
      }
      const remoteUrl = `${baseUrl}/${meta.path}/${relFile}`;
      const buf = await fetchManagedBuffer(remoteUrl, MAX_FILE_BYTES);
      const actualHash = sha256Buf(buf);
      if (actualHash !== expectedHash) {
        throw new Error(`SHA-256 mismatch for ${pluginName}/${relFile}: expected ${expectedHash}, got ${actualHash}`);
      }
      fs.mkdirSync(path.dirname(destFile), { recursive: true, mode: 0o700 });
      const tmp = `${destFile}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, buf, { mode: 0o600 });
      fs.renameSync(tmp, destFile);
      updated++;
    }

    // Safe orphan pruning strictly for files previously managed by Orbit Kit in full-plugin syncs
    if (!opts.skill) {
      const nextSet = new Set(allManifestFiles);
      const prevManaged = readManagedLedger(pluginDest);
      for (const oldRel of prevManaged) {
        if (nextSet.has(oldRel)) continue;
        const candidates = [oldRel];
        if (oldRel.endsWith('/SKILL.md')) candidates.push(oldRel + '.disabled');
        for (const cand of candidates) {
          let target;
          try {
            target = confine(pluginDest, cand);
          } catch {
            continue;
          }
          if (!fs.existsSync(target) || fs.lstatSync(target).isSymbolicLink()) continue;
          if (opts.dryRun) {
            console.log(`[dry-run] prune retired ${pluginName}/${cand}`);
          } else {
            fs.unlinkSync(target);
            pruneEmptyParents(target, pluginDest);
          }
          pruned++;
        }
      }
      if (!opts.dryRun && fs.existsSync(pluginDest)) {
        writeManagedLedger(pluginDest, allManifestFiles, pluginsRoot);
      }
    }
  }
  console.log(
    `Sync complete (ref=${effectiveRef}, dryRun=${opts.dryRun}): ` +
      `${updated} updated, ${unchanged} unchanged, ${pruned} retired.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  });
}
