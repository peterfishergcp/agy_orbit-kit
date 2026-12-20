/**
 * Shared Node.js Helpers for Orbit Kit for Antigravity Sidecars (`sidecar_helpers.mjs`)
 *
 * Security invariants:
 *   - Pure Node.js built-ins (zero `child_process`, zero external npm packages).
 *   - All workspace/data writes are confined under `~/.gemini/antigravity/plugin_data/orbit-kit/`.
 *   - Refuses symlinks on reads and writes; atomic temp-file rename on writes (mode 0600).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SUITE_VERSION = '1.6.0';
export const RELEASE_TAG = 'orbit-v1.6.0';
export const PROVENANCE = Object.freeze({ creator: 'Peter Fisher', watermarkId: 'PF-ORBIT-KIT', repository: 'github.com/peterfishergcp/agy_orbit-kit' });
export const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/;
export const LAYER1_PLUGINS = new Set([
  'orbit-hub',
  'orbit-onboarding',
  'orbit-design',
  'orbit-cloud',
  'orbit-security',
  'orbit-automations',
]);
export const LAYER2_PLUGINS = new Set([
  'orbit-pack-gov',
  'orbit-pack-higher-ed',
  'orbit-pack-deepmind-science',
  'orbit-admin',
]);
export const ALL_KIT_PLUGINS = new Set([...LAYER1_PLUGINS, ...LAYER2_PLUGINS, 'orbit-agency-skills']);

export function getDataRoot() {
  const override = process.env.ORBIT_DATA_DIR;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'orbit-kit');
}

export function getConfigRoot() {
  const override = process.env.ORBIT_CONFIG_DIR;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(os.homedir(), '.gemini', 'config');
}

export function getPluginsRoot(pluginRoot) {
  const override = process.env.ANTIGRAVITY_PLUGINS_ROOT;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.resolve(pluginRoot, '..');
}

export function getPersonalSkillsRoot() {
  const override = process.env.ANTIGRAVITY_PERSONAL_SKILLS_DIR;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(getConfigRoot(), 'skills');
}

export function isNonSymlinkFile(p) {
  try {
    const st = fs.lstatSync(p);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

export function isNonSymlinkDir(p) {
  try {
    const st = fs.lstatSync(p);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

export function confinePath(rootDir, ...segments) {
  const resolvedRoot = path.resolve(rootDir);
  const resolved = path.resolve(resolvedRoot, ...segments);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Refusing path traversal outside confined root');
  }
  return resolved;
}

export function atomicWriteFile(filePath, content, rootDir) {
  const target = confinePath(rootDir, path.relative(rootDir, filePath));
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
    throw new Error('Refusing to overwrite symlink');
  }
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmp, target);
}

export function readPluginVersion(pluginRoot) {
  try {
    const pj = path.join(pluginRoot, 'plugin.json');
    if (!isNonSymlinkFile(pj)) return SUITE_VERSION;
    const parsed = JSON.parse(fs.readFileSync(pj, 'utf-8').replace(/^\uFEFF/, ''));
    return typeof parsed.version === 'string' ? parsed.version : SUITE_VERSION;
  } catch {
    return SUITE_VERSION;
  }
}

const VALID_PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const SAFE_GCLOUD_CFG_RE = /^[a-zA-Z0-9._-]{1,64}$/;

export function resolveActiveProjectId(agencyMeta) {
  const fromAgency = agencyMeta && agencyMeta.config && agencyMeta.config.gcp && agencyMeta.config.gcp.defaultProjectId;
  if (typeof fromAgency === 'string' && VALID_PROJECT_RE.test(fromAgency.trim())) {
    return fromAgency.trim();
  }
  const discovered = listLocalGcloudProjects();
  return discovered.active || discovered.projects[0] || '';
}

export function listLocalGcloudProjects() {
  const found = new Set();
  let active = '';
  for (const key of ['GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'DEVSHELL_PROJECT_ID']) {
    const val = process.env[key];
    if (typeof val === 'string' && VALID_PROJECT_RE.test(val.trim())) {
      const clean = val.trim();
      if (!active) active = clean;
      found.add(clean);
    }
  }
  const gcloudDirs = [];
  if (process.env.CLOUDSDK_CONFIG && process.env.CLOUDSDK_CONFIG.trim()) {
    gcloudDirs.push(path.resolve(process.env.CLOUDSDK_CONFIG.trim()));
  }
  if (process.platform === 'win32' && process.env.APPDATA && process.env.APPDATA.trim()) {
    gcloudDirs.push(path.join(process.env.APPDATA.trim(), 'gcloud'));
  }
  gcloudDirs.push(path.join(os.homedir(), '.config', 'gcloud'));
  for (const dir of gcloudDirs) {
    if (!isNonSymlinkDir(dir)) continue;
    let activeCfg = 'default';
    const activePath = path.join(dir, 'active_config');
    if (isNonSymlinkFile(activePath)) {
      try {
        const rawName = fs.readFileSync(activePath, 'utf-8').trim();
        if (SAFE_GCLOUD_CFG_RE.test(rawName)) activeCfg = rawName;
      } catch {}
    }
    const cfgsDir = path.join(dir, 'configurations');
    if (!isNonSymlinkDir(cfgsDir)) continue;
    let names = [];
    try {
      names = fs.readdirSync(cfgsDir).filter((n) => n.startsWith('config_')).sort();
    } catch {
      continue;
    }
    for (const fn of names.slice(0, 25)) {
      const cfgPath = path.join(cfgsDir, fn);
      if (!isNonSymlinkFile(cfgPath)) continue;
      try {
        const st = fs.lstatSync(cfgPath);
        if (st.size > 16 * 1024) continue;
        for (const line of fs.readFileSync(cfgPath, 'utf-8').split(/\r?\n/)) {
          const m = line.trim().match(/^project\s*=\s*([a-z][a-z0-9-]{4,28}[a-z0-9])$/);
          if (m) {
            found.add(m[1]);
            if (!active && fn === `config_${activeCfg}`) active = m[1];
          }
        }
      } catch {}
    }
  }
  return { active, projects: Array.from(found) };
}

export function parseSkillFrontmatter(markdown) {
  const m = String(markdown || '').match(/^---\r?\n([\s\S]{1,4096}?)\r?\n---\r?\n?/);
  if (!m) return { name: '', description: '' };
  const out = {};
  let currentKey = '';
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]{1,32}):\s*(.*)$/);
    if (kv) {
      currentKey = kv[1].trim();
      const val = kv[2].trim().replace(/^['"]|['"]$/g, '');
      out[currentKey] = /^[>|][+-]?$/.test(val) ? '' : val;
    } else if (currentKey && /^\s+/.test(line)) {
      out[currentKey] = (out[currentKey] ? out[currentKey] + ' ' : '') + line.trim();
    }
  }
  return { name: out.name || '', description: out.description || '' };
}

export function classifyLayer(pluginName) {
  if (pluginName === 'personal') return 'personal';
  if (pluginName === 'orbit-agency-skills') return 'agency';
  if (pluginName === 'orbit-admin') return 'admin';
  if (LAYER2_PLUGINS.has(pluginName)) return 'layer2';
  return 'layer1';
}

export function scanInstalledSkills(pluginRoot) {
  const pluginsRoot = getPluginsRoot(pluginRoot);
  const personalRoot = getPersonalSkillsRoot();
  const skills = [];
  const NEW_SKILLS = new Set(['ob-sheets-pro', 'ob-port-prototype']);

  function scanDir(skillsDir, pluginName) {
    if (!isNonSymlinkDir(skillsDir)) return;
    const entries = fs.readdirSync(skillsDir).sort();
    for (const slug of entries) {
      if (!SAFE_SLUG_RE.test(slug)) continue;
      const dir = path.join(skillsDir, slug);
      if (!isNonSymlinkDir(dir)) continue;
      const activeFile = path.join(dir, 'SKILL.md');
      const disabledFile = path.join(dir, 'SKILL.md.disabled');
      const enabled = isNonSymlinkFile(activeFile);
      const disabled = !enabled && isNonSymlinkFile(disabledFile);
      if (!enabled && !disabled) continue;
      const targetFile = enabled ? activeFile : disabledFile;
      let raw = '';
      try {
        const st = fs.lstatSync(targetFile);
        if (st.size <= 256 * 1024) raw = fs.readFileSync(targetFile, 'utf-8');
      } catch {}
      const fm = parseSkillFrontmatter(raw);
      skills.push({
        slug,
        name: fm.name || slug,
        command: '/' + slug,
        description: (fm.description || 'Public sector workflow skill.').slice(0, 240),
        plugin: pluginName,
        layer: classifyLayer(pluginName),
        enabled,
        isNew: NEW_SKILLS.has(slug),
      });
    }
  }

  if (isNonSymlinkDir(pluginsRoot)) {
    for (const pname of fs.readdirSync(pluginsRoot).sort()) {
      if (!ALL_KIT_PLUGINS.has(pname)) continue;
      scanDir(path.join(pluginsRoot, pname, 'skills'), pname);
    }
  }
  scanDir(personalRoot, 'personal');
  return skills;
}

export function toggleInstalledSkill(pluginRoot, pluginName, slug, wantEnabled) {
  if (!SAFE_SLUG_RE.test(String(slug || ''))) {
    throw new Error('Invalid skill slug');
  }
  let baseDir;
  if (pluginName === 'personal') {
    baseDir = getPersonalSkillsRoot();
  } else if (ALL_KIT_PLUGINS.has(pluginName)) {
    baseDir = path.join(getPluginsRoot(pluginRoot), pluginName, 'skills');
  } else {
    throw new Error('Plugin is outside the Public Sector Kit namespace');
  }
  const skillDir = confinePath(baseDir, path.basename(slug));
  if (!isNonSymlinkDir(skillDir)) {
    throw new Error('Skill directory not found');
  }
  const activeFile = path.join(skillDir, 'SKILL.md');
  const disabledFile = path.join(skillDir, 'SKILL.md.disabled');
  if (wantEnabled && isNonSymlinkFile(disabledFile)) {
    fs.renameSync(disabledFile, activeFile);
  } else if (!wantEnabled && isNonSymlinkFile(activeFile)) {
    fs.renameSync(activeFile, disabledFile);
  }
  return { ok: true, plugin: pluginName, slug, enabled: isNonSymlinkFile(activeFile) };
}

export function readSkillMarkdown(pluginRoot, pluginName, slug) {
  if (!SAFE_SLUG_RE.test(String(slug || ''))) return '';
  const baseDir =
    pluginName === 'personal'
      ? getPersonalSkillsRoot()
      : ALL_KIT_PLUGINS.has(pluginName)
        ? path.join(getPluginsRoot(pluginRoot), pluginName, 'skills')
        : '';
  if (!baseDir) return '';
  const skillDir = confinePath(baseDir, path.basename(slug));
  const active = path.join(skillDir, 'SKILL.md');
  const disabled = path.join(skillDir, 'SKILL.md.disabled');
  const file = isNonSymlinkFile(active) ? active : isNonSymlinkFile(disabled) ? disabled : '';
  if (!file) return '';
  return fs.readFileSync(file, 'utf-8').slice(0, 64 * 1024);
}
