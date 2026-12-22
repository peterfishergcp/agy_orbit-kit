#!/usr/bin/env node
/**
 * Provenance: Created by Peter Fisher (github.com/peterfishergcp/agy_orbit-kit) | PF-ORBIT-KIT
 * Syncs canonical shared runtime files into each of the 4 sidecars, writes deterministic
 * modular release archives in `dist/`, creates `.sha256` sidecar files, and generates
 * `catalog-manifest.json` with SHA-256 digests for every plugin file and archive.
 */

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SHARED_DIR = path.join(REPO_ROOT, 'layer1-core', 'shared');
const BULLETIN_FILE = path.join(REPO_ROOT, 'bulletins', 'mwf-bulletin.json');
const DIST_DIR = path.join(REPO_ROOT, 'dist');
const VERSION = '1.6.3';
const RELEASE_TAG = `orbit-v${VERSION}`;

const SIDECAR_DIRS = [
  'layer1-core/orbit-hub/sidecars/orbit-hub',
  'layer1-core/orbit-onboarding/sidecars/orbit-skills',
  'layer1-core/orbit-design/sidecars/orbit-preview',
  'layer2-packs/orbit-admin/sidecars/orbit-admin',
];

const BUNDLES = [
  {
    id: 'orbit-layer1-core',
    zipName: 'orbit-layer1-core.zip',
    tier: 'layer1',
    required: true,
    plugins: [
      'layer1-core/orbit-hub',
      'layer1-core/orbit-onboarding',
      'layer1-core/orbit-design',
      'layer1-core/orbit-cloud',
      'layer1-core/orbit-security',
      'layer1-core/orbit-automations',
    ],
  },
  {
    id: 'orbit-pack-gov',
    zipName: 'orbit-pack-gov.zip',
    tier: 'layer2',
    required: false,
    plugins: ['layer2-packs/orbit-pack-gov'],
  },
  {
    id: 'orbit-pack-higher-ed',
    zipName: 'orbit-pack-higher-ed.zip',
    tier: 'layer2',
    required: false,
    plugins: ['layer2-packs/orbit-pack-higher-ed'],
  },
  {
    id: 'orbit-pack-deepmind-science',
    zipName: 'orbit-pack-deepmind-science.zip',
    tier: 'layer2',
    required: false,
    plugins: ['layer2-packs/orbit-pack-deepmind-science'],
  },
  {
    id: 'orbit-admin',
    zipName: 'orbit-admin.zip',
    tier: 'layer2-admin',
    required: false,
    plugins: ['layer2-packs/orbit-admin'],
  },
];

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function walkFiles(dirPath) {
  const out = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === '.DS_Store' || entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function syncSharedFiles() {
  const sharedFiles = fs
    .readdirSync(SHARED_DIR)
    .filter((f) => fs.lstatSync(path.join(SHARED_DIR, f)).isFile())
    .sort();
  for (const relSidecar of SIDECAR_DIRS) {
    const targetDir = path.join(REPO_ROOT, relSidecar);
    fs.mkdirSync(targetDir, { recursive: true });
    for (const f of sharedFiles) {
      fs.copyFileSync(path.join(SHARED_DIR, f), path.join(targetDir, f));
    }
    fs.copyFileSync(BULLETIN_FILE, path.join(targetDir, 'mwf-bulletin.json'));
  }
  // Keep Clawy Live assistant runtime & mascot synced from orbit-skills -> orbit-hub
  const skillsSidecar = path.join(REPO_ROOT, 'layer1-core', 'orbit-onboarding', 'sidecars', 'orbit-skills');
  const hubSidecar = path.join(REPO_ROOT, 'layer1-core', 'orbit-hub', 'sidecars', 'orbit-hub');
  for (const f of ['clawy_live_ui.js', 'vertex_live_bridge.mjs']) {
    fs.copyFileSync(path.join(skillsSidecar, f), path.join(hubSidecar, f));
  }
  const mascotSrc = path.join(skillsSidecar, 'assets', 'clawy_mascot.png');
  if (fs.existsSync(mascotSrc)) {
    fs.mkdirSync(path.join(hubSidecar, 'assets'), { recursive: true });
    fs.copyFileSync(mascotSrc, path.join(hubSidecar, 'assets', 'clawy_mascot.png'));
  }
  // Keep self-contained hardened updater scripts synced inside ob-update and ob-admin-update
  const syncSrc = fs
    .readFileSync(path.join(REPO_ROOT, 'scripts', 'incremental-sync.mjs'), 'utf-8')
    .replaceAll('../layer1-core/shared/', './');
  for (const relUpd of [
    'layer1-core/orbit-onboarding/skills/ob-update/scripts',
    'layer2-packs/orbit-admin/skills/ob-admin-update/scripts',
  ]) {
    const updDir = path.join(REPO_ROOT, relUpd);
    fs.mkdirSync(updDir, { recursive: true });
    fs.writeFileSync(path.join(updDir, 'incremental-sync.mjs'), syncSrc, { mode: 0o755 });
    for (const dep of ['agency_config_loader.mjs', 'agency_sync.mjs', 'bulletin_loader.mjs', 'tls_ca.mjs']) {
      fs.copyFileSync(path.join(SHARED_DIR, dep), path.join(updDir, dep));
    }
    fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'install-orbit-kit.sh'), path.join(updDir, 'install-orbit-kit.sh'));
    fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'install-orbit-kit.ps1'), path.join(updDir, 'install-orbit-kit.ps1'));
  }
  console.log(`Synced ${sharedFiles.length} shared files + mwf-bulletin.json into ${SIDECAR_DIRS.length} sidecars and 2 updater skills.`);
}

function createDeterministicZip(zipPath, pluginRelDirs) {
  const pyCode = `
import os, sys, zipfile
zip_path = sys.argv[1]
repo_root = sys.argv[2]
plugin_rels = sys.argv[3:]
FIXED_DATE = (2026, 12, 7, 12, 0, 0)
with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for rel_plugin in plugin_rels:
        plugin_dir = os.path.join(repo_root, rel_plugin)
        plugin_name = os.path.basename(plugin_dir)
        for root, dirs, files in os.walk(plugin_dir):
            dirs[:] = sorted(d for d in dirs if d not in {'node_modules', '__pycache__', '.git'})
            for fn in sorted(files):
                if fn == '.DS_Store' or fn.endswith('.disabled'):
                    continue
                full = os.path.join(root, fn)
                if os.path.islink(full):
                    continue
                arc = os.path.join(plugin_name, os.path.relpath(full, plugin_dir)).replace(os.sep, '/')
                zi = zipfile.ZipInfo(arc, date_time=FIXED_DATE)
                zi.compress_type = zipfile.ZIP_DEFLATED
                mode = 0o755 if os.access(full, os.X_OK) else 0o644
                zi.external_attr = (mode & 0xFFFF) << 16
                with open(full, 'rb') as fh:
                    zf.writestr(zi, fh.read())
`;
  execFileSync('python3', ['-c', pyCode, zipPath, REPO_ROOT, ...pluginRelDirs], { stdio: 'inherit' });
}

function main() {
  syncSharedFiles();
  fs.mkdirSync(DIST_DIR, { recursive: true });

  const manifestBundles = [];
  const manifestPlugins = {};
  let totalSkills = 0;

  for (const b of BUNDLES) {
    const zipPath = path.join(DIST_DIR, b.zipName);
    createDeterministicZip(zipPath, b.plugins);
    const zipSha = sha256File(zipPath);
    const zipBytes = fs.statSync(zipPath).size;
    fs.writeFileSync(`${zipPath}.sha256`, `${zipSha}  ${b.zipName}\n`, 'utf-8');

    const pluginNames = [];
    let bundleSkills = 0;
    for (const relPlugin of b.plugins) {
      const pDir = path.join(REPO_ROOT, relPlugin);
      const pName = path.basename(pDir);
      pluginNames.push(pName);
      const skillsDir = path.join(pDir, 'skills');
      const skills = fs.existsSync(skillsDir)
        ? fs
            .readdirSync(skillsDir)
            .filter((s) => fs.existsSync(path.join(skillsDir, s, 'SKILL.md')))
            .sort()
        : [];
      bundleSkills += skills.length;
      totalSkills += skills.length;
      const fileHashes = {};
      for (const full of walkFiles(pDir)) {
        const rel = path.relative(pDir, full).split(path.sep).join('/');
        fileHashes[rel] = sha256File(full);
      }
      manifestPlugins[pName] = {
        path: relPlugin,
        tier: b.tier,
        version: VERSION,
        skillCount: skills.length,
        skills,
        fileCount: Object.keys(fileHashes).length,
        files: fileHashes,
      };
    }

    manifestBundles.push({
      id: b.id,
      file: `dist/${b.zipName}`,
      sha256: zipSha,
      bytes: zipBytes,
      tier: b.tier,
      required: b.required,
      plugins: pluginNames,
      skillCount: bundleSkills,
    });
    console.log(`Built dist/${b.zipName} (${zipBytes} bytes, ${bundleSkills} skills, sha256=${zipSha.slice(0, 16)}...)`);
  }

  const manifest = {
    schemaVersion: '1.0',
    kitName: 'antigravity-orbit-kit',
    version: VERSION,
    releaseTag: RELEASE_TAG,
    namespace: 'orbit-*',
    dataRoot: '~/.gemini/antigravity/plugin_data/orbit-kit/',
    pluginCount: Object.keys(manifestPlugins).length,
    skillCount: totalSkills,
    bundles: manifestBundles,
    plugins: manifestPlugins,
  };

  fs.writeFileSync(path.join(REPO_ROOT, 'catalog-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
  const sha256SumsText =
    manifestBundles.map((b) => `${b.sha256}  ${path.basename(b.file)}`).join('\n') + '\n';
  fs.writeFileSync(path.join(DIST_DIR, 'SHA256SUMS.txt'), sha256SumsText, 'utf-8');
  console.log(`Wrote catalog-manifest.json (${manifest.pluginCount} plugins, ${manifest.skillCount} skills) and dist/SHA256SUMS.txt.`);
}

main();
