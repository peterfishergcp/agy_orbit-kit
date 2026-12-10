/**
 * Provenance: Created by Peter Fisher (github.com/peterfishergcp/agy_orbit-kit) | PF-ORBIT-KIT
 * Shared Pure-Node Agency Skills & Bulletin Sync Engine (`agency_sync.mjs`)
 *
 * Closes the "Approved on Hub / Git Repo -> Installed on Staff Laptops" loop with:
 *   - Zero `child_process` / zero shell commands / zero git required on staff laptops.
 *   - Strict HTTPS + TLS 1.2+ + corporate proxy CA support (`tls_ca.mjs`).
 *   - SSRF host guardrails (blocks private IP literals, localhost, metadata endpoints).
 *   - Fail-closed SHA-256 verification on every approved `SKILL.md` and `mwf-bulletin.json`.
 *   - Isolated target namespace: `<pluginsRoot>/orbit-agency-skills/` (never collides with
 *     Layer 1/2 `orbit-*` plugins or user `~/.gemini/config/skills/`).
 *   - Preserves user `.disabled` toggles and prunes retired skills cleanly.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { loadLocalBulletinFile, sanitizeBulletinFeed } from './bulletin_loader.mjs';
import { httpsGetBuffer } from './tls_ca.mjs';

const SLUG_RE = /^[a-z][a-z0-9-]{2,48}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const MAX_SKILL_BYTES = 128 * 1024;
const MAX_MANIFEST_BYTES = 512 * 1024;

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf-8').digest('hex');
}

function confine(rootDir, ...segments) {
  const resolvedRoot = path.resolve(rootDir);
  const resolved = path.resolve(resolvedRoot, ...segments);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Refusing path escape outside confined directory');
  }
  return resolved;
}

function assertNoSymlink(targetPath, stopRoot) {
  let cur = path.resolve(targetPath);
  const root = path.resolve(stopRoot);
  while (cur.startsWith(root)) {
    if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
      throw new Error(`Refusing symlink path: ${cur}`);
    }
    if (cur === root) break;
    cur = path.dirname(cur);
  }
}

function atomicWrite(targetPath, content, rootDir) {
  const safeTarget = confine(rootDir, path.relative(rootDir, targetPath));
  fs.mkdirSync(path.dirname(safeTarget), { recursive: true, mode: 0o700 });
  assertNoSymlink(safeTarget, rootDir);
  const tmp = `${safeTarget}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, content, { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmp, safeTarget);
}

export function validateMirrorBaseUrl(raw) {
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

export function resolveAgencyMirrorBaseUrl(agencyConfig) {
  const cfg = agencyConfig && typeof agencyConfig === 'object' ? agencyConfig : {};
  const hub = cfg.enterpriseHub && typeof cfg.enterpriseHub === 'object' ? cfg.enterpriseHub : {};
  const sharing = cfg.skillSharing && typeof cfg.skillSharing === 'object' ? cfg.skillSharing : {};

  const explicitMirror = validateMirrorBaseUrl(hub.catalogMirrorUrl || '');
  if (explicitMirror) {
    return { baseUrl: explicitMirror, source: 'catalog-mirror-url' };
  }
  if (sharing.mode === 'git-repo' && sharing.gitRepo && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(sharing.gitRepo)) {
    const branch = sharing.gitBranch || 'main';
    return {
      baseUrl: `https://raw.githubusercontent.com/${sharing.gitRepo}/${encodeURIComponent(branch)}`,
      source: 'git-repo-mirror',
    };
  }
  return { baseUrl: '', source: 'none' };
}

function ensureAgencyPluginManifest(agencyPluginDir, orgName) {
  const manifestPath = confine(agencyPluginDir, 'plugin.json');
  const pluginJson = {
    name: 'orbit-agency-skills',
    display_name: `${String(orgName || 'Agency').slice(0, 48)} Approved Skills`,
    version: '1.2.2',
    description: 'IT Admin-approved custom agency skills synced cleanly in isolation from Orbit core plugins.',
  };
  atomicWrite(manifestPath, JSON.stringify(pluginJson, null, 2) + '\n', agencyPluginDir);
}

export function installApprovedSkillsLocally(
  skillsWithMarkdown,
  bulletinsObj,
  { pluginsRoot, dataDir, orgName = 'Agency', dryRun = false } = {}
) {
  if (!pluginsRoot) throw new Error('pluginsRoot is required');
  const resolvedPluginsRoot = path.resolve(pluginsRoot);
  const agencyPluginDir = confine(resolvedPluginsRoot, 'orbit-agency-skills');
  const skillsDir = confine(agencyPluginDir, 'skills');

  const list = Array.isArray(skillsWithMarkdown) ? skillsWithMarkdown : [];
  const validSlugs = new Set();
  let installed = 0;
  let unchanged = 0;
  let pruned = 0;

  if (!dryRun && list.length > 0) {
    fs.mkdirSync(skillsDir, { recursive: true, mode: 0o700 });
    ensureAgencyPluginManifest(agencyPluginDir, orgName);
  }

  for (const item of list) {
    const slug = String((item && item.slug) || '').trim().toLowerCase();
    const md = String((item && item.skillMarkdown) || '');
    const expectedHash = String((item && item.sha256) || '').trim().toLowerCase();
    if (!SLUG_RE.test(slug)) continue;
    if (!md || Buffer.byteLength(md, 'utf-8') > MAX_SKILL_BYTES) continue;
    if (expectedHash) {
      if (!SHA256_RE.test(expectedHash)) throw new Error(`Invalid SHA-256 format for agency skill ${slug}`);
      const actualHash = sha256Text(md);
      if (actualHash !== expectedHash) {
        throw new Error(`SHA-256 mismatch for approved skill "${slug}": expected ${expectedHash.slice(0, 12)}, got ${actualHash.slice(0, 12)}`);
      }
    }
    validSlugs.add(slug);
    const skillDir = confine(skillsDir, slug);
    const activePath = confine(skillDir, 'SKILL.md');
    const disabledPath = confine(skillDir, 'SKILL.md.disabled');
    const targetPath =
      fs.existsSync(disabledPath) && !fs.existsSync(activePath) ? disabledPath : activePath;

    if (fs.existsSync(targetPath) && !fs.lstatSync(targetPath).isSymbolicLink()) {
      const existingHash = sha256Text(fs.readFileSync(targetPath, 'utf-8'));
      if (existingHash === sha256Text(md)) {
        unchanged++;
        continue;
      }
    }
    if (!dryRun) {
      atomicWrite(targetPath, md, agencyPluginDir);
    }
    installed++;
  }

  // Prune skills retired from the approved catalog (strictly inside orbit-agency-skills/skills)
  if (fs.existsSync(skillsDir) && !fs.lstatSync(skillsDir).isSymbolicLink()) {
    for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.isSymbolicLink() || !SLUG_RE.test(ent.name)) continue;
      if (!validSlugs.has(ent.name)) {
        if (!dryRun) {
          fs.rmSync(confine(skillsDir, ent.name), { recursive: true, force: true });
        }
        pruned++;
      }
    }
  }

  let bulletinUpdated = false;
  if (bulletinsObj && dataDir) {
    const cleanFeed = sanitizeBulletinFeed(bulletinsObj);
    if (cleanFeed) {
      const bPath = confine(path.resolve(dataDir), 'bulletins', 'mwf-bulletin.json');
      if (!dryRun) {
        atomicWrite(bPath, JSON.stringify(cleanFeed, null, 2) + '\n', path.resolve(dataDir));
      }
      bulletinUpdated = true;
    }
  }

  return {
    ok: true,
    totalApproved: validSlugs.size,
    installed,
    unchanged,
    pruned,
    bulletinUpdated,
    targetDir: agencyPluginDir,
  };
}

export async function syncAgencyFromMirror(agencyConfig, { pluginsRoot, dataDir, dryRun = false } = {}) {
  const { baseUrl, source } = resolveAgencyMirrorBaseUrl(agencyConfig);
  const orgName = (agencyConfig && agencyConfig.org && agencyConfig.org.displayName) || 'Agency';
  if (!baseUrl) {
    return {
      ok: true,
      synced: false,
      source: 'none',
      message: 'No read-only catalogMirrorUrl or gitRepo configured.',
      installed: 0,
      unchanged: 0,
      pruned: 0,
      bulletinUpdated: false,
    };
  }

  const parsedBase = new URL(baseUrl);
  const allowedHosts = new Set([parsedBase.hostname.toLowerCase()]);
  const catalogBuf = await httpsGetBuffer(`${baseUrl}/catalog.json`, {
    allowedHosts,
    maxBytes: MAX_MANIFEST_BYTES,
    timeoutMs: 12000,
  });
  const catalog = JSON.parse(catalogBuf.toString('utf-8').replace(/^\uFEFF/, ''));
  if (!catalog || catalog.schemaVersion !== '1.0' || !Array.isArray(catalog.skills)) {
    throw new Error('Invalid mirror catalog.json schema');
  }

  const downloaded = [];
  for (const entry of catalog.skills.slice(0, 100)) {
    const slug = String((entry && entry.slug) || '').trim().toLowerCase();
    const expectedHash = String((entry && entry.sha256) || '').trim().toLowerCase();
    const relPath = String((entry && entry.path) || `skills/${slug}/SKILL.md`).replace(/^\/+/, '');
    if (!SLUG_RE.test(slug) || !SHA256_RE.test(expectedHash)) {
      throw new Error(`Invalid skill entry in catalog.json: ${slug || '(missing)'}`);
    }
    if (relPath.includes('..') || relPath.includes('\\') || !relPath.endsWith('SKILL.md')) {
      throw new Error(`Unsafe skill path in catalog.json: ${relPath}`);
    }
    const mdBuf = await httpsGetBuffer(`${baseUrl}/${relPath}`, {
      allowedHosts,
      maxBytes: MAX_SKILL_BYTES,
      timeoutMs: 12000,
    });
    const md = mdBuf.toString('utf-8');
    if (sha256Text(md) !== expectedHash) {
      throw new Error(`SHA-256 digest mismatch downloading ${slug} from mirror`);
    }
    downloaded.push({ slug, sha256: expectedHash, skillMarkdown: md });
  }

  let bulletinsObj = null;
  if (typeof catalog.bulletinsPath === 'string' && catalog.bulletinsPath.trim()) {
    const bRel = catalog.bulletinsPath.replace(/^\/+/, '');
    if (!bRel.includes('..') && !bRel.includes('\\') && bRel.endsWith('.json')) {
      try {
        const bBuf = await httpsGetBuffer(`${baseUrl}/${bRel}`, {
          allowedHosts,
          maxBytes: 128 * 1024,
          timeoutMs: 8000,
        });
        const bText = bBuf.toString('utf-8');
        if (catalog.bulletinsSha256 && SHA256_RE.test(catalog.bulletinsSha256)) {
          if (sha256Text(bText) !== catalog.bulletinsSha256.toLowerCase()) {
            throw new Error('SHA-256 digest mismatch for mirror mwf-bulletin.json');
          }
        }
        bulletinsObj = JSON.parse(bText.replace(/^\uFEFF/, ''));
      } catch {}
    }
  }

  const res = installApprovedSkillsLocally(downloaded, bulletinsObj, {
    pluginsRoot,
    dataDir,
    orgName,
    dryRun,
  });
  return {
    ...res,
    synced: true,
    source,
    mirrorBaseUrl: baseUrl,
    checkedAt: new Date().toISOString(),
  };
}

export function readSyncedBulletinOrFallback(dataDir, bundledPath) {
  if (dataDir) {
    try {
      const syncedPath = confine(path.resolve(dataDir), 'bulletins', 'mwf-bulletin.json');
      if (fs.existsSync(syncedPath) && !fs.lstatSync(syncedPath).isSymbolicLink()) {
        const st = fs.lstatSync(syncedPath);
        if (st.isFile() && st.size > 0 && st.size <= 128 * 1024) {
          const parsed = JSON.parse(fs.readFileSync(syncedPath, 'utf-8').replace(/^\uFEFF/, ''));
          const clean = sanitizeBulletinFeed(parsed);
          if (clean) return { feed: clean, source: 'synced-agency-bulletin' };
        }
      }
    } catch {}
  }
  return { feed: loadLocalBulletinFile(bundledPath), source: 'bundled' };
}
