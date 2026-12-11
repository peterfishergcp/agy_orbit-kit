// Antigravity per-user spend cap service (server-side cap, no client install).
//
// Flow: Cloud Logging sink -> Pub/Sub push -> this service -> Firestore counters
//       -> enforcement backend:
//            - cloud_identity_group (default): Cloud Identity security group -> IAM deny policy
//            - iam_deny_policy (WIF-native): project IAM v2 Deny policy updated directly via etag
//            - auto (mixed fleet): Cloud Identity group for Google users + IAM v2 Deny policy for WIF users
//
// Privacy: the service reads only labels.user_id and jsonPayload.metadata.* from
// each log entry. It stores the user's email or WIF subject identifier and usage
// totals; it never stores or logs prompts, code or responses, even when
// "Prompt and response logging" is on and the entry carries them.
//
// Zero npm dependencies: Node 20+ built-ins and Google REST APIs only.

import http from 'node:http';
import { pathToFileURL } from 'node:url';

const STATES = { OK: 'ok', CAPPED: 'capped', COOLDOWN: 'cooldown', CLOSED: 'closed' };
const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,190}$/;
const DENY_POLICY_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const WIF_POOL_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const WIF_PRINCIPAL_RE =
  /^principal:\/\/iam\.googleapis\.com\/locations\/global\/workforcePools\/([a-z0-9][a-z0-9-]{1,62})\/subject\/([^\s/\\?#]{1,127})$/;
const GOOG_PRINCIPAL_RE = /^principal:\/\/goog\/subject\/([^\s/\\?#]{1,255})$/i;
const VALID_BACKENDS = new Set(['cloud_identity_group', 'iam_deny_policy', 'auto']);
const TARGET_DENIED_PERMISSION = 'businessaicode.googleapis.com/locations.generateContent';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const WEBHOOK_TIMEOUT_MS = 4000;

export const DENY_POLICY_SENTINEL_SUBJECT = '__agy-spend-cap-sentinel__';
export const DENY_POLICY_PRINCIPAL_WARN_THRESHOLD = 400;

function isDisallowedWebhookHost(hostname) {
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
  // Reject IPv4 loopback, link-local (including 169.254.169.254), RFC1918, CGNAT, and 0/8.
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  // Reject IPv6 private, link-local, or IPv4-mapped literals.
  if (h.includes(':')) {
    if (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('::ffff:')) return true;
  }
  return false;
}

export function validateWebhookUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { ok: true, url: '' };
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'ALERT_WEBHOOK_URL must be a valid https:// URL' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'ALERT_WEBHOOK_URL must use https://' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'ALERT_WEBHOOK_URL must not contain embedded credentials' };
  }
  if (isDisallowedWebhookHost(parsed.hostname)) {
    return { ok: false, error: 'ALERT_WEBHOOK_URL cannot target loopback, private IP, or metadata hosts' };
  }
  return { ok: true, url: parsed.toString() };
}

function safeWifDocKey(poolId, subject) {
  const safeSubj = String(subject)
    .toLowerCase()
    .replace(/[^a-z0-9.@_+-]/g, (ch) => `~${ch.charCodeAt(0).toString(16).padStart(2, '0')}`)
    .replace(/\.{2,}/g, (m) => m.split('').map(() => '~2e').join(''));
  return `wif_${String(poolId).toLowerCase()}_${safeSubj}`;
}

// Parses both standard Google/Cloud Identity users (`user:alice@agency.gov`,
// `alice@agency.gov`, `principal://goog/subject/alice@agency.gov`) and Workforce
// Identity Federation principals (`principal://iam.googleapis.com/locations/global/workforcePools/<pool>/subject/<subject>`).
// Returns null for malformed, unattributed, or unsafe values.
export function parseUserPrincipal(rawUser) {
  if (typeof rawUser !== 'string') return null;
  const trimmed = rawUser.trim();
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed)) return null;

  const wifMatch = trimmed.match(WIF_PRINCIPAL_RE);
  if (wifMatch) {
    const poolId = wifMatch[1];
    const subject = wifMatch[2];
    if (!subject || subject === '.' || subject.includes('..')) return null;
    const lowerSubj = subject.toLowerCase();
    const email = EMAIL_RE.test(lowerSubj) ? lowerSubj : '';
    const display = email || subject;
    return {
      kind: 'wif',
      principal: `principal://iam.googleapis.com/locations/global/workforcePools/${poolId}/subject/${subject}`,
      poolId,
      subject,
      email,
      display,
      docKey: safeWifDocKey(poolId, subject),
    };
  }

  const googPrincipalMatch = trimmed.match(GOOG_PRINCIPAL_RE);
  if (googPrincipalMatch) {
    const email = googPrincipalMatch[1].toLowerCase();
    if (!EMAIL_RE.test(email)) return null;
    return {
      kind: 'google',
      principal: `principal://goog/subject/${email}`,
      poolId: null,
      subject: email,
      email,
      display: email,
      docKey: email,
    };
  }

  if (trimmed.toLowerCase().startsWith('principal://') || trimmed.toLowerCase().startsWith('principalset://')) {
    return null;
  }

  const email = trimmed.replace(/^[a-zA-Z]+:/, '').toLowerCase();
  if (!EMAIL_RE.test(email)) return null;
  return {
    kind: 'google',
    principal: `principal://goog/subject/${email}`,
    poolId: null,
    subject: email,
    email,
    display: email,
    docKey: email,
  };
}

function stripIapIssuerForPrincipal(raw) {
  return String(raw || '').trim().replace(/^[a-z0-9.-]+:(?=principal:\/\/)/i, '');
}

export function extractIapUserEmail(headers = {}) {
  const raw = headers['x-goog-authenticated-user-email'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(',') || /[\x00-\x1f\x7f\s]/.test(trimmed)) return null;

  const maybePrincipal = stripIapIssuerForPrincipal(trimmed);
  if (maybePrincipal.toLowerCase().startsWith('principal://')) {
    const parsed = parseUserPrincipal(maybePrincipal);
    if (!parsed) return null;
    return parsed.kind === 'wif' ? parsed.principal : parsed.email;
  }

  // Standard Google Cloud IAP prefix: "accounts.google.com:user@domain" or "sts.google.com:user@domain"
  const email = trimmed.replace(/^[a-z0-9.-]+:/i, '').toLowerCase();
  if (!EMAIL_RE.test(email)) return null;
  return email;
}

function extractOptionalIapWifId(headers = {}) {
  const raw = headers['x-goog-authenticated-user-id'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(',') || /[\x00-\x1f\x7f\s]/.test(trimmed)) return null;
  const candidate = stripIapIssuerForPrincipal(trimmed);
  if (!candidate.toLowerCase().startsWith('principal://')) return null;
  const parsed = parseUserPrincipal(candidate);
  return parsed && parsed.kind === 'wif' ? parsed : null;
}

export function loadConfig(env = process.env) {
  const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
  const webhookCheck = validateWebhookUrl(env.ALERT_WEBHOOK_URL || '');
  const itContactEmail = String(env.IT_CONTACT_EMAIL || '').trim().toLowerCase();
  const enforcementBackend = String(env.ENFORCEMENT_BACKEND || 'cloud_identity_group').trim().toLowerCase();
  const denyPolicyId = String(env.DENY_POLICY_ID || 'agy-spend-cap-deny').trim();
  const wifPoolId = String(env.WIF_POOL_ID || '').trim().toLowerCase();
  const cfg = {
    projectId: env.PROJECT_ID || env.GOOGLE_CLOUD_PROJECT || '',
    database: env.FIRESTORE_DB || 'agy-spend-caps',
    groupEmail: (env.CAP_GROUP_EMAIL || '').trim().toLowerCase(),
    enforcementBackend,
    denyPolicyId,
    wifPoolId,
    monthlyCapUsd: num(env.MONTHLY_CAP_USD, NaN),
    velocityCapUsd: num(env.VELOCITY_CAP_USD, 0),
    velocityWindowMin: num(env.VELOCITY_WINDOW_MIN, 5),
    cooldownMin: num(env.COOLDOWN_MIN, 60),
    costBasis: env.COST_BASIS === 'overage' ? 'overage' : 'estimated',
    fallbackUsdPerMillionWtu: num(env.FALLBACK_USD_PER_MILLION_WTU, null),
    enforce: env.ENFORCEMENT_MODE === 'enforce',
    exempt: new Set((env.EXEMPT_USERS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean)),
    alertWebhookUrl: webhookCheck.ok ? webhookCheck.url : '',
    itContactEmail,
  };
  const errors = [];
  if (!cfg.projectId) errors.push('PROJECT_ID is required');
  if (!VALID_BACKENDS.has(cfg.enforcementBackend)) {
    errors.push('ENFORCEMENT_BACKEND must be cloud_identity_group, iam_deny_policy, or auto');
  }
  const needsGroup = cfg.enforcementBackend === 'cloud_identity_group' || cfg.enforcementBackend === 'auto';
  if (needsGroup && !EMAIL_RE.test(cfg.groupEmail)) {
    errors.push('CAP_GROUP_EMAIL must be a group email');
  } else if (cfg.groupEmail && !EMAIL_RE.test(cfg.groupEmail)) {
    errors.push('CAP_GROUP_EMAIL must be a group email');
  }
  if (!DENY_POLICY_ID_RE.test(cfg.denyPolicyId)) {
    errors.push('DENY_POLICY_ID must be a valid IAM deny policy ID');
  }
  if (cfg.wifPoolId && !WIF_POOL_ID_RE.test(cfg.wifPoolId)) {
    errors.push('WIF_POOL_ID must be a valid workforce pool ID');
  }
  if (!(cfg.monthlyCapUsd > 0)) errors.push('MONTHLY_CAP_USD must be a positive number');
  for (const k of ['velocityCapUsd', 'velocityWindowMin', 'cooldownMin']) {
    if (!(cfg[k] >= 0)) errors.push(`${k} must be zero or a positive number`);
  }
  if (!webhookCheck.ok) errors.push(webhookCheck.error);
  if (itContactEmail && !EMAIL_RE.test(itContactEmail)) {
    errors.push('IT_CONTACT_EMAIL must be a valid email address');
  }
  return { cfg, errors };
}

const toNum = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

// Turns one Cloud Logging entry into the numbers we meter. Returns {skip} for
// anything that is not a usable inference_response entry for this project.
export function parseLogEntry(entry, cfg) {
  if (!entry || typeof entry !== 'object') return { skip: 'not_an_entry' };
  const expected = `projects/${cfg.projectId}/logs/businessaicode.googleapis.com%2Finference_response`;
  if (entry.logName !== expected) return { skip: 'other_log' };
  const insertId = typeof entry.insertId === 'string' ? entry.insertId : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(insertId)) return { skip: 'bad_insert_id' };
  const principalInfo = parseUserPrincipal(entry.labels?.user_id);
  if (!principalInfo) return { skip: 'unattributed_user' };
  const meta = entry.jsonPayload?.metadata || {};
  const wtu = toNum(meta.quotaUnitsConsumedWtu);
  const estimated = toNum(meta.estimatedPaygCostUsd);
  const overage = toNum(meta.actualOverageChargeUsd);
  let usd;
  let priced = true;
  if (cfg.costBasis === 'overage') {
    usd = overage ?? 0;
  } else if (estimated !== null) {
    usd = estimated;
  } else if (overage !== null) {
    usd = overage;
  } else if (cfg.fallbackUsdPerMillionWtu !== null && wtu !== null) {
    usd = (wtu / 1e6) * cfg.fallbackUsdPerMillionWtu;
  } else {
    usd = 0;
    priced = false;
  }
  const ts = Date.parse(entry.timestamp || '') || Date.now();
  return {
    insertId,
    email: principalInfo.display,
    docKey: principalInfo.docKey,
    principal: principalInfo.principal,
    principalKind: principalInfo.kind,
    poolId: principalInfo.poolId,
    usd,
    priced,
    wtu: Math.round(wtu ?? 0),
    tokens: Math.round(toNum(meta.totalTokenCount) ?? 0),
    month: new Date(ts).toISOString().slice(0, 7),
  };
}

// Decides what to do with a user after their totals changed. Pure function.
// prevUsd is the user's total before this call. Because totals are incremented
// atomically, exactly one call crosses each alert line, even under parallel delivery.
export function evaluate({ usd, prevUsd, windowUsd, state, capUsd, exempt }, cfg) {
  const out = { action: 'none', newAlerts: [] };
  if (exempt) return out;
  for (const pct of [50, 80]) {
    const line = (capUsd * pct) / 100;
    if (prevUsd < line && usd >= line) out.newAlerts.push(pct);
  }
  if (usd >= capUsd) {
    if (state !== STATES.CAPPED) out.action = 'cap';
  } else if (cfg.velocityCapUsd > 0 && windowUsd >= cfg.velocityCapUsd && (state || STATES.OK) === STATES.OK) {
    out.action = 'cooldown';
  }
  return out;
}

function log(severity, event, fields = {}) {
  // Structured log line. Never pass log-entry payloads in here.
  process.stdout.write(JSON.stringify({ severity, event, ...fields }) + '\n');
}

// Sends a metadata-only JSON alert to an optional HTTPS webhook. Fail-open:
// network, timeout, or HTTP failures are logged and never block metering.
export async function sendAlertWebhook(cfg, alert, fetchImpl = fetch) {
  if (!cfg || !cfg.alertWebhookUrl) return { sent: false, reason: 'unconfigured' };
  const check = validateWebhookUrl(cfg.alertWebhookUrl);
  if (!check.ok || !check.url) {
    log('WARNING', 'alert_webhook_rejected', { error: check.error || 'invalid_url' });
    return { sent: false, reason: 'invalid_url' };
  }
  // Strictly construct minimal metadata-only payload (never prompts, code, or responses).
  const payload = {
    event: String(alert.event || 'spend_alert'),
    user: String(alert.user || ''),
    percent: Number(alert.percent) || 0,
    monthlyCapUsd: Number(alert.monthlyCapUsd) || 0,
    mode: cfg.enforce ? 'enforce' : 'monitor',
    ...(cfg.itContactEmail ? { itContactEmail: cfg.itContactEmail } : {}),
  };
  try {
    const res = await fetchImpl(check.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    if (!res || !res.ok) {
      const code = res ? res.status : 'unknown';
      log('WARNING', 'alert_webhook_failed', { alertEvent: payload.event, user: payload.user, status: code });
      return { sent: false, status: code };
    }
    return { sent: true, status: res.status };
  } catch (err) {
    log('WARNING', 'alert_webhook_failed', {
      alertEvent: payload.event,
      user: payload.user,
      error: String((err && err.message) || err),
    });
    return { sent: false, error: String((err && err.message) || err) };
  }
}

// ---- Google API helpers (metadata-server token, REST) ----

let tokenCache = { value: '', expiresAt: 0 };
async function accessToken() {
  if (tokenCache.value && Date.now() < tokenCache.expiresAt - 60_000) return tokenCache.value;
  const res = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
    headers: { 'Metadata-Flavor': 'Google' },
  });
  if (!res.ok) throw new Error(`metadata token HTTP ${res.status}`);
  const body = await res.json();
  tokenCache = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return tokenCache.value;
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
  return { status: res.status, ok: res.ok, json };
}

const fsVal = (v) => {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  return { stringValue: String(v) };
};
const fsDecode = (v) => {
  if (!v) return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('mapValue' in v) return fsDecodeFields(v.mapValue.fields || {});
  return undefined;
};
const fsDecodeFields = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, fsDecode(v)]));

function makeStore(cfg) {
  const root = `projects/${cfg.projectId}/databases/${cfg.database}/documents`;
  const base = `https://firestore.googleapis.com/v1/${root}`;
  const docUrl = (coll, id) => `${base}/${coll}/${encodeURIComponent(id)}`;
  return {
    // Adds one call to the user's month. Returns null when the entry was already counted.
    async addUsage(u, nowMinute) {
      const docKey = u.docKey || u.email;
      const usageName = `${root}/usage/${u.month}_${docKey}`;
      const transforms = [
        { fieldPath: 'usd', increment: { doubleValue: u.usd } },
        { fieldPath: 'wtu', increment: { integerValue: String(u.wtu) } },
        { fieldPath: 'tokens', increment: { integerValue: String(u.tokens) } },
        { fieldPath: 'calls', increment: { integerValue: '1' } },
        { fieldPath: 'unpricedCalls', increment: { integerValue: u.priced ? '0' : '1' } },
        { fieldPath: `vb.m${nowMinute}`, increment: { doubleValue: u.usd } },
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ];
      const baseFields = {
        user: fsVal(u.email),
        month: fsVal(u.month),
        docKey: fsVal(docKey),
        principal: fsVal(u.principal || `principal://goog/subject/${u.email}`),
        principalKind: fsVal(u.principalKind || 'google'),
      };
      const res = await api('POST', `${base}:commit`, {
        writes: [
          {
            update: { name: `${root}/seen/${u.insertId}`, fields: { expireAt: fsVal(new Date(Date.now() + 86_400_000)) } },
            currentDocument: { exists: false },
          },
          {
            update: { name: usageName, fields: baseFields },
            updateMask: { fieldPaths: ['user', 'month', 'docKey', 'principal', 'principalKind'] },
            updateTransforms: transforms,
          },
        ],
      });
      if (res.status === 409) return null;
      if (!res.ok) throw new Error(`firestore commit HTTP ${res.status}`);
      return fsDecode(res.json?.writeResults?.[1]?.transformResults?.[0]) ?? u.usd;
    },
    async get(coll, id) {
      const res = await api('GET', docUrl(coll, id));
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`firestore get HTTP ${res.status}`);
      return fsDecodeFields(res.json.fields || {});
    },
    // Sets the given fields; a value of undefined deletes that field.
    async patch(coll, id, fields) {
      const mask = Object.keys(fields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
      const body = { fields: {} };
      for (const [k, v] of Object.entries(fields)) {
        if (v === undefined) continue;
        // Dotted paths (for example alerts.p50) become nested map values.
        const parts = k.split('.');
        let node = body.fields;
        for (const p of parts.slice(0, -1)) {
          node[p] ??= { mapValue: { fields: {} } };
          node = node[p].mapValue.fields;
        }
        node[parts.at(-1)] = fsVal(v);
      }
      const res = await api('PATCH', `${docUrl(coll, id)}?${mask}`, body);
      if (!res.ok) throw new Error(`firestore patch HTTP ${res.status}`);
    },
    async blockedDocs() {
      const res = await api('POST', `${base}:runQuery`, {
        structuredQuery: {
          from: [{ collectionId: 'usage' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'state' },
              op: 'IN',
              value: { arrayValue: { values: [fsVal(STATES.CAPPED), fsVal(STATES.COOLDOWN)] } },
            },
          },
          limit: 1000,
        },
      });
      if (!res.ok) throw new Error(`firestore query HTTP ${res.status}`);
      return (res.json || []).filter((r) => r.document).map((r) => fsDecodeFields(r.document.fields || {}));
    },
  };
}

function makeGroup(cfg) {
  const ci = 'https://cloudidentity.googleapis.com/v1';
  let groupName = '';
  const group = async () => {
    if (groupName) return groupName;
    const res = await api('GET', `${ci}/groups:lookup?groupKey.id=${encodeURIComponent(cfg.groupEmail)}`);
    if (!res.ok || !res.json?.name) throw new Error(`group lookup HTTP ${res.status}`);
    groupName = res.json.name;
    return groupName;
  };
  return {
    async add(email) {
      const res = await api('POST', `${ci}/${await group()}/memberships`, {
        preferredMemberKey: { id: email },
        roles: [{ name: 'MEMBER' }],
      });
      if (!res.ok && res.status !== 409) throw new Error(`group add HTTP ${res.status}`);
    },
    async remove(email) {
      const look = await api('GET', `${ci}/${await group()}/memberships:lookup?memberKey.id=${encodeURIComponent(email)}`);
      if (look.status === 404 || look.status === 403) return; // not a member
      if (!look.ok || !look.json?.name) throw new Error(`membership lookup HTTP ${look.status}`);
      const res = await api('DELETE', `${ci}/${look.json.name}`);
      if (!res.ok && res.status !== 404) throw new Error(`group remove HTTP ${res.status}`);
    },
    // Emails of plain members (owners and managers are never touched).
    async members() {
      const out = [];
      let pageToken = '';
      do {
        const q = `view=FULL&pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const res = await api('GET', `${ci}/${await group()}/memberships?${q}`);
        if (!res.ok) throw new Error(`group list HTTP ${res.status}`);
        for (const m of res.json?.memberships || []) {
          const roles = (m.roles || []).map((r) => r.name);
          const id = (m.preferredMemberKey?.id || '').toLowerCase();
          if (id && !roles.includes('OWNER') && !roles.includes('MANAGER')) out.push(id);
        }
        pageToken = res.json?.nextPageToken || '';
      } while (pageToken);
      return out;
    },
  };
}

function defaultSentinelPrincipal(cfg) {
  if (cfg.groupEmail) return `principalSet://goog/group/${cfg.groupEmail}`;
  if (cfg.wifPoolId) {
    return `principal://iam.googleapis.com/locations/global/workforcePools/${cfg.wifPoolId}/subject/${DENY_POLICY_SENTINEL_SUBJECT}`;
  }
  return `principal://goog/subject/${DENY_POLICY_SENTINEL_SUBJECT}@invalid.local`;
}

function isSentinelPrincipal(principal) {
  const s = String(principal || '').trim();
  if (!s) return true;
  if (s.startsWith('principalSet://')) return true;
  if (s.endsWith(`/subject/${DENY_POLICY_SENTINEL_SUBJECT}`)) return true;
  if (s.toLowerCase() === `principal://goog/subject/${DENY_POLICY_SENTINEL_SUBJECT}@invalid.local`) return true;
  return false;
}

// WIF-native IAM v2 Deny Policy enforcement backend. Uses optimistic concurrency
// (GET policy + etag -> mutate deniedPrincipals -> PUT with etag, retrying on 409/412)
// and preserves a non-matching sentinel principal so deniedPrincipals is never empty.
export function makeDenyPolicyBackend(cfg, apiImpl = api) {
  const policyId = cfg.denyPolicyId || 'agy-spend-cap-deny';
  const policyUrl =
    `https://iam.googleapis.com/v2/policies/cloudresourcemanager.googleapis.com%2Fprojects%2F${encodeURIComponent(cfg.projectId)}` +
    `/denypolicies/${encodeURIComponent(policyId)}`;
  const MAX_CONFLICT_RETRIES = 3;

  function locateTargetRule(policy) {
    const rules = Array.isArray(policy.rules) ? policy.rules.map((r) => ({ ...r, denyRule: r?.denyRule ? { ...r.denyRule } : undefined })) : [];
    let idx = rules.findIndex(
      (r) => Array.isArray(r?.denyRule?.deniedPermissions) && r.denyRule.deniedPermissions.includes(TARGET_DENIED_PERMISSION)
    );
    if (idx === -1) idx = rules.findIndex((r) => r && r.denyRule);
    if (idx === -1) {
      rules.push({
        denyRule: {
          deniedPrincipals: [defaultSentinelPrincipal(cfg)],
          deniedPermissions: [TARGET_DENIED_PERMISSION],
        },
      });
      idx = 0;
    }
    const existing = Array.isArray(rules[idx].denyRule.deniedPrincipals) ? [...rules[idx].denyRule.deniedPrincipals] : [];
    return { rules, idx, existing };
  }

  async function mutatePrincipals(transform) {
    for (let attempt = 1; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
      const getRes = await apiImpl('GET', policyUrl);
      if (!getRes.ok || !getRes.json) {
        throw new Error(`deny policy get HTTP ${getRes.status}`);
      }
      const policy = getRes.json;
      if (!policy.etag) {
        throw new Error('deny policy response missing etag');
      }
      const { rules, idx, existing } = locateTargetRule(policy);
      const { changed, nextPrincipals } = transform(existing);
      if (!changed) return;

      const deduped = Array.from(new Set(nextPrincipals.filter(Boolean)));
      if (deduped.length === 0) {
        deduped.push(defaultSentinelPrincipal(cfg));
      }
      if (deduped.length >= DENY_POLICY_PRINCIPAL_WARN_THRESHOLD) {
        log('WARNING', 'deny_policy_principal_limit_approaching', {
          denyPolicyId: policyId,
          principalCount: deduped.length,
          warnThreshold: DENY_POLICY_PRINCIPAL_WARN_THRESHOLD,
        });
      }
      rules[idx].denyRule.deniedPrincipals = deduped;
      const updatedPolicy = {
        ...policy,
        etag: policy.etag,
        rules,
      };
      const putRes = await apiImpl('PUT', policyUrl, updatedPolicy);
      if (putRes.ok) return;
      if ((putRes.status === 409 || putRes.status === 412) && attempt < MAX_CONFLICT_RETRIES) {
        continue;
      }
      throw new Error(`deny policy update HTTP ${putRes.status}`);
    }
  }

  return {
    policyUrl,
    async add(principal) {
      const p = String(principal || '').trim();
      if (!p.startsWith('principal://') || isSentinelPrincipal(p)) {
        throw new Error('deny policy add requires a non-sentinel canonical principal:// URI');
      }
      await mutatePrincipals((existing) => {
        if (existing.includes(p)) return { changed: false, nextPrincipals: existing };
        return { changed: true, nextPrincipals: [...existing, p] };
      });
    },
    async remove(principal) {
      const p = String(principal || '').trim();
      if (!p || isSentinelPrincipal(p)) return;
      await mutatePrincipals((existing) => {
        if (!existing.includes(p)) return { changed: false, nextPrincipals: existing };
        const remaining = existing.filter((x) => x !== p);
        if (remaining.length === 0) remaining.push(defaultSentinelPrincipal(cfg));
        return { changed: true, nextPrincipals: remaining };
      });
    },
    async members() {
      const getRes = await apiImpl('GET', policyUrl);
      if (!getRes.ok || !getRes.json) {
        throw new Error(`deny policy get HTTP ${getRes.status}`);
      }
      const { existing } = locateTargetRule(getRes.json);
      return existing.filter((p) => p.startsWith('principal://') && !isSentinelPrincipal(p));
    },
  };
}

// ---- Core operations ----

export function makeApp(
  cfg,
  store = makeStore(cfg),
  group = makeGroup(cfg),
  now = () => Date.now(),
  notifyAlert = (alert) => sendAlertWebhook(cfg, alert),
  denyPolicy = makeDenyPolicyBackend(cfg),
) {
  const currentMonth = () => new Date(now()).toISOString().slice(0, 7);

  function resolveDocPrincipal(d) {
    if (!d || typeof d !== 'object') return null;
    if (d.principal) {
      const parsed = parseUserPrincipal(String(d.principal));
      if (parsed) return parsed;
    }
    return parseUserPrincipal(String(d.user || ''));
  }

  function resolveBackendAction(principalInfo) {
    const backend = cfg.enforcementBackend || 'cloud_identity_group';
    if (backend === 'iam_deny_policy') {
      return { kind: 'deny_policy', target: principalInfo.principal };
    }
    if (backend === 'auto') {
      if (principalInfo.kind === 'wif') {
        return { kind: 'deny_policy', target: principalInfo.principal };
      }
      return { kind: 'group', target: principalInfo.email };
    }
    if (principalInfo.kind === 'google') {
      return { kind: 'group', target: principalInfo.email };
    }
    return null;
  }

  async function enforceAdd(principalInfo) {
    const route = resolveBackendAction(principalInfo);
    if (!route) {
      log('WARNING', 'wif_principal_requires_deny_policy_backend', {
        user: principalInfo.display,
        enforcementBackend: cfg.enforcementBackend || 'cloud_identity_group',
      });
      return false;
    }
    if (route.kind === 'deny_policy') {
      await denyPolicy.add(route.target);
    } else {
      await group.add(route.target);
    }
    return true;
  }

  async function enforceRemove(principalInfo) {
    const route = resolveBackendAction(principalInfo);
    if (!route) return;
    if (route.kind === 'deny_policy') {
      await denyPolicy.remove(route.target);
    } else {
      await group.remove(route.target);
    }
  }

  async function safeNotify(alert) {
    if (!cfg.alertWebhookUrl) return;
    try {
      await notifyAlert(alert);
    } catch (err) {
      log('WARNING', 'alert_webhook_failed', {
        alertEvent: alert.event,
        user: alert.user,
        error: String((err && err.message) || err),
      });
    }
  }

  async function limits(principalInfo) {
    const p = typeof principalInfo === 'string' ? parseUserPrincipal(principalInfo) : principalInfo;
    if (!p) return { capUsd: cfg.monthlyCapUsd, exempt: false };
    let o = await store.get('overrides', p.docKey);
    if (!o && p.docKey !== p.display) {
      o = await store.get('overrides', p.display);
    }
    o = o || {};
    const isExempt =
      cfg.exempt.has(p.display.toLowerCase()) ||
      cfg.exempt.has(p.principal.toLowerCase()) ||
      cfg.exempt.has(p.docKey.toLowerCase()) ||
      o.exempt === true;
    return {
      capUsd: o.monthlyCapUsd > 0 ? o.monthlyCapUsd : cfg.monthlyCapUsd,
      exempt: isExempt,
    };
  }

  async function block(docId, principalInfo, state, extra, capUsd) {
    await store.patch('usage', docId, {
      state,
      blockedAt: new Date(now()),
      groupSynced: false,
      enforced: cfg.enforce,
      ...extra,
    });
    const eventName = state === STATES.CAPPED ? 'user_capped' : 'user_cooldown';
    log('NOTICE', eventName, { user: principalInfo.display, principalKind: principalInfo.kind, enforced: cfg.enforce });
    await safeNotify({
      event: eventName,
      user: principalInfo.display,
      percent: 100,
      monthlyCapUsd: capUsd,
      mode: cfg.enforce ? 'enforce' : 'monitor',
      ...(cfg.itContactEmail ? { itContactEmail: cfg.itContactEmail } : {}),
    });
    if (!cfg.enforce) return;
    try {
      const synced = await enforceAdd(principalInfo);
      if (synced) {
        await store.patch('usage', docId, { groupSynced: true });
      }
    } catch (err) {
      // Left as groupSynced=false; /sweep retries.
      log('ERROR', 'enforcement_add_failed', { user: principalInfo.display, principalKind: principalInfo.kind, error: String(err.message) });
    }
  }

  async function release(docId, principalInfo, reason) {
    if (cfg.enforce) await enforceRemove(principalInfo);
    await store.patch('usage', docId, { state: STATES.OK, groupSynced: true, cooldownUntil: undefined, releasedAt: new Date(now()) });
    log('NOTICE', 'user_released', { user: principalInfo.display, principalKind: principalInfo.kind, reason });
  }

  async function handleEntry(entry) {
    const u = parseLogEntry(entry, cfg);
    if (u.skip) return { counted: false, reason: u.skip };
    const nowMinute = Math.floor(now() / 60_000);
    const total = await store.addUsage(u, nowMinute);
    if (total === null) return { counted: false, reason: 'duplicate' };
    if (u.month !== currentMonth()) return { counted: true };

    const principalInfo = parseUserPrincipal(u.principal) || parseUserPrincipal(u.email);
    const docId = `${u.month}_${u.docKey}`;
    const [doc, lim] = await Promise.all([store.get('usage', docId), limits(principalInfo)]);
    const buckets = doc?.vb || {};
    const cutoff = nowMinute - cfg.velocityWindowMin;
    let windowUsd = 0;
    const stale = {};
    for (const [k, v] of Object.entries(buckets)) {
      const minute = Number(k.slice(1));
      if (minute > cutoff) windowUsd += Number(v) || 0;
      else stale[`vb.${k}`] = undefined;
    }
    if (Object.keys(stale).length > 30) await store.patch('usage', docId, stale);

    const decision = evaluate(
      { usd: total, prevUsd: total - u.usd, windowUsd, state: doc?.state, capUsd: lim.capUsd, exempt: lim.exempt },
      cfg,
    );
    for (const pct of decision.newAlerts) {
      log('NOTICE', 'spend_alert', { user: u.email, percent: pct, capUsd: lim.capUsd });
      await safeNotify({
        event: 'spend_alert',
        user: u.email,
        percent: pct,
        monthlyCapUsd: lim.capUsd,
        mode: cfg.enforce ? 'enforce' : 'monitor',
        ...(cfg.itContactEmail ? { itContactEmail: cfg.itContactEmail } : {}),
      });
    }
    if (decision.action === 'cap') {
      await block(docId, principalInfo, STATES.CAPPED, { cooldownUntil: undefined }, lim.capUsd);
    }
    if (decision.action === 'cooldown') {
      await block(docId, principalInfo, STATES.COOLDOWN, { cooldownUntil: new Date(now() + cfg.cooldownMin * 60_000) }, lim.capUsd);
    }
    return { counted: true, action: decision.action };
  }

  // Read-only single-user current UTC month status for optional GET /me endpoint.
  async function getMe(identity, headers = {}) {
    const basePrincipal = parseUserPrincipal(identity);
    if (!basePrincipal) return null;
    const month = currentMonth();

    let resolvedPrincipal = basePrincipal;
    let doc = null;

    if (basePrincipal.kind === 'google') {
      const headerWif = extractOptionalIapWifId(headers);
      const wifCandidate =
        headerWif && (!headerWif.email || headerWif.email === basePrincipal.email)
          ? headerWif
          : cfg.wifPoolId
            ? parseUserPrincipal(
                `principal://iam.googleapis.com/locations/global/workforcePools/${cfg.wifPoolId}/subject/${basePrincipal.email}`
              )
            : null;
      if (wifCandidate) {
        const [wifDoc, googDoc] = await Promise.all([
          store.get('usage', `${month}_${wifCandidate.docKey}`),
          store.get('usage', `${month}_${basePrincipal.docKey}`),
        ]);
        if (wifDoc || (!googDoc && (headerWif || cfg.enforcementBackend === 'iam_deny_policy'))) {
          resolvedPrincipal = wifCandidate;
          doc = wifDoc;
        } else {
          doc = googDoc;
        }
      } else {
        doc = await store.get('usage', `${month}_${basePrincipal.docKey}`);
      }
    } else {
      doc = await store.get('usage', `${month}_${basePrincipal.docKey}`);
    }

    const lim = await limits(resolvedPrincipal);
    const usd = Number((Number(doc?.usd) || 0).toFixed(4));
    const capUsd = lim.capUsd;
    const percent = capUsd > 0 ? Number(((usd / capUsd) * 100).toFixed(1)) : 0;
    return {
      user: resolvedPrincipal.display,
      principal: resolvedPrincipal.principal,
      principalKind: resolvedPrincipal.kind,
      month,
      usd,
      wtu: Math.round(Number(doc?.wtu) || 0),
      tokens: Math.round(Number(doc?.tokens) || 0),
      calls: Math.round(Number(doc?.calls) || 0),
      capUsd,
      percent,
      state: doc?.state || STATES.OK,
      mode: cfg.enforce ? 'enforce' : 'monitor',
      exempt: lim.exempt,
      cooldownUntil: doc?.cooldownUntil || null,
      updatedAt: doc?.updatedAt || null,
      ...(cfg.itContactEmail ? { itContactEmail: cfg.itContactEmail } : {}),
    };
  }

  // Writes status/service so dashboards can show the mode, the default cap and when
  // the service last ran. Best effort: a failure here never blocks metering.
  async function heartbeat() {
    try {
      await store.patch('status', 'service', {
        mode: cfg.enforce ? 'enforce' : 'monitor',
        enforcementBackend: cfg.enforcementBackend || 'cloud_identity_group',
        monthlyCapUsd: cfg.monthlyCapUsd,
        velocityCapUsd: cfg.velocityCapUsd,
        costBasis: cfg.costBasis,
        updatedAt: new Date(now()),
      });
    } catch (err) {
      log('WARNING', 'status_write_failed', { error: String(err.message) });
    }
  }

  // Lifts expired cooldowns and top-ups, retries failed enforcement adds, closes old months.
  async function sweep() {
    await heartbeat();
    const month = currentMonth();
    const result = { released: 0, retried: 0, closed: 0, errors: 0 };
    for (const d of await store.blockedDocs()) {
      const principalInfo = resolveDocPrincipal(d);
      if (!principalInfo || !/^\d{4}-\d{2}$/.test(d.month || '')) continue;
      const docKey = d.docKey || principalInfo.docKey;
      const docId = `${d.month}_${docKey}`;
      // One bad account (for example a deleted user) must not stop the rest.
      try {
        if (d.month !== month) {
          await store.patch('usage', docId, { state: STATES.CLOSED });
          result.closed += 1;
          continue;
        }
        const lim = await limits(principalInfo);
        const underCap = lim.exempt || (d.usd || 0) < lim.capUsd;
        const cooldownOver = d.state === STATES.COOLDOWN && Date.parse(d.cooldownUntil || '') <= now();
        if (underCap && (d.state === STATES.CAPPED || cooldownOver)) {
          await release(docId, principalInfo, d.state === STATES.CAPPED ? 'cap_raised' : 'cooldown_over');
          result.released += 1;
        } else if (!underCap && cooldownOver) {
          await store.patch('usage', docId, { state: STATES.CAPPED, cooldownUntil: undefined });
        } else if (cfg.enforce && d.groupSynced === false) {
          const synced = await enforceAdd(principalInfo);
          if (synced) {
            await store.patch('usage', docId, { groupSynced: true });
            result.retried += 1;
          }
        }
      } catch (err) {
        result.errors += 1;
        log('ERROR', 'sweep_user_failed', { user: principalInfo.display, error: String(err.message) });
      }
    }
    return result;
  }

  // Monthly reset: anyone enforced without a block in the current month is let back in.
  async function reset() {
    const swept = await sweep();
    const month = currentMonth();
    let removed = 0;
    const backend = cfg.enforcementBackend || 'cloud_identity_group';
    if (cfg.enforce) {
      if (backend === 'cloud_identity_group' || backend === 'auto') {
        for (const email of await group.members()) {
          if (!EMAIL_RE.test(email)) continue;
          try {
            const d = await store.get('usage', `${month}_${email}`);
            if (d?.state === STATES.CAPPED || d?.state === STATES.COOLDOWN) continue;
            await group.remove(email);
            log('NOTICE', 'user_released', { user: email, reason: 'monthly_reset' });
            removed += 1;
          } catch (err) {
            swept.errors += 1;
            log('ERROR', 'reset_user_failed', { user: email, error: String(err.message) });
          }
        }
      }
      if (backend === 'iam_deny_policy' || backend === 'auto') {
        for (const principal of await denyPolicy.members()) {
          const p = parseUserPrincipal(principal);
          if (!p) continue;
          try {
            const d = await store.get('usage', `${month}_${p.docKey}`);
            if (d?.state === STATES.CAPPED || d?.state === STATES.COOLDOWN) continue;
            await denyPolicy.remove(p.principal);
            log('NOTICE', 'user_released', { user: p.display, principalKind: p.kind, reason: 'monthly_reset' });
            removed += 1;
          } catch (err) {
            swept.errors += 1;
            log('ERROR', 'reset_user_failed', { user: p.display, error: String(err.message) });
          }
        }
      }
    }
    return { ...swept, removed };
  }

  return { handleEntry, sweep, reset, heartbeat, getMe };
}

// ---- HTTP server ----

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('too large'), { tooLarge: true })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function makeServer(app) {
  // Authentication is done by Cloud Run IAM (deploy with --no-allow-unauthenticated
  // and --ingress=internal for Pub/Sub + Scheduler; enable --iap on a separate
  // Load Balancer / Cloud Run IAP route if exposing optional GET /me).
  // TODO(security): if exposed outside Cloud Run IAM/IAP, verify Pub/Sub OIDC tokens
  // and cryptographic x-goog-iap-jwt-assertion signatures before trusting headers,
  // and add per-IP/per-user rate limiting at Cloud Armor or the HTTP handler.
  return http.createServer(async (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      });
      res.end(body ? JSON.stringify(body) : '');
    };
    try {
      const path = (req.url || '').split('?')[0];
      if (req.method === 'GET' && path === '/healthz') return send(200, { ok: true });
      if (req.method === 'GET' && path === '/me') {
        const identity = extractIapUserEmail(req.headers);
        if (!identity) return send(401, { error: 'unauthorized' });
        const status = await app.getMe(identity, req.headers);
        if (!status) return send(401, { error: 'unauthorized' });
        return send(200, status);
      }
      if (req.method !== 'POST') return send(405, { error: 'method not allowed' });
      if (path === '/pubsub') {
        let entry;
        try {
          const envelope = JSON.parse(await readBody(req));
          entry = JSON.parse(Buffer.from(envelope.message.data, 'base64').toString('utf8'));
        } catch (err) {
          // Malformed or oversized messages are acknowledged so Pub/Sub does not retry forever.
          log('WARNING', err.tooLarge ? 'message_too_large_dropped' : 'message_unreadable_dropped');
          return send(204);
        }
        await app.handleEntry(entry);
        return send(204);
      }
      if (path === '/sweep') return send(200, await app.sweep());
      if (path === '/reset') return send(200, await app.reset());
      return send(404, { error: 'not found' });
    } catch (err) {
      // 500 makes Pub/Sub redeliver; the usage write is atomic, so nothing is double-counted.
      log('ERROR', 'request_failed', { error: String(err.message) });
      return send(500, { error: 'internal error' });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { cfg, errors } = loadConfig();
  if (errors.length) {
    log('CRITICAL', 'bad_config', { errors });
    process.exit(1);
  }
  const port = Number(process.env.PORT || 8080);
  // Cloud Run needs 0.0.0.0; anywhere else stay on loopback.
  const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
  const app = makeApp(cfg);
  makeServer(app).listen(port, host, () => {
    log('INFO', 'started', {
      enforce: cfg.enforce,
      enforcementBackend: cfg.enforcementBackend,
      costBasis: cfg.costBasis,
      monthlyCapUsd: cfg.monthlyCapUsd,
    });
    if (process.env.K_SERVICE) app.heartbeat();
  });
}
