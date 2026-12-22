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
  schemaVersion: "1.0",
  updatedAt: "2026-12-18T17:30:00Z",
  cadence: "MWF",
  activeId: "2026-12-14-mon-slides",
  items: Object.freeze([
    Object.freeze({
          "id": "2026-12-14-mon-slides",
          "daySlot": "MON",
          "publishDate": "2026-12-14",
          "category": "skill-drop",
          "badge": "Monday Skill Drop · /ob-slides",
          "title": "Build 16:9 Executive Decks & Speaker Notes",
          "summary": "Turn memos or notes into branded 16:9 slide decks with speaker notes, keyboard navigation, and 1-click Print-to-PDF or HTML export. Works offline in the Side Pane.",
          "ctaLabel": "Try /ob-slides →",
          "localSkillId": "ob-slides"
    }),
    Object.freeze({
          "id": "2026-12-16-wed-learn",
          "daySlot": "WED",
          "publishDate": "2026-12-16",
          "category": "slash-command",
          "badge": "Wednesday Tip · /learn",
          "title": "Save Corrections Permanently With /learn",
          "summary": "Built into Antigravity Desktop with no install required. After correcting formatting or a workflow step, run /learn to propose a reusable rule or skill so you never repeat yourself.",
          "ctaLabel": "Try /learn →",
          "slashCommand": "/learn",
          "docsUrl": "https://antigravity.google/docs/slash-commands/"
    }),
    Object.freeze({
          "id": "2026-12-18-fri-budget-audit",
          "daySlot": "FRI",
          "publishDate": "2026-12-18",
          "category": "workflow-recipe",
          "badge": "Friday Recipe · Budget & Audit",
          "title": "Chain Sheets, Audit & Memo in One Pass",
          "summary": "Combine /ob-sheets-pro, /ob-expense-auditor, and /ob-doc-design to audit a workbook, flag compliance exceptions, and output a 1-page CFO decision memo.",
          "ctaLabel": "Try /ob-sheets-pro →",
          "localSkillId": "ob-sheets-pro"
    }),
    Object.freeze({
          "id": "2026-12-21-mon-doc-design",
          "daySlot": "MON",
          "publishDate": "2026-12-21",
          "category": "skill-drop",
          "badge": "Monday Skill Drop · /ob-doc-design",
          "title": "Build Print-Ready 1-Page Memos & Flyers",
          "summary": "Draft BLUF executive decision memos, stakeholder flyers, and public notices styled in your agency palette - rendered visually in the Side Pane with 1-click PDF export.",
          "ctaLabel": "Try /ob-doc-design →",
          "localSkillId": "ob-doc-design"
    }),
    Object.freeze({
          "id": "2026-12-23-wed-weekly-impact",
          "daySlot": "WED",
          "publishDate": "2026-12-23",
          "category": "workflow-recipe",
          "badge": "Wednesday Recipe · Year-End Impact",
          "title": "Capture Your Year-End Impact Ledger Before OOO",
          "summary": "Roll up completed action items and initiative milestones from your workspace memory into a 3-altitude summary for 1:1s, QBRs, and annual reviews before the holiday break.",
          "ctaLabel": "Try /ob-weekly-impact →",
          "localSkillId": "ob-weekly-impact"
    }),
    Object.freeze({
          "id": "2026-12-25-fri-btw",
          "daySlot": "FRI",
          "publishDate": "2026-12-25",
          "category": "slash-command",
          "badge": "Holiday Tip · /btw",
          "title": "Ask Side Questions Without Losing Focus",
          "summary": "Built into Antigravity Desktop with no install required. Prefix a quick tangent with /btw to get a read-only answer without interrupting your main task or cluttering context.",
          "ctaLabel": "Try /btw →",
          "slashCommand": "/btw",
          "docsUrl": "https://antigravity.google/docs/slash-commands/"
    }),
    Object.freeze({
          "id": "2026-12-28-mon-daily-brief",
          "daySlot": "MON",
          "publishDate": "2026-12-28",
          "category": "skill-drop",
          "badge": "Monday Skill Drop · /ob-daily-brief",
          "title": "Start 2027 With a 60-Second Morning Brief",
          "summary": "Combine P0/P1 action items, active initiative milestones, and overdue stakeholder check-ins into one crisp morning kickoff brief before your first meeting.",
          "ctaLabel": "Try /ob-daily-brief →",
          "localSkillId": "ob-daily-brief"
    }),
    Object.freeze({
          "id": "2026-12-30-wed-compact",
          "daySlot": "WED",
          "publishDate": "2026-12-30",
          "category": "slash-command",
          "badge": "Wednesday Tip · /compact",
          "title": "Trim Long Threads & Save Quota With /compact",
          "summary": "Built into Antigravity Desktop. Summarize long conversations into a clean checkpoint to free up context window space and cut per-turn token burn.",
          "ctaLabel": "Try /compact →",
          "slashCommand": "/compact",
          "docsUrl": "https://antigravity.google/docs/slash-commands/"
    }),
    Object.freeze({
          "id": "2027-01-01-fri-orchestrator",
          "daySlot": "FRI",
          "publishDate": "2027-01-01",
          "category": "setup-tip",
          "badge": "Friday Enablement · Orchestrator",
          "title": "Plan Once, Execute Fast With Gemini Helium + Orchestrator",
          "summary": "Pair a customizable frontier Planner (Gemini Neon, Carbon, or Argon) with Gemini Helium as Orchestrator's default Executor for up to 2x faster turns and >40% fewer output tokens.",
          "ctaLabel": "Try /ob-orchestrator-guide →",
          "localSkillId": "ob-orchestrator-guide"
    }),
    Object.freeze({
          "id": "2027-01-04-mon-break-down-meeting",
          "daySlot": "MON",
          "publishDate": "2027-01-04",
          "category": "skill-drop",
          "badge": "Monday Skill Drop · /ob-break-down-meeting",
          "title": "Turn Recordings & Notes Into Action Briefs",
          "summary": "Break down Calendar meetings, Meet recordings, Gemini Notes, or transcripts into a plain-English TL;DR, timestamped themes, external-safe splits, and owner action tables.",
          "ctaLabel": "Try /ob-break-down-meeting →",
          "localSkillId": "ob-break-down-meeting"
    }),
    Object.freeze({
          "id": "2027-01-06-wed-plan",
          "daySlot": "WED",
          "publishDate": "2027-01-06",
          "category": "slash-command",
          "badge": "Wednesday Tip · /plan",
          "title": "Map Out Complex Tasks Before Running With /plan",
          "summary": "Built into Antigravity Desktop with no install required. Start multi-step deliverables with /plan so you can review steps and assumptions before any edits or runs happen.",
          "ctaLabel": "Try /plan →",
          "slashCommand": "/plan",
          "docsUrl": "https://antigravity.google/docs/slash-commands/"
    }),
    Object.freeze({
          "id": "2027-01-08-fri-dashboard",
          "daySlot": "FRI",
          "publishDate": "2027-01-08",
          "category": "workflow-recipe",
          "badge": "Friday Recipe · /ob-dashboard",
          "title": "Build Serverless Executive KPI Dashboards",
          "summary": "Generate interactive branded KPI dashboards that render visually inside Orbit Preview with 1-click Chrome/Edge standalone HTML download and zero local servers.",
          "ctaLabel": "Try /ob-dashboard →",
          "localSkillId": "ob-dashboard"
    }),
    Object.freeze({
          "id": "2027-01-11-mon-foia-expert",
          "daySlot": "MON",
          "publishDate": "2027-01-11",
          "category": "skill-drop",
          "badge": "Monday Skill Drop · /ob-foia-expert",
          "title": "Draft Compliant FOIA Queries & Vaughn Indexes",
          "summary": "Formulate multi-corpus Vault and Purview discovery queries and review statutory segregability redactions under Federal and State Public Records Acts with a 4-part Vaughn Index.",
          "ctaLabel": "Try /ob-foia-expert →",
          "localSkillId": "ob-foia-expert"
    }),
    Object.freeze({
          "id": "2027-01-13-wed-grill-me",
          "daySlot": "WED",
          "publishDate": "2027-01-13",
          "category": "slash-command",
          "badge": "Wednesday Tip · /grill-me",
          "title": "Pressure-Test Designs & Memos With /grill-me",
          "summary": "Built into Antigravity Desktop. Run /grill-me before sending a high-stakes memo or architecture proposal to surface hidden gaps one focused question at a time.",
          "ctaLabel": "Try /grill-me →",
          "slashCommand": "/grill-me",
          "docsUrl": "https://antigravity.google/docs/slash-commands/"
    }),
    Object.freeze({
          "id": "2027-01-15-fri-token-usage",
          "daySlot": "FRI",
          "publishDate": "2027-01-15",
          "category": "setup-tip",
          "badge": "Friday Enablement · /ob-token-usage",
          "title": "Inspect Token Burn & Save Weekly Quota",
          "summary": "Scan your local 5-hour, 7-day, and all-time token consumption, render an interactive Side Pane breakdown, and get concrete /compact and Orchestrator recommendations.",
          "ctaLabel": "Try /ob-token-usage →",
          "localSkillId": "ob-token-usage"
    }),
    Object.freeze({
          "id": "2027-01-18-mon-procurement",
          "daySlot": "MON",
          "publishDate": "2027-01-18",
          "category": "skill-drop",
          "badge": "Monday Skill Drop · /ob-legal-procurement",
          "title": "Score Vendor Contracts & SOWs With a 1:3:9 Matrix",
          "summary": "Review SaaS/AI agreements, SOWs, and RFPs against public-sector guardrails (sovereign immunity, non-appropriation, public records openness, and AI training opt-outs).",
          "ctaLabel": "Try /ob-legal-procurement →",
          "localSkillId": "ob-legal-procurement"
    }),
    Object.freeze({
          "id": "2027-01-20-wed-automation",
          "daySlot": "WED",
          "publishDate": "2027-01-20",
          "category": "slash-command",
          "badge": "Wednesday Tip · /automation",
          "title": "Schedule Recurring Briefings With /automation",
          "summary": "Built into Antigravity Desktop. Set up an opt-in recurring schedule (like a Monday morning brief or Friday closeout summary) that stays under your local control.",
          "ctaLabel": "Try /automation →",
          "slashCommand": "/automation",
          "docsUrl": "https://antigravity.google/docs/slash-commands/"
    }),
    Object.freeze({
          "id": "2027-01-22-fri-deep-research",
          "daySlot": "FRI",
          "publishDate": "2027-01-22",
          "category": "workflow-recipe",
          "badge": "Friday Recipe · /ob-deep-research",
          "title": "Run Parallel Multi-Agent Research With Citations",
          "summary": "Fan out parallel subagents to survey regulations, compare agency benchmarks, and synthesize an executive-ready cited report in minutes.",
          "ctaLabel": "Try /ob-deep-research →",
          "localSkillId": "ob-deep-research"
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
