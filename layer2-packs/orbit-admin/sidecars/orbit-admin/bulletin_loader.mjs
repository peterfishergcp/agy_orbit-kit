/**
 * Display-Only M-W-F Enablement Bulletin Loader (`bulletin_loader.mjs`)
 *
 * Security contract:
 *   - Strips every property outside the strict display-only allowlist.
 *   - Remote feeds can NEVER supply executable prompt strings (`actionPrompt`, `ctaPrompt`, etc.).
 *   - `localSkillId` must match `/^ob-[a-z0-9-]{2,48}$/` and resolves strictly to the
 *     locally installed skill's bundled starter prompt inside the client.
 *   - `slashCommand` is restricted to a hardcoded allowlist of built-in Antigravity Desktop commands.
 *   - `docsUrl` is restricted to HTTPS official Google documentation prefixes.
 *   - Falls back cleanly to the bundled offline M-W-F schedule whenever offline or invalid.
 */

import fs from 'node:fs';
import { httpsGetBuffer } from './tls_ca.mjs';

const ID_RE = /^[a-z0-9._-]{3,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SKILL_ID_RE = /^ob-[a-z0-9-]{2,48}$/;
const ALLOWED_DAYS = new Set(['MON', 'WED', 'FRI']);
const ALLOWED_CATEGORIES = new Set(['skill-drop', 'slash-command', 'setup-tip', 'workflow-recipe', 'admin-notice']);
export const ALLOWED_SLASH_COMMANDS = new Set([
  '/grill-me',
  '/plan',
  '/learn',
  '/btw',
  '/compact',
  '/automation',
  '/generative_ui',
  '/review-agent',
]);
const ALLOWED_DOC_HOSTS = new Set([
  'antigravity.google',
  'cloud.google.com',
  'docs.cloud.google.com',
  'ai.google.dev',
]);

export const BUNDLED_MWF_BULLETIN = Object.freeze({
  schemaVersion: '1.0',
  updatedAt: '2026-12-07T13:00:00Z',
  cadence: 'MWF',
  activeId: '2026-12-07-mon-sheets-pro',
  items: Object.freeze([
    Object.freeze({
      id: '2026-12-07-mon-sheets-pro',
      daySlot: 'MON',
      publishDate: '2026-12-07',
      category: 'skill-drop',
      badge: 'Monday Skill Drop · /ob-sheets-pro',
      title: 'Audit Spreadsheets & Build 4-Tab Budgets',
      summary:
        'Check .xlsx, CSV, and Google Sheets files for broken formulas, hardcoded overrides, and double-counting, then output a 4-tab budget and variance workbook. Pair with /grill-me for guided setup.',
      ctaLabel: 'Try /ob-sheets-pro \u2192',
      localSkillId: 'ob-sheets-pro',
    }),
    Object.freeze({
      id: '2026-12-09-wed-grill-me',
      daySlot: 'WED',
      publishDate: '2026-12-09',
      category: 'slash-command',
      badge: 'Wednesday Tip · /grill-me',
      title: 'Get Better First Drafts With /grill-me',
      summary:
        'Built right into Antigravity Desktop with no install required. Start complex requests with /grill-me (or /plan /grill-me) to answer one quick question at a time before output is generated.',
      ctaLabel: 'Try /grill-me \u2192',
      slashCommand: '/grill-me',
      docsUrl: 'https://antigravity.google/docs/slash-commands/',
    }),
    Object.freeze({
      id: '2026-12-11-fri-gcloud-cli',
      daySlot: 'FRI',
      publishDate: '2026-12-11',
      category: 'setup-tip',
      badge: 'Friday Enablement · gcloud CLI',
      title: 'Install & Verify the Google Cloud CLI',
      summary:
        'Ready to move from local Stage 1 previews to your agency IAP-protected Cloud Run sandbox? Follow our /ob-connect-cloud checklist or the official Google Cloud CLI installer guide.',
      ctaLabel: 'Open gcloud Guide \u2197',
      localSkillId: 'ob-connect-cloud',
      docsUrl: 'https://cloud.google.com/sdk/docs/install',
    }),
  ]),
});

function cleanText(val, maxLen) {
  if (typeof val !== 'string') return '';
  return val.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

export function sanitizeDocsUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim().slice(0, 260);
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    const host = u.hostname.toLowerCase();
    if (ALLOWED_DOC_HOSTS.has(host)) return u.toString();
    if (host === 'github.com' && (u.pathname.startsWith('/google/') || u.pathname.startsWith('/google-gemini/'))) {
      return u.toString();
    }
    return '';
  } catch {
    return '';
  }
}

export function sanitizeBulletinItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' && ID_RE.test(raw.id.trim()) ? raw.id.trim() : '';
  const daySlot = typeof raw.daySlot === 'string' && ALLOWED_DAYS.has(raw.daySlot) ? raw.daySlot : '';
  const publishDate = typeof raw.publishDate === 'string' && DATE_RE.test(raw.publishDate) ? raw.publishDate : '';
  const category = typeof raw.category === 'string' && ALLOWED_CATEGORIES.has(raw.category) ? raw.category : '';
  const badge = cleanText(raw.badge, 48);
  const title = cleanText(raw.title, 96);
  const summary = cleanText(raw.summary, 260);
  const ctaLabel = cleanText(raw.ctaLabel, 40);
  if (!id || !daySlot || !publishDate || !category || badge.length < 2 || title.length < 3 || summary.length < 10 || ctaLabel.length < 2) {
    return null;
  }
  const clean = { id, daySlot, publishDate, category, badge, title, summary, ctaLabel };
  if (typeof raw.localSkillId === 'string' && SKILL_ID_RE.test(raw.localSkillId.trim())) {
    clean.localSkillId = raw.localSkillId.trim();
  }
  if (typeof raw.slashCommand === 'string' && ALLOWED_SLASH_COMMANDS.has(raw.slashCommand.trim())) {
    clean.slashCommand = raw.slashCommand.trim();
  }
  const safeUrl = sanitizeDocsUrl(raw.docsUrl);
  if (safeUrl) clean.docsUrl = safeUrl;
  return clean;
}

export function sanitizeBulletinFeed(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schemaVersion !== '1.0') {
    return null;
  }
  if (!Array.isArray(raw.items)) return null;
  const seen = new Set();
  const items = [];
  for (const entry of raw.items.slice(0, 24)) {
    const clean = sanitizeBulletinItem(entry);
    if (clean && !seen.has(clean.id)) {
      seen.add(clean.id);
      items.push(clean);
    }
  }
  if (items.length === 0) return null;
  const rawActive = typeof raw.activeId === 'string' && seen.has(raw.activeId) ? raw.activeId : items[0].id;
  return {
    schemaVersion: '1.0',
    updatedAt: cleanText(raw.updatedAt, 40) || new Date().toISOString(),
    cadence: raw.cadence === 'WEEKLY' ? 'WEEKLY' : 'MWF',
    activeId: rawActive,
    items,
  };
}

export function loadLocalBulletinFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return BUNDLED_MWF_BULLETIN;
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 128 * 1024) return BUNDLED_MWF_BULLETIN;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, ''));
    return sanitizeBulletinFeed(parsed) || BUNDLED_MWF_BULLETIN;
  } catch {
    return BUNDLED_MWF_BULLETIN;
  }
}

export async function fetchDisplayOnlyBulletin(feedUrl, { allowedHosts = null, fallbackPath = '' } = {}) {
  const fallback = loadLocalBulletinFile(fallbackPath);
  if (!feedUrl || typeof feedUrl !== 'string') {
    return { feed: fallback, source: 'bundled' };
  }
  try {
    const buf = await httpsGetBuffer(feedUrl, { allowedHosts, maxBytes: 128 * 1024, timeoutMs: 8000 });
    const parsed = JSON.parse(buf.toString('utf-8').replace(/^\uFEFF/, ''));
    const clean = sanitizeBulletinFeed(parsed);
    if (!clean) return { feed: fallback, source: 'bundled-fallback-invalid' };
    return { feed: clean, source: 'remote-verified-display-only' };
  } catch {
    return { feed: fallback, source: 'bundled-fallback-offline' };
  }
}
