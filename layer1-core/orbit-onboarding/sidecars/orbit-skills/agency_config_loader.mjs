/**
 * Provenance: Created by Peter Fisher (github.com/peterfishergcp/agy_orbit-kit) | PF-ORBIT-KIT
 * Canonical Layer 3 Zero-Code Agency Configuration Loader (`agency_config_loader.mjs`)
 *
 * Precedence (highest wins):
 *   1. Explicit env override `ORBIT_AGENCY_CONFIG_PATH` (non-symlink regular file)
 *   2. OS MDM-managed read-only system path:
 *      - Windows: `C:\ProgramData\Google\Antigravity\agency-config.json`
 *      - macOS:   `/Library/Application Support/Google/Antigravity/agency-config.json`
 *      - Linux:   `/etc/antigravity/agency-config.json`
 *   3. User config file: `~/.gemini/config/agency-config.json`
 *   4. Built-in neutral public-sector defaults (Civic Navy / Gold / Rust)
 *
 * Security invariants:
 *   - Pure declarative data validation (strips unknown keys; zero executable prompts or scripts).
 *   - Refuses symlinks and files > 64 KB.
 *   - Enforces strict GCP Project ID regex and `#RRGGBB` hex tokens (prevents CSS injection).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
export const SA_EMAIL_RE = /^[a-z][a-z0-9-]{4,29}@[a-z][a-z0-9-]{4,29}\.iam\.gserviceaccount\.com$/;
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const ORG_ID_RE = /^[a-z][a-z0-9-]{1,48}$/;
export const DOMAIN_RE = /^[a-z0-9][a-z0-9.-]{1,120}\.[a-z]{2,24}$/i;
export const REGION_RE = /^[a-z]+-[a-z]+[0-9]+$/;
export const RELEASE_TAG_RE = /^orbit-v\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/;
export const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const TIMEZONE_RE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/;
export const OAUTH_CLIENT_ID_RE = /^[0-9]{6,20}-[a-z0-9-]{8,80}\.apps\.googleusercontent\.com$/;
export const WIF_PROVIDER_RE = /^(?:\/\/iam\.googleapis\.com\/)?locations\/[a-z0-9-]{2,32}\/workforcePools\/[a-z0-9-]{3,64}\/providers\/[a-z0-9-]{3,64}$/;
export const ALLOWED_VERTICAL_PACKS = new Set(['orbit-pack-gov', 'orbit-pack-higher-ed']);
export const ALLOWED_FRAMEWORKS = new Set([
  'FedRAMP-Moderate',
  'FedRAMP-High',
  'CJIS',
  'HIPAA',
  'FERPA',
  'IRS-1075',
  'StateRAMP',
  'SOC2',
]);
const MAX_CONFIG_BYTES = 64 * 1024;

export const DEFAULT_AGENCY_CONFIG = Object.freeze({
  schemaVersion: '1.0',
  org: Object.freeze({
    id: 'public-sector-default',
    displayName: 'Public Sector Agency',
    shortPrefix: 'Orbit',
    domain: 'agency.example.gov',
    timezone: 'America/New_York',
    supportContact: 'ai-helpdesk@agency.example.gov',
  }),
  brand: Object.freeze({
    primaryHex: '#053254',
    goldHex: '#D5A245',
    rustHex: '#C1452C',
    surfaceHex: '#F4F6F8',
    accentLabel: 'Civic Standard',
  }),
  gcp: Object.freeze({
    defaultProjectId: '',
    allowedProjects: Object.freeze([]),
    region: 'us-east4',
    accessMode: 'iap',
    authorizedPrincipal: 'group:antigravity-deployers@agency.example.gov',
    runtimeServiceAccount: 'orbitapp-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com',
    createServiceAccountIfMissing: false,
    complianceFrameworks: Object.freeze(['FedRAMP-Moderate']),
    oauthClientId: '',
    wifProvider: '',
  }),
  packs: Object.freeze({
    releaseTag: 'orbit-v1.5.2',
    upstreamRepo: 'peterfishergcp/agy_orbit-kit',
    releaseBaseUrl: '',
    verticalPacks: Object.freeze(['orbit-pack-gov']),
    adminEnabled: false,
    recommendedCompanionPlugins: Object.freeze(['google-cloud-developer']),
  }),
  bulletins: Object.freeze({
    enabled: true,
    cadence: 'MWF',
    feedUrl: '',
  }),
  skillSharing: Object.freeze({
    mode: 'local-export',
    requireAdminApproval: true,
    gitRepo: '',
    gitBranch: 'main',
    skillsPath: 'approved-skills',
    submissionUrl: '',
  }),
  enterpriseHub: Object.freeze({
    enabled: false,
    hubBaseUrl: '',
    callerServiceAccount: '',
    catalogMirrorUrl: '',
    groundingDatastores: Object.freeze([]),
  }),
  guardrails: Object.freeze({
    allow3pModels: false,
    monthlyCloudFloorUsd: 1500,
    perUserSoftCapUsd: 30,
    requireDryRunConfirm: true,
    spendCapStatusUrl: '',
  }),
});

function cleanStr(value, maxLen, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen) || fallback;
}

function isDisallowedPrivateHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h === '::' ||
    h === 'metadata' ||
    h === 'metadata.google.internal' ||
    h === 'metadata.goog' ||
    h.endsWith('.internal') ||
    h.endsWith('.local') ||
    h.endsWith('.localhost')
  ) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (h.includes(':') && (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('::ffff:'))) {
    return true;
  }
  return false;
}

function cleanHttpsUrl(raw, maxLen = 300) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, maxLen);
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function cleanPublicHttpsUrl(raw, maxLen = 300) {
  const safe = cleanHttpsUrl(raw, maxLen);
  if (!safe) return '';
  try {
    const u = new URL(safe);
    if (isDisallowedPrivateHost(u.hostname)) return '';
    return safe;
  } catch {
    return '';
  }
}

export function sanitizeAgencyConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const org = src.org && typeof src.org === 'object' ? src.org : {};
  const brand = src.brand && typeof src.brand === 'object' ? src.brand : {};
  const gcp = src.gcp && typeof src.gcp === 'object' ? src.gcp : {};
  const packs = src.packs && typeof src.packs === 'object' ? src.packs : {};
  const bulletins = src.bulletins && typeof src.bulletins === 'object' ? src.bulletins : {};
  const sharing = src.skillSharing && typeof src.skillSharing === 'object' ? src.skillSharing : {};
  const hub = src.enterpriseHub && typeof src.enterpriseHub === 'object' ? src.enterpriseHub : {};
  const guardrails = src.guardrails && typeof src.guardrails === 'object' ? src.guardrails : {};

  const rawDefaultProj = typeof gcp.defaultProjectId === 'string' ? gcp.defaultProjectId.trim() : '';
  const defaultProjectId = PROJECT_ID_RE.test(rawDefaultProj) ? rawDefaultProj : '';
  const allowedSet = new Set();
  if (defaultProjectId) allowedSet.add(defaultProjectId);
  if (Array.isArray(gcp.allowedProjects)) {
    for (const p of gcp.allowedProjects.slice(0, 25)) {
      if (typeof p === 'string' && PROJECT_ID_RE.test(p.trim())) {
        allowedSet.add(p.trim());
      }
    }
  }

  const verticalPacks = Array.isArray(packs.verticalPacks)
    ? Array.from(new Set(packs.verticalPacks.filter((p) => typeof p === 'string' && ALLOWED_VERTICAL_PACKS.has(p))))
    : [...DEFAULT_AGENCY_CONFIG.packs.verticalPacks];

  const complianceFrameworks = Array.isArray(gcp.complianceFrameworks)
    ? Array.from(new Set(gcp.complianceFrameworks.filter((f) => typeof f === 'string' && ALLOWED_FRAMEWORKS.has(f))))
    : [...DEFAULT_AGENCY_CONFIG.gcp.complianceFrameworks];

  const groundingDatastores = Array.isArray(hub.groundingDatastores)
    ? hub.groundingDatastores
        .slice(0, 15)
        .filter((d) => d && typeof d.id === 'string' && /^[a-z0-9][a-z0-9_-]{1,62}$/.test(d.id))
        .map((d) => ({
          id: d.id,
          label: cleanStr(d.label, 80, d.id),
        }))
    : [];

  const recommendedCompanionPlugins = Array.isArray(packs.recommendedCompanionPlugins)
    ? Array.from(
        new Set(
          packs.recommendedCompanionPlugins
            .slice(0, 10)
            .filter((p) => typeof p === 'string' && /^[a-z0-9][a-z0-9-]{1,62}$/.test(p))
        )
      )
    : [...DEFAULT_AGENCY_CONFIG.packs.recommendedCompanionPlugins];

  const hubBaseUrl = cleanHttpsUrl(hub.hubBaseUrl);
  const catalogMirrorUrl = cleanHttpsUrl(hub.catalogMirrorUrl);
  const rawCallerSa = typeof hub.callerServiceAccount === 'string' ? hub.callerServiceAccount.trim().toLowerCase() : '';
  const callerServiceAccount = SA_EMAIL_RE.test(rawCallerSa) ? rawCallerSa : '';
  const upstreamRepo =
    typeof packs.upstreamRepo === 'string' && GITHUB_REPO_RE.test(packs.upstreamRepo.trim())
      ? packs.upstreamRepo.trim()
      : '';
  const releaseBaseUrl = cleanHttpsUrl(packs.releaseBaseUrl);
  const floorNum = Number(guardrails.monthlyCloudFloorUsd);
  const softCapNum = Number(guardrails.perUserSoftCapUsd);

  return {
    schemaVersion: '1.0',
    org: {
      id: typeof org.id === 'string' && ORG_ID_RE.test(org.id.trim()) ? org.id.trim() : DEFAULT_AGENCY_CONFIG.org.id,
      displayName: cleanStr(org.displayName, 80, DEFAULT_AGENCY_CONFIG.org.displayName),
      shortPrefix: cleanStr(org.shortPrefix, 16, DEFAULT_AGENCY_CONFIG.org.shortPrefix),
      domain:
        typeof org.domain === 'string' && DOMAIN_RE.test(org.domain.trim())
          ? org.domain.trim().toLowerCase()
          : DEFAULT_AGENCY_CONFIG.org.domain,
      timezone:
        typeof org.timezone === 'string' && TIMEZONE_RE.test(org.timezone.trim())
          ? org.timezone.trim()
          : DEFAULT_AGENCY_CONFIG.org.timezone,
      supportContact: cleanStr(org.supportContact, 120, DEFAULT_AGENCY_CONFIG.org.supportContact),
    },
    brand: {
      primaryHex:
        typeof brand.primaryHex === 'string' && HEX_COLOR_RE.test(brand.primaryHex.trim())
          ? brand.primaryHex.trim()
          : DEFAULT_AGENCY_CONFIG.brand.primaryHex,
      goldHex:
        typeof brand.goldHex === 'string' && HEX_COLOR_RE.test(brand.goldHex.trim())
          ? brand.goldHex.trim()
          : DEFAULT_AGENCY_CONFIG.brand.goldHex,
      rustHex:
        typeof brand.rustHex === 'string' && HEX_COLOR_RE.test(brand.rustHex.trim())
          ? brand.rustHex.trim()
          : DEFAULT_AGENCY_CONFIG.brand.rustHex,
      surfaceHex:
        typeof brand.surfaceHex === 'string' && HEX_COLOR_RE.test(brand.surfaceHex.trim())
          ? brand.surfaceHex.trim()
          : DEFAULT_AGENCY_CONFIG.brand.surfaceHex,
      accentLabel: cleanStr(brand.accentLabel, 40, DEFAULT_AGENCY_CONFIG.brand.accentLabel),
    },
    gcp: {
      defaultProjectId,
      allowedProjects: Array.from(allowedSet),
      region:
        typeof gcp.region === 'string' && REGION_RE.test(gcp.region.trim())
          ? gcp.region.trim()
          : DEFAULT_AGENCY_CONFIG.gcp.region,
      accessMode: gcp.accessMode === 'internal-only' ? 'internal-only' : 'iap',
      authorizedPrincipal: cleanStr(gcp.authorizedPrincipal, 160, DEFAULT_AGENCY_CONFIG.gcp.authorizedPrincipal),
      runtimeServiceAccount: cleanStr(gcp.runtimeServiceAccount, 160, DEFAULT_AGENCY_CONFIG.gcp.runtimeServiceAccount),
      createServiceAccountIfMissing: false, // Hardcoded least-privilege default: IT pre-provisions the runtime SA
      complianceFrameworks: complianceFrameworks.length > 0 ? complianceFrameworks : ['FedRAMP-Moderate'],
      oauthClientId:
        typeof gcp.oauthClientId === 'string' && OAUTH_CLIENT_ID_RE.test(gcp.oauthClientId.trim())
          ? gcp.oauthClientId.trim()
          : '',
      wifProvider:
        typeof gcp.wifProvider === 'string' && WIF_PROVIDER_RE.test(gcp.wifProvider.trim())
          ? gcp.wifProvider.trim()
          : '',
    },
    packs: {
      releaseTag:
        typeof packs.releaseTag === 'string' && RELEASE_TAG_RE.test(packs.releaseTag.trim())
          ? packs.releaseTag.trim()
          : DEFAULT_AGENCY_CONFIG.packs.releaseTag,
      upstreamRepo,
      releaseBaseUrl,
      verticalPacks,
      adminEnabled: Boolean(packs.adminEnabled),
      recommendedCompanionPlugins,
    },
    bulletins: {
      enabled: bulletins.enabled !== false,
      cadence: ['MWF', 'WEEKLY', 'MANUAL'].includes(bulletins.cadence) ? bulletins.cadence : 'MWF',
      feedUrl: cleanHttpsUrl(bulletins.feedUrl),
    },
    skillSharing: {
      mode: ['local-export', 'git-repo', 'tier-b-hub'].includes(sharing.mode) ? sharing.mode : 'local-export',
      requireAdminApproval: true, // Always enforced: shared skills route through admin review before broad rollout
      gitRepo:
        typeof sharing.gitRepo === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(sharing.gitRepo.trim())
          ? sharing.gitRepo.trim()
          : '',
      gitBranch:
        typeof sharing.gitBranch === 'string' &&
        /^[A-Za-z0-9._/-]{1,64}$/.test(sharing.gitBranch.trim()) &&
        !sharing.gitBranch.includes('..')
          ? sharing.gitBranch.trim()
          : 'main',
      skillsPath:
        typeof sharing.skillsPath === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9/_-]{0,64}$/.test(sharing.skillsPath.trim()) &&
        !sharing.skillsPath.includes('..')
          ? sharing.skillsPath.trim()
          : 'approved-skills',
      submissionUrl: cleanHttpsUrl(sharing.submissionUrl),
    },
    enterpriseHub: {
      enabled: Boolean(hub.enabled && hubBaseUrl),
      hubBaseUrl,
      callerServiceAccount,
      catalogMirrorUrl,
      groundingDatastores,
    },
    guardrails: {
      allow3pModels: Boolean(guardrails.allow3pModels),
      monthlyCloudFloorUsd:
        Number.isFinite(floorNum) && floorNum >= 0 && floorNum <= 10000000
          ? floorNum
          : DEFAULT_AGENCY_CONFIG.guardrails.monthlyCloudFloorUsd,
      perUserSoftCapUsd:
        Number.isFinite(softCapNum) && softCapNum >= 1 && softCapNum <= 10000
          ? softCapNum
          : DEFAULT_AGENCY_CONFIG.guardrails.perUserSoftCapUsd,
      requireDryRunConfirm: guardrails.requireDryRunConfirm !== false,
      spendCapStatusUrl: cleanPublicHttpsUrl(guardrails.spendCapStatusUrl),
    },
  };
}

export function getManagedSystemConfigPath(platform = process.platform) {
  if (platform === 'win32') {
    const programData = process.env.ProgramData || 'C:\\ProgramData';
    return path.join(programData, 'Google', 'Antigravity', 'agency-config.json');
  }
  if (platform === 'darwin') {
    return '/Library/Application Support/Google/Antigravity/agency-config.json';
  }
  return '/etc/antigravity/agency-config.json';
}

function readRegularJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_CONFIG_BYTES) return null;
    const raw = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== '1.0') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function loadAgencyConfig({ configDir = path.join(os.homedir(), '.gemini', 'config') } = {}) {
  const candidates = [];
  if (process.env.ORBIT_AGENCY_CONFIG_PATH && process.env.ORBIT_AGENCY_CONFIG_PATH.trim()) {
    candidates.push({ source: 'env', filePath: path.resolve(process.env.ORBIT_AGENCY_CONFIG_PATH.trim()), managed: true });
  }
  candidates.push({ source: 'mdm-system', filePath: getManagedSystemConfigPath(), managed: true });
  candidates.push({ source: 'user-config', filePath: path.join(configDir, 'agency-config.json'), managed: false });

  for (const c of candidates) {
    const parsed = readRegularJsonSafe(c.filePath);
    if (parsed) {
      return {
        config: sanitizeAgencyConfig(parsed),
        source: c.source,
        sourcePath: c.filePath,
        managed: c.managed,
      };
    }
  }
  return {
    config: sanitizeAgencyConfig(DEFAULT_AGENCY_CONFIG),
    source: 'default',
    sourcePath: '',
    managed: false,
  };
}

export function saveUserAgencyConfig(rawConfig, { configDir = path.join(os.homedir(), '.gemini', 'config') } = {}) {
  const sanitized = sanitizeAgencyConfig(rawConfig);
  const resolvedDir = path.resolve(configDir);
  fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  const target = path.resolve(resolvedDir, 'agency-config.json');
  if (!target.startsWith(resolvedDir + path.sep)) {
    throw new Error('Refusing unsafe agency-config.json target path');
  }
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
    throw new Error('Refusing to overwrite symlinked agency-config.json');
  }
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(sanitized, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, target);
  return { config: sanitized, path: target };
}
