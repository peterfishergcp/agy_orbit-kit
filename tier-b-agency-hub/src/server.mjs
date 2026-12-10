#!/usr/bin/env node
/**
 * Provenance: Created by Peter Fisher (github.com/peterfishergcp/agy_orbit-kit) | PF-ORBIT-KIT
 * Tier B Zone 2 Agency Skill, Bulletin & Telemetry Hub (`server.mjs`)
 *
 * Security posture:
 *   - Pure Node.js built-in modules (zero third-party runtime dependencies).
 *   - Binds strictly to `127.0.0.1` by default (override via `BIND_HOST` only inside Cloud Run).
 *   - Explicit 3-file static UI allowlist (zero whole-directory static file handler).
 *   - Fail-closed Google IAP ES256 JWT authentication + RBAC on every `/api/*` route.
 *   - Strict CSP, `nosniff`, `frame-ancestors 'none'`, and generic client error responses.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAuthenticator } from './auth.mjs';
import { scanSkillSubmission } from './scanner.mjs';
import { createStore } from './store.mjs';
import { createTelemetryService, PROJECT_ID_RE } from './telemetry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MAX_BODY_BYTES = 200 * 1024;
const SLUG_RE = /^[a-z][a-z0-9-]{2,48}$/;
const BULLETIN_ID_RE = /^[a-z0-9._-]{3,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_DAYS = new Set(['MON', 'WED', 'FRI']);
const ALLOWED_CATEGORIES = new Set(['skill-drop', 'slash-command', 'setup-tip', 'workflow-recipe', 'admin-notice']);
const ALLOWED_SLASH = new Set(['/grill-me', '/plan', '/learn', '/btw', '/compact', '/automation', '/generative_ui', '/review-agent']);
const ALLOWED_DOC_HOSTS = new Set(['antigravity.google', 'cloud.google.com', 'docs.cloud.google.com', 'ai.google.dev']);

const STATIC_ALLOWLIST = new Map([
  ['/', { file: 'index.html', contentType: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', contentType: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', contentType: 'application/javascript; charset=utf-8' }],
]);

function setSecurityHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res, statusCode, body) {
  setSecurityHeaders(res);
  const buf = Buffer.from(JSON.stringify(body), 'utf-8');
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length });
  res.end(buf);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Request payload exceeds 200 KB cap');
        err.statusCode = 413;
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON object body required');
          err.statusCode = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch {
        const err = new Error('Malformed JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sanitizeBulletinPayload(body) {
  if (!body || body.schemaVersion !== '1.0' || !Array.isArray(body.items) || body.items.length === 0) {
    return null;
  }
  const cleanStr = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '');
  const items = [];
  const seen = new Set();
  for (const raw of body.items.slice(0, 24)) {
    if (!raw || typeof raw !== 'object') return null;
    // Reject attempts to smuggle executable prompt keys in bulletin announcements
    if ('actionPrompt' in raw || 'ctaPrompt' in raw || 'prompt' in raw || 'command' in raw) {
      return null;
    }
    const id = typeof raw.id === 'string' && BULLETIN_ID_RE.test(raw.id.trim()) ? raw.id.trim() : '';
    const daySlot = ALLOWED_DAYS.has(raw.daySlot) ? raw.daySlot : '';
    const publishDate = typeof raw.publishDate === 'string' && DATE_RE.test(raw.publishDate) ? raw.publishDate : '';
    const category = ALLOWED_CATEGORIES.has(raw.category) ? raw.category : '';
    const badge = cleanStr(raw.badge, 48);
    const title = cleanStr(raw.title, 96);
    const summary = cleanStr(raw.summary, 260);
    const ctaLabel = cleanStr(raw.ctaLabel, 40);
    if (!id || !daySlot || !publishDate || !category || badge.length < 2 || title.length < 3 || summary.length < 10 || ctaLabel.length < 2) {
      return null;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const item = { id, daySlot, publishDate, category, badge, title, summary, ctaLabel };
    if (typeof raw.localSkillId === 'string' && /^ob-[a-z0-9-]{2,48}$/.test(raw.localSkillId.trim())) {
      item.localSkillId = raw.localSkillId.trim();
    }
    if (typeof raw.slashCommand === 'string' && ALLOWED_SLASH.has(raw.slashCommand.trim())) {
      item.slashCommand = raw.slashCommand.trim();
    }
    if (typeof raw.docsUrl === 'string' && raw.docsUrl.trim()) {
      try {
        const u = new URL(raw.docsUrl.trim());
        const h = u.hostname.toLowerCase();
        const okHost =
          ALLOWED_DOC_HOSTS.has(h) ||
          (h === 'github.com' && (u.pathname.startsWith('/google/') || u.pathname.startsWith('/google-gemini/')));
        if (u.protocol !== 'https:' || u.username || u.password || !okHost) return null;
        item.docsUrl = u.toString();
      } catch {
        return null;
      }
    }
    items.push(item);
  }
  if (items.length === 0) return null;
  const activeId = typeof body.activeId === 'string' && seen.has(body.activeId) ? body.activeId : items[0].id;
  return {
    schemaVersion: '1.0',
    updatedAt: new Date().toISOString(),
    cadence: body.cadence === 'WEEKLY' ? 'WEEKLY' : 'MWF',
    activeId,
    items,
  };
}

function requireAdmin(actor) {
  if (!actor || actor.role !== 'admin') {
    const err = new Error('Forbidden: admin role required');
    err.statusCode = 403;
    throw err;
  }
}

export function createHubServer(options = {}) {
  const bindHost = options.bindHost || process.env.BIND_HOST || '127.0.0.1';
  const authenticate = createAuthenticator({
    expectedAudience: options.expectedAudience ?? process.env.IAP_EXPECTED_AUDIENCE ?? '',
    adminEmailsRaw: options.adminEmailsRaw ?? process.env.ADMIN_EMAILS ?? '',
    localDevAuth: options.localDevAuth ?? process.env.LOCAL_DEV_AUTH === '1',
    bindHost,
    isCloudRun: options.isCloudRun ?? Boolean(process.env.K_SERVICE),
    customKeyResolver: options.customKeyResolver ?? null,
  });
  const store = options.store || createStore({ dataDir: options.dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'data') });
  const allowedProjectsRaw = options.allowedProjectsRaw ?? process.env.ALLOWED_PROJECTS ?? '';
  const allowedProjectsList = String(allowedProjectsRaw || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => PROJECT_ID_RE.test(s));
  const getTelemetry = options.getTelemetry || createTelemetryService({
    allowedProjectsRaw,
    mode: options.telemetryMode ?? process.env.TELEMETRY_MODE ?? 'unconfigured',
  });
  const orgName = String(options.orgName || process.env.ORG_DISPLAY_NAME || 'Public Sector Agency').slice(0, 80);

  return http.createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      if (method === 'GET' && pathname === '/healthz') {
        return sendJson(res, 200, { ok: true, service: 'orbit-tier-b-agency-hub', version: '1.2.2', provenance: { creator: 'Peter Fisher', watermarkId: 'PF-ORBIT-KIT' } });
      }

      if (method === 'GET' && STATIC_ALLOWLIST.has(pathname)) {
        const entry = STATIC_ALLOWLIST.get(pathname);
        const target = path.resolve(PUBLIC_DIR, path.basename(entry.file));
        if (!target.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(target) || fs.lstatSync(target).isSymbolicLink()) {
          return sendJson(res, 404, { ok: false, error: 'Asset unavailable' });
        }
        const buf = fs.readFileSync(target);
        setSecurityHeaders(res);
        res.writeHead(200, { 'Content-Type': entry.contentType, 'Content-Length': buf.length });
        res.end(buf);
        return;
      }

      if (!pathname.startsWith('/api/')) {
        return sendJson(res, 404, { ok: false, error: 'Not found' });
      }

      const actor = await authenticate(req);

      if (method === 'GET' && pathname === '/api/me') {
        const storageBackend = process.env.STORAGE_BACKEND || 'file';
        return sendJson(res, 200, {
          ok: true,
          hubVersion: '1.2.2',
          provenance: { creator: 'Peter Fisher', watermarkId: 'PF-ORBIT-KIT' },
          apiSchemaVersion: '1.0',
          storageBackend,
          capabilities: [
            'iap-es256',
            storageBackend === 'gcp' || storageBackend === 'gcs' ? 'gcs-state' : 'file-state',
            'bq-telemetry-v1',
            'catalog-mirror-v1',
            'bulletins-v1',
          ],
          mirrorPublishedToGcs: Boolean(process.env.GCS_MIRROR_BUCKET),
          orgName,
          allowedProjects: actor.role === 'admin' ? allowedProjectsList : [],
          user: { email: actor.email, role: actor.role, authMode: actor.authMode },
        });
      }
      if (method === 'GET' && pathname === '/api/catalog') {
        return sendJson(res, 200, { ok: true, skills: await store.listApprovedCatalog() });
      }
      if (method === 'GET' && pathname === '/api/catalog/mirror-manifest') {
        const bundle = await store.getMirrorBundle(orgName);
        return sendJson(res, 200, { ok: true, manifest: bundle.catalog });
      }
      if (method === 'GET' && pathname.startsWith('/api/catalog/')) {
        const slug = pathname.slice('/api/catalog/'.length);
        if (!SLUG_RE.test(slug)) return sendJson(res, 400, { ok: false, error: 'Invalid skill slug' });
        const bundle = await store.getApprovedSkillBundle(slug);
        if (!bundle) return sendJson(res, 404, { ok: false, error: 'Approved skill not found' });
        return sendJson(res, 200, {
          ok: true,
          skill: { slug: bundle.slug, version: bundle.version, sha256: bundle.sha256, title: bundle.title, skillMarkdown: bundle.skillMarkdown },
        });
      }
      if (method === 'GET' && pathname === '/api/bulletins') {
        return sendJson(res, 200, { ok: true, bulletins: await store.getBulletins() });
      }
      if (method === 'GET' && pathname === '/api/skills/mine') {
        return sendJson(res, 200, { ok: true, submissions: await store.listMine(actor.email) });
      }
      if (method === 'POST' && pathname === '/api/skills/submit') {
        const body = await readJsonBody(req);
        const scan = scanSkillSubmission(body);
        if (!scan.passed) {
          return sendJson(res, 422, { ok: false, error: 'Static security pre-screen failed', scan: { passed: false, blocking: scan.blocking, warnings: scan.warnings } });
        }
        const created = await store.submitSkill(scan, actor);
        return sendJson(res, 201, { ok: true, submission: created });
      }

      // Admin-only routes
      if (pathname.startsWith('/api/admin/')) {
        requireAdmin(actor);
        if (method === 'GET' && pathname === '/api/admin/queue') {
          return sendJson(res, 200, { ok: true, submissions: await store.listQueue() });
        }
        const approveMatch = pathname.match(/^\/api\/admin\/skills\/([a-z0-9_-]{3,64})\/(approve|reject)$/);
        if (method === 'POST' && approveMatch) {
          const [, id, verb] = approveMatch;
          const body = await readJsonBody(req);
          const decision = verb === 'approve' ? 'APPROVED' : 'REJECTED';
          const updated = await store.reviewSkill(id, decision, body.note || '', actor);
          return sendJson(res, 200, { ok: true, submission: updated });
        }
        if (method === 'POST' && pathname === '/api/admin/bulletins') {
          const body = await readJsonBody(req);
          const clean = sanitizeBulletinPayload(body);
          if (!clean) {
            return sendJson(res, 400, { ok: false, error: 'Invalid display-only bulletin payload (executable prompt keys and untrusted doc hosts are forbidden)' });
          }
          const saved = await store.saveBulletins(clean, actor);
          return sendJson(res, 200, { ok: true, bulletins: saved });
        }
        if (method === 'GET' && pathname === '/api/admin/audit') {
          const limit = url.searchParams.get('limit') || '100';
          return sendJson(res, 200, { ok: true, entries: await store.listAuditLog(limit) });
        }
        if (method === 'GET' && pathname === '/api/admin/telemetry') {
          const projectId = url.searchParams.get('projectId') || '';
          const windowDays = url.searchParams.get('days') || '30';
          const data = await getTelemetry(projectId, windowDays);
          return sendJson(res, 200, { ok: true, telemetry: data });
        }
        if (method === 'GET' && pathname === '/api/admin/mirror/export') {
          const bundle = await store.getMirrorBundle(orgName);
          return sendJson(res, 200, {
            ok: true,
            bundle: {
              catalog: bundle.catalog,
              files: bundle.files,
              bulletins: bundle.bulletins,
            },
          });
        }
      }

      return sendJson(res, 404, { ok: false, error: 'Route not found' });
    } catch (err) {
      const code = Number.isInteger(err && err.statusCode) ? err.statusCode : 500;
      const safeMsg = code < 500 ? err.message : 'Internal server error';
      if (code >= 500) {
        console.error('[hub-error]', err && err.code ? err.code : 'ERR_INTERNAL');
      }
      if (!res.headersSent) {
        sendJson(res, code, { ok: false, error: safeMsg });
      }
    }
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.PORT) || 8080;
  const host = process.env.BIND_HOST || '127.0.0.1';
  const server = createHubServer({ bindHost: host });
  server.listen(port, host, () => {
    console.log(`orbit-tier-b-agency-hub listening on http://${host}:${port}`);
  });
}
