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
  updatedAt: '2026-12-14T13:00:00Z',
  cadence: 'MWF',
  activeId: '2026-12-14-mon-slides',
  items: Object.freeze([
    Object.freeze({
      id: '2026-12-14-mon-slides',
      daySlot: 'MON',
      publishDate: '2026-12-14',
      category: 'skill-drop',
      badge: 'Monday Skill Drop · /ob-slides',
      title: 'Build 16:9 Executive Decks & Speaker Notes',
      summary:
        'Turn memos or notes into branded 16:9 slide decks with speaker notes, keyboard navigation, and 1-click Print-to-PDF or HTML export. Works offline in the Side Pane.',
      ctaLabel: 'Try /ob-slides \u2192',
      localSkillId: 'ob-slides',
    }),
    Object.freeze({
      id: '2026-12-16-wed-learn',
      daySlot: 'WED',
      publishDate: '2026-12-16',
      category: 'slash-command',
      badge: 'Wednesday Tip · /learn',
      title: 'Save Corrections Permanently With /learn',
      summary:
        'Built into Antigravity Desktop with no install required. After correcting formatting or a workflow step, run /learn to propose a reusable rule or skill so you never repeat yourself.',
      ctaLabel: 'Try /learn \u2192',
      slashCommand: '/learn',
      docsUrl: 'https://antigravity.google/docs/slash-commands/',
    }),
    Object.freeze({
      id: '2026-12-18-fri-budget-audit',
      daySlot: 'FRI',
      publishDate: '2026-12-18',
      category: 'workflow-recipe',
      badge: 'Friday Recipe · Budget & Audit',
      title: 'Chain Sheets, Audit & Memo in One Pass',
      summary:
        'Combine /ob-sheets-pro, /ob-expense-auditor, and /ob-doc-design to audit a workbook, flag compliance exceptions, and output a 1-page CFO decision memo.',
      ctaLabel: 'Try /ob-sheets-pro \u2192',
      localSkillId: 'ob-sheets-pro',
    }),
    Object.freeze({
      id: '2026-12-21-mon-doc-design',
      daySlot: 'MON',
      publishDate: '2026-12-21',
      category: 'skill-drop',
      badge: 'Monday Skill Drop · /ob-doc-design',
      title: 'Build Print-Ready 1-Page Memos & Flyers',
      summary:
        'Draft BLUF executive decision memos, stakeholder flyers, and public notices styled in your agency palette - rendered visually in the Side Pane with 1-click PDF export.',
      ctaLabel: 'Try /ob-doc-design \u2192',
      localSkillId: 'ob-doc-design',
    }),
    Object.freeze({
      id: '2026-12-23-wed-btw',
      daySlot: 'WED',
      publishDate: '2026-12-23',
      category: 'slash-command',
      badge: 'Wednesday Tip · /btw',
      title: 'Ask Side Questions Without Losing Focus',
      summary:
        'Built into Antigravity Desktop with no install required. Prefix a quick tangent with /btw to get a read-only answer without interrupting your main task or cluttering context.',
      ctaLabel: 'Try /btw \u2192',
      slashCommand: '/btw',
      docsUrl: 'https://antigravity.google/docs/slash-commands/',
    }),
    Object.freeze({
      id: '2026-12-25-fri-weekly-impact',
      daySlot: 'FRI',
      publishDate: '2026-12-25',
      category: 'workflow-recipe',
      badge: 'Friday Recipe · Year-End Impact',
      title: 'Capture Your Year-End Impact Ledger',
      summary:
        'Roll up completed action items and initiative milestones from your workspace memory into a 3-altitude summary for 1:1s, QBRs, and annual reviews.',
      ctaLabel: 'Try /ob-weekly-impact \u2192',
      localSkillId: 'ob-weekly-impact',
    }),
    Object.freeze({
      id: '2026-12-28-mon-daily-brief',
      daySlot: 'MON',
      publishDate: '2026-12-28',
      category: 'skill-drop',
      badge: 'Monday Skill Drop · /ob-daily-brief',
      title: 'Start 2027 With a 60-Second Morning Brief',
      summary:
        'Combine P0/P1 action items, active initiative milestones, and overdue stakeholder check-ins into one crisp morning kickoff brief before your first meeting.',
      ctaLabel: 'Try /ob-daily-brief \u2192',
      localSkillId: 'ob-daily-brief',
    }),
    Object.freeze({
      id: '2026-12-30-wed-compact',
      daySlot: 'WED',
      publishDate: '2026-12-30',
      category: 'slash-command',
      badge: 'Wednesday Tip · /compact',
      title: 'Trim Long Threads & Save Quota With /compact',
      summary:
        'Built into Antigravity Desktop. Summarize long conversations into a clean checkpoint to free up context window space and cut per-turn token burn.',
      ctaLabel: 'Try /compact \u2192',
      slashCommand: '/compact',
      docsUrl: 'https://antigravity.google/docs/slash-commands/',
    }),
    Object.freeze({
      id: '2027-01-01-fri-orchestrator',
      daySlot: 'FRI',
      publishDate: '2027-01-01',
      category: 'setup-tip',
      badge: 'Friday Enablement · Orchestrator',
      title: 'Plan Once, Execute Fast With Orchestrator',
      summary:
        'Learn when to pair a frontier Gemini 4 Planner with fast Gemini 4 Hydrogen execution for quicker turnaround and lower quota burn on complex tasks.',
      ctaLabel: 'Try /ob-orchestrator-guide \u2192',
      localSkillId: 'ob-orchestrator-guide',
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
