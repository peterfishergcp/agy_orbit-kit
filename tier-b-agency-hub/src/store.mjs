/**
 * Pluggable Persistence Store (`store.mjs`)
 *
 * - `file` backend (default for local dev & self-contained verification): stores JSON state
 *   strictly under an isolated `dataDir` with `path.basename` + `path.resolve` confinement,
 *   symlink refusal, and atomic temp-file renames (mode 0600).
 * - `gcp` backend (Zone 2 Cloud Run): uses keyless Compute Metadata Server OAuth access token
 *   over HTTPS TLS 1.2+ to persist state documents in Firestore and immutable SHA-256-addressed
 *   `SKILL.md` blobs in Cloud Storage (GCS). Zero service-account JSON keys.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';

const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{2,64}$/;

const DEFAULT_BULLETINS = {
  "schemaVersion": "1.0",
  "updatedAt": "2026-12-18T17:30:00Z",
  "cadence": "MWF",
  "activeId": "2026-12-14-mon-slides",
  "items": [
    {
      "id": "2026-12-14-mon-slides",
      "daySlot": "MON",
      "publishDate": "2026-12-14",
      "category": "skill-drop",
      "badge": "Monday Skill Drop · /ob-slides",
      "title": "Build 16:9 Executive Decks & Speaker Notes",
      "summary": "Turn memos or notes into branded 16:9 slide decks with speaker notes, keyboard navigation, and 1-click Print-to-PDF or HTML export. Works offline in the Side Pane.",
      "ctaLabel": "Try /ob-slides →",
      "localSkillId": "ob-slides"
    },
    {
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
    },
    {
      "id": "2026-12-18-fri-budget-audit",
      "daySlot": "FRI",
      "publishDate": "2026-12-18",
      "category": "workflow-recipe",
      "badge": "Friday Recipe · Budget & Audit",
      "title": "Chain Sheets, Audit & Memo in One Pass",
      "summary": "Combine /ob-sheets-pro, /ob-expense-auditor, and /ob-doc-design to audit a workbook, flag compliance exceptions, and output a 1-page CFO decision memo.",
      "ctaLabel": "Try /ob-sheets-pro →",
      "localSkillId": "ob-sheets-pro"
    },
    {
      "id": "2026-12-21-mon-doc-design",
      "daySlot": "MON",
      "publishDate": "2026-12-21",
      "category": "skill-drop",
      "badge": "Monday Skill Drop · /ob-doc-design",
      "title": "Build Print-Ready 1-Page Memos & Flyers",
      "summary": "Draft BLUF executive decision memos, stakeholder flyers, and public notices styled in your agency palette - rendered visually in the Side Pane with 1-click PDF export.",
      "ctaLabel": "Try /ob-doc-design →",
      "localSkillId": "ob-doc-design"
    },
    {
      "id": "2026-12-23-wed-weekly-impact",
      "daySlot": "WED",
      "publishDate": "2026-12-23",
      "category": "workflow-recipe",
      "badge": "Wednesday Recipe · Year-End Impact",
      "title": "Capture Your Year-End Impact Ledger Before OOO",
      "summary": "Roll up completed action items and initiative milestones from your workspace memory into a 3-altitude summary for 1:1s, QBRs, and annual reviews before the holiday break.",
      "ctaLabel": "Try /ob-weekly-impact →",
      "localSkillId": "ob-weekly-impact"
    },
    {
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
    },
    {
      "id": "2026-12-28-mon-daily-brief",
      "daySlot": "MON",
      "publishDate": "2026-12-28",
      "category": "skill-drop",
      "badge": "Monday Skill Drop · /ob-daily-brief",
      "title": "Start 2027 With a 60-Second Morning Brief",
      "summary": "Combine P0/P1 action items, active initiative milestones, and overdue stakeholder check-ins into one crisp morning kickoff brief before your first meeting.",
      "ctaLabel": "Try /ob-daily-brief →",
      "localSkillId": "ob-daily-brief"
    },
    {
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
    },
    {
      "id": "2027-01-01-fri-orchestrator",
      "daySlot": "FRI",
      "publishDate": "2027-01-01",
      "category": "setup-tip",
      "badge": "Friday Enablement · Orchestrator",
      "title": "Plan Once, Execute Fast With Gemini Helium + Orchestrator",
      "summary": "Pair a customizable frontier Planner (Gemini Neon, Carbon, or Argon) with Gemini Helium as Orchestrator's default Executor for up to 2x faster turns and >40% fewer output tokens.",
      "ctaLabel": "Try /ob-orchestrator-guide →",
      "localSkillId": "ob-orchestrator-guide"
    },
    {
      "id": "2027-01-04-mon-break-down-meeting",
      "daySlot": "MON",
      "publishDate": "2027-01-04",
      "category": "skill-drop",
      "badge": "Monday Skill Drop · /ob-break-down-meeting",
      "title": "Turn Recordings & Notes Into Action Briefs",
      "summary": "Break down Calendar meetings, Meet recordings, Gemini Notes, or transcripts into a plain-English TL;DR, timestamped themes, external-safe splits, and owner action tables.",
      "ctaLabel": "Try /ob-break-down-meeting →",
      "localSkillId": "ob-break-down-meeting"
    },
    {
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
    },
    {
      "id": "2027-01-08-fri-dashboard",
      "daySlot": "FRI",
      "publishDate": "2027-01-08",
      "category": "workflow-recipe",
      "badge": "Friday Recipe · /ob-dashboard",
      "title": "Build Serverless Executive KPI Dashboards",
      "summary": "Generate interactive branded KPI dashboards that render visually inside Orbit Preview with 1-click Chrome/Edge standalone HTML download and zero local servers.",
      "ctaLabel": "Try /ob-dashboard →",
      "localSkillId": "ob-dashboard"
    },
    {
      "id": "2027-01-11-mon-foia-expert",
      "daySlot": "MON",
      "publishDate": "2027-01-11",
      "category": "skill-drop",
      "badge": "Monday Skill Drop · /ob-foia-expert",
      "title": "Draft Compliant FOIA Queries & Vaughn Indexes",
      "summary": "Formulate multi-corpus Vault and Purview discovery queries and review statutory segregability redactions under Federal and State Public Records Acts with a 4-part Vaughn Index.",
      "ctaLabel": "Try /ob-foia-expert →",
      "localSkillId": "ob-foia-expert"
    },
    {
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
    },
    {
      "id": "2027-01-15-fri-token-usage",
      "daySlot": "FRI",
      "publishDate": "2027-01-15",
      "category": "setup-tip",
      "badge": "Friday Enablement · /ob-token-usage",
      "title": "Inspect Token Burn & Save Weekly Quota",
      "summary": "Scan your local 5-hour, 7-day, and all-time token consumption, render an interactive Side Pane breakdown, and get concrete /compact and Orchestrator recommendations.",
      "ctaLabel": "Try /ob-token-usage →",
      "localSkillId": "ob-token-usage"
    },
    {
      "id": "2027-01-18-mon-procurement",
      "daySlot": "MON",
      "publishDate": "2027-01-18",
      "category": "skill-drop",
      "badge": "Monday Skill Drop · /ob-legal-procurement",
      "title": "Score Vendor Contracts & SOWs With a 1:3:9 Matrix",
      "summary": "Review SaaS/AI agreements, SOWs, and RFPs against public-sector guardrails (sovereign immunity, non-appropriation, public records openness, and AI training opt-outs).",
      "ctaLabel": "Try /ob-legal-procurement →",
      "localSkillId": "ob-legal-procurement"
    },
    {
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
    },
    {
      "id": "2027-01-22-fri-deep-research",
      "daySlot": "FRI",
      "publishDate": "2027-01-22",
      "category": "workflow-recipe",
      "badge": "Friday Recipe · /ob-deep-research",
      "title": "Run Parallel Multi-Agent Research With Citations",
      "summary": "Fan out parallel subagents to survey regulations, compare agency benchmarks, and synthesize an executive-ready cited report in minutes.",
      "ctaLabel": "Try /ob-deep-research →",
      "localSkillId": "ob-deep-research"
    }
  ]
};

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf-8').digest('hex');
}

function emptyState() {
  return {
    submissions: [],
    bulletins: structuredClone(DEFAULT_BULLETINS),
    auditLog: [],
  };
}

function confineFile(baseDir, fileName) {
  const safeName = path.basename(fileName);
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, safeName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Refusing path outside confined data directory');
  }
  if (fs.existsSync(resolvedTarget) && fs.lstatSync(resolvedTarget).isSymbolicLink()) {
    throw new Error('Refusing symlink inside data directory');
  }
  return resolvedTarget;
}

export function createFileStore(dataDir) {
  const resolvedDir = path.resolve(dataDir);
  fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  const statePath = confineFile(resolvedDir, 'hub-state.json');

  function readState() {
    if (!fs.existsSync(statePath)) return emptyState();
    const raw = fs.readFileSync(statePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      submissions: Array.isArray(parsed.submissions) ? parsed.submissions : [],
      bulletins: parsed.bulletins && Array.isArray(parsed.bulletins.items) ? parsed.bulletins : structuredClone(DEFAULT_BULLETINS),
      auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : [],
    };
  }

  function writeState(state) {
    const tmp = confineFile(resolvedDir, `hub-state.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, statePath);
  }

  return createRepositoryOperations(readState, writeState, null);
}

// Keyless GCS state & immutable blob persistence helpers for Zone 2 Cloud Run deployments.
function gcsRequest(urlStr, { method = 'GET', accessToken, contentType = '', body = null, timeoutMs = 10000, maxBytes = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Authorization: `Bearer ${accessToken}` };
    if (contentType) headers['Content-Type'] = contentType;
    if (body !== null) headers['Content-Length'] = body.length;
    const req = https.request(
      urlStr,
      { method, minVersion: 'TLSv1.2', rejectUnauthorized: true, timeout: timeoutMs, headers },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy(new Error('GCS response exceeded maximum cap'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            bodyText: Buffer.concat(chunks).toString('utf-8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('GCS request timeout')));
    if (body !== null) req.write(body);
    req.end();
  });
}

async function archiveBlobToGcs(bucket, objectKey, content, accessToken) {
  const encodedBucket = encodeURIComponent(bucket);
  const encodedObj = encodeURIComponent(objectKey);
  const res = await gcsRequest(
    `https://storage.googleapis.com/upload/storage/v1/b/${encodedBucket}/o?uploadType=media&name=${encodedObj}`,
    { method: 'POST', accessToken, contentType: 'text/markdown; charset=utf-8', body: Buffer.from(content, 'utf-8') }
  );
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`GCS archive upload failed: HTTP ${res.status}`);
  }
  return `gs://${bucket}/${objectKey}`;
}

async function readStateFromGcs(bucket, objectKey, accessToken) {
  const encodedBucket = encodeURIComponent(bucket);
  const encodedObj = encodeURIComponent(objectKey);
  const metaRes = await gcsRequest(
    `https://storage.googleapis.com/storage/v1/b/${encodedBucket}/o/${encodedObj}?fields=generation`,
    { method: 'GET', accessToken }
  );
  if (metaRes.status === 404) {
    return { state: emptyState(), generation: '0' };
  }
  if (metaRes.status !== 200) {
    throw new Error(`GCS state metadata read failed: HTTP ${metaRes.status}`);
  }
  const meta = JSON.parse(metaRes.bodyText || '{}');
  const generation = String(meta.generation || '0');
  const dataRes = await gcsRequest(
    `https://storage.googleapis.com/storage/v1/b/${encodedBucket}/o/${encodedObj}?alt=media`,
    { method: 'GET', accessToken }
  );
  if (dataRes.status === 404) {
    return { state: emptyState(), generation: '0' };
  }
  if (dataRes.status !== 200) {
    throw new Error(`GCS state read failed: HTTP ${dataRes.status}`);
  }
  const parsed = JSON.parse(dataRes.bodyText || '{}');
  return {
    generation,
    state: {
      submissions: Array.isArray(parsed.submissions) ? parsed.submissions : [],
      bulletins: parsed.bulletins && Array.isArray(parsed.bulletins.items) ? parsed.bulletins : structuredClone(DEFAULT_BULLETINS),
      auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : [],
    },
  };
}

async function writeStateToGcs(bucket, objectKey, state, generation, accessToken) {
  const encodedBucket = encodeURIComponent(bucket);
  const encodedObj = encodeURIComponent(objectKey);
  const genParam = generation ? `&ifGenerationMatch=${encodeURIComponent(generation)}` : '';
  const body = Buffer.from(JSON.stringify(state, null, 2) + '\n', 'utf-8');
  const res = await gcsRequest(
    `https://storage.googleapis.com/upload/storage/v1/b/${encodedBucket}/o?uploadType=media&name=${encodedObj}${genParam}`,
    { method: 'POST', accessToken, contentType: 'application/json; charset=utf-8', body }
  );
  if (res.status === 412) {
    const err = new Error('Concurrent state update detected; retry the operation');
    err.statusCode = 409;
    throw err;
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`GCS state write failed: HTTP ${res.status}`);
  }
  const savedMeta = JSON.parse(res.bodyText || '{}');
  return String(savedMeta.generation || '');
}

export function fetchMetadataAccessToken() {
  return new Promise((resolve, reject) => {
    // Standard Google Cloud Run / GCE internal metadata endpoint (non-routable link-local 169.254.169.254)
    import('node:http').then(({ default: http }) => {
      const req = http.get(
        'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
        { headers: { 'Metadata-Flavor': 'Google' }, timeout: 5000 },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            reject(new Error(`Metadata token HTTP ${res.statusCode}`));
            return;
          }
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
            resolve(parsed.access_token || '');
          });
        }
      );
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('Metadata token timeout')));
    });
  });
}

function createRepositoryOperations(readState, writeState, onApprovedHook) {
  return {
    async listApprovedCatalog() {
      const st = await readState();
      return st.submissions
        .filter((s) => s.status === 'APPROVED')
        .map(({ id, slug, title, department, description, dataClassification, version, sha256: digest, approvedAt, approvedBy, archiveUri }) => ({
          id,
          slug,
          title,
          department,
          description,
          dataClassification,
          version,
          sha256: digest,
          approvedAt,
          approvedBy,
          archiveUri: archiveUri || '',
        }));
    },

    async getApprovedSkillBundle(slug) {
      const st = await readState();
      const matches = st.submissions.filter((s) => s.status === 'APPROVED' && s.slug === slug);
      if (matches.length === 0) return null;
      return matches[matches.length - 1];
    },

    async listMine(email) {
      const st = await readState();
      return st.submissions
        .filter((s) => s.submittedBy === email)
        .map(({ skillMarkdown: _omitted, ...meta }) => meta);
    },

    async listQueue() {
      const st = await readState();
      return st.submissions.slice().reverse();
    },

    async submitSkill(scanResult, actor) {
      const st = await readState();
      const norm = scanResult.normalized;
      const digest = sha256(norm.skillMarkdown);
      const priorCount = st.submissions.filter((s) => s.slug === norm.slug && s.status === 'APPROVED').length;
      const record = {
        id: `sub_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        slug: norm.slug,
        title: norm.title,
        department: norm.department,
        description: norm.description,
        dataClassification: norm.dataClassification,
        version: `1.${priorCount}.0`,
        sha256: digest,
        bytes: scanResult.bytes,
        skillMarkdown: norm.skillMarkdown,
        status: 'PENDING_REVIEW',
        scan: {
          passed: scanResult.passed,
          blocking: scanResult.blocking,
          warnings: scanResult.warnings,
          scannedAt: scanResult.scannedAt,
        },
        submittedBy: actor.email,
        submittedAt: new Date().toISOString(),
        reviewedBy: '',
        reviewedAt: '',
        reviewNote: '',
        archiveUri: '',
      };
      st.submissions.push(record);
      st.auditLog.push({
        timestamp: record.submittedAt,
        actorEmail: actor.email,
        action: 'SKILL_SUBMITTED',
        targetId: record.id,
        slug: record.slug,
        sha256: digest,
        reason: `Submitted (${norm.dataClassification}, warnings=${scanResult.warnings.length})`,
      });
      await writeState(st);
      const { skillMarkdown: _omitted, ...meta } = record;
      return meta;
    },

    async reviewSkill(submissionId, decision, note, actor) {
      if (!SAFE_ID_RE.test(String(submissionId || ''))) {
        const err = new Error('Invalid submission id');
        err.statusCode = 400;
        throw err;
      }
      const st = await readState();
      const rec = st.submissions.find((s) => s.id === submissionId);
      if (!rec) {
        const err = new Error('Submission not found');
        err.statusCode = 404;
        throw err;
      }
      if (rec.status !== 'PENDING_REVIEW') {
        const err = new Error(`Submission already finalized (${rec.status})`);
        err.statusCode = 409;
        throw err;
      }
      if (decision === 'APPROVED' && (!rec.scan || !rec.scan.passed)) {
        const err = new Error('Cannot approve a submission that failed static security pre-screen');
        err.statusCode = 422;
        throw err;
      }
      const cleanNote = String(note || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 240);
      const now = new Date().toISOString();
      rec.status = decision;
      rec.reviewedBy = actor.email;
      rec.reviewedAt = now;
      rec.reviewNote = cleanNote;
      if (decision === 'APPROVED') {
        rec.approvedBy = actor.email;
        rec.approvedAt = now;
        if (typeof onApprovedHook === 'function') {
          rec.archiveUri = await onApprovedHook(rec);
        }
      }
      st.auditLog.push({
        timestamp: now,
        actorEmail: actor.email,
        action: decision === 'APPROVED' ? 'SKILL_APPROVED' : 'SKILL_REJECTED',
        targetId: rec.id,
        slug: rec.slug,
        sha256: rec.sha256,
        reason: cleanNote || decision,
      });
      await writeState(st);
      const { skillMarkdown: _omitted, ...meta } = rec;
      return meta;
    },

    async getBulletins() {
      const st = await readState();
      return st.bulletins;
    },

    async saveBulletins(cleanFeed, actor) {
      const st = await readState();
      st.bulletins = cleanFeed;
      st.auditLog.push({
        timestamp: new Date().toISOString(),
        actorEmail: actor.email,
        action: 'BULLETIN_PUBLISHED',
        targetId: cleanFeed.activeId,
        slug: 'mwf-bulletin',
        sha256: sha256(JSON.stringify(cleanFeed)),
        reason: `Published ${cleanFeed.items.length} display-only ${cleanFeed.cadence} bulletin items`,
      });
      await writeState(st);
      return cleanFeed;
    },

    async listAuditLog(limit = 100) {
      const st = await readState();
      const cap = Math.max(1, Math.min(500, Number(limit) || 100));
      return st.auditLog.slice(-cap).reverse();
    },

    async getMirrorBundle(orgName = 'Public Sector Agency') {
      const st = await readState();
      const approvedBySlug = new Map();
      for (const s of st.submissions) {
        if (s.status === 'APPROVED') approvedBySlug.set(s.slug, s);
      }
      const approved = Array.from(approvedBySlug.values()).sort((a, b) => a.slug.localeCompare(b.slug));
      const bulletins = st.bulletins || structuredClone(DEFAULT_BULLETINS);
      const bulletinsJson = JSON.stringify(bulletins, null, 2) + '\n';
      const files = approved.map((s) => ({
        path: `skills/${s.slug}/SKILL.md`,
        slug: s.slug,
        sha256: sha256(s.skillMarkdown),
        content: s.skillMarkdown,
      }));
      const catalog = {
        schemaVersion: '1.0',
        hubVersion: '1.6.3',
        orgName: String(orgName || 'Public Sector Agency').slice(0, 80),
        updatedAt: new Date().toISOString(),
        skills: approved.map((s) => ({
          slug: s.slug,
          title: s.title,
          department: s.department,
          description: s.description,
          version: s.version,
          sha256: sha256(s.skillMarkdown),
          path: `skills/${s.slug}/SKILL.md`,
        })),
        bulletinsPath: 'mwf-bulletin.json',
        bulletinsSha256: sha256(bulletinsJson),
      };
      return { catalog, files, bulletins, bulletinsJson };
    },
  };
}

async function publishMirrorObjectsToGcs(mirrorBucket, mirrorPrefix, state, orgName, accessToken) {
  const prefix = String(mirrorPrefix || '').replace(/^\/+|\/+$/g, '');
  const joinKey = (rel) => (prefix ? `${prefix}/${rel}` : rel);
  const approvedBySlug = new Map();
  for (const s of state.submissions || []) {
    if (s.status === 'APPROVED') approvedBySlug.set(s.slug, s);
  }
  const approved = Array.from(approvedBySlug.values()).sort((a, b) => a.slug.localeCompare(b.slug));
  const bulletins = state.bulletins || structuredClone(DEFAULT_BULLETINS);
  const bulletinsJson = JSON.stringify(bulletins, null, 2) + '\n';
  const catalog = {
    schemaVersion: '1.0',
    hubVersion: '1.6.3',
    orgName: String(orgName || 'Public Sector Agency').slice(0, 80),
    updatedAt: new Date().toISOString(),
    skills: approved.map((s) => ({
      slug: s.slug,
      title: s.title,
      department: s.department,
      description: s.description,
      version: s.version,
      sha256: sha256(s.skillMarkdown),
      path: `skills/${s.slug}/SKILL.md`,
    })),
    bulletinsPath: 'mwf-bulletin.json',
    bulletinsSha256: sha256(bulletinsJson),
  };
  for (const s of approved) {
    await archiveBlobToGcs(mirrorBucket, joinKey(`skills/${s.slug}/SKILL.md`), s.skillMarkdown, accessToken);
  }
  const encodedBucket = encodeURIComponent(mirrorBucket);
  await gcsRequest(
    `https://storage.googleapis.com/upload/storage/v1/b/${encodedBucket}/o?uploadType=media&name=${encodeURIComponent(joinKey('mwf-bulletin.json'))}`,
    { method: 'POST', accessToken, contentType: 'application/json; charset=utf-8', body: Buffer.from(bulletinsJson, 'utf-8') }
  );
  await gcsRequest(
    `https://storage.googleapis.com/upload/storage/v1/b/${encodedBucket}/o?uploadType=media&name=${encodeURIComponent(joinKey('catalog.json'))}`,
    { method: 'POST', accessToken, contentType: 'application/json; charset=utf-8', body: Buffer.from(JSON.stringify(catalog, null, 2) + '\n', 'utf-8') }
  );
}

export function createStore({
  backend = process.env.STORAGE_BACKEND || 'file',
  dataDir = process.env.DATA_DIR || './data',
  gcsBucket = process.env.GCS_SKILL_BUCKET || '',
  mirrorBucket = process.env.GCS_MIRROR_BUCKET || '',
  mirrorPrefix = process.env.GCS_MIRROR_PREFIX || 'mirror',
  orgName = process.env.ORG_DISPLAY_NAME || 'Public Sector Agency',
} = {}) {
  if (backend === 'gcp' || backend === 'gcs') {
    // Zone 2 Cloud Run durable GCS persistence: stores state/hub-state.json with optimistic
    // `ifGenerationMatch` locking AND immutable `approved/<slug>/<version>/<sha256>/SKILL.md`
    // archives via keyless Compute Metadata Server OAuth (zero static keys, zero npm deps).
    if (!gcsBucket || !/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(gcsBucket)) {
      throw new Error('STORAGE_BACKEND=gcp requires a valid GCS_SKILL_BUCKET name');
    }
    const safeMirrorBucket =
      mirrorBucket && /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(mirrorBucket) ? mirrorBucket : '';
    const stateObjectKey = 'state/hub-state.json';
    const genByState = new WeakMap();
    const readState = async () => {
      const token = await fetchMetadataAccessToken();
      const loaded = await readStateFromGcs(gcsBucket, stateObjectKey, token);
      genByState.set(loaded.state, loaded.generation);
      return loaded.state;
    };
    const writeState = async (s) => {
      const token = await fetchMetadataAccessToken();
      const expectedGen = genByState.get(s) || '0';
      const nextGen = await writeStateToGcs(gcsBucket, stateObjectKey, s, expectedGen, token);
      genByState.set(s, nextGen);
      if (safeMirrorBucket) {
        await publishMirrorObjectsToGcs(safeMirrorBucket, mirrorPrefix, s, orgName, token).catch(() => {});
      }
    };
    return createRepositoryOperations(readState, writeState, async (rec) => {
      const token = await fetchMetadataAccessToken();
      const key = `approved/${rec.slug}/${rec.version}/${rec.sha256}/SKILL.md`;
      return archiveBlobToGcs(gcsBucket, key, rec.skillMarkdown, token);
    });
  }
  return createFileStore(dataDir);
}
