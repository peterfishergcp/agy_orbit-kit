// Antigravity per-user spend cap service (server-side cap, no client install).
//
// Flow: Cloud Logging sink -> Pub/Sub push -> this service -> Firestore counters
//       -> Cloud Identity group membership -> IAM deny policy on the project.
//
// Privacy: the service reads only labels.user_id and jsonPayload.metadata.* from
// each log entry. It stores the user's email and usage totals; it never stores
// or logs prompts, code or responses, even when "Prompt and response logging" is
// on and the entry carries them.
//
// Zero npm dependencies: Node 20+ built-ins and Google REST APIs only.

import http from 'node:http';
import { pathToFileURL } from 'node:url';

const STATES = { OK: 'ok', CAPPED: 'capped', COOLDOWN: 'cooldown', CLOSED: 'closed' };
const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,190}$/;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const WEBHOOK_TIMEOUT_MS = 4000;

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

export function extractIapUserEmail(headers = {}) {
  const raw = headers['x-goog-authenticated-user-email'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes(',') || /[\r\n\s]/.test(trimmed)) return null;
  // Standard Google Cloud IAP prefix: "accounts.google.com:user@domain"
  const email = trimmed.replace(/^[a-z0-9.-]+:/i, '').toLowerCase();
  if (!EMAIL_RE.test(email)) return null;
  return email;
}

export function loadConfig(env = process.env) {
  const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
  const webhookCheck = validateWebhookUrl(env.ALERT_WEBHOOK_URL || '');
  const itContactEmail = String(env.IT_CONTACT_EMAIL || '').trim().toLowerCase();
  const cfg = {
    projectId: env.PROJECT_ID || env.GOOGLE_CLOUD_PROJECT || '',
    database: env.FIRESTORE_DB || 'agy-spend-caps',
    groupEmail: (env.CAP_GROUP_EMAIL || '').toLowerCase(),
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
  if (!EMAIL_RE.test(cfg.groupEmail)) errors.push('CAP_GROUP_EMAIL must be a group email');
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
  const rawUser = String(entry.labels?.user_id || '');
  const email = rawUser.replace(/^[a-zA-Z]+:/, '').toLowerCase();
  if (!EMAIL_RE.test(email)) return { skip: 'unattributed_user' };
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
    email,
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
      const usageName = `${root}/usage/${u.month}_${u.email}`;
      const transforms = [
        { fieldPath: 'usd', increment: { doubleValue: u.usd } },
        { fieldPath: 'wtu', increment: { integerValue: String(u.wtu) } },
        { fieldPath: 'tokens', increment: { integerValue: String(u.tokens) } },
        { fieldPath: 'calls', increment: { integerValue: '1' } },
        { fieldPath: 'unpricedCalls', increment: { integerValue: u.priced ? '0' : '1' } },
        { fieldPath: `vb.m${nowMinute}`, increment: { doubleValue: u.usd } },
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ];
      const res = await api('POST', `${base}:commit`, {
        writes: [
          {
            update: { name: `${root}/seen/${u.insertId}`, fields: { expireAt: fsVal(new Date(Date.now() + 86_400_000)) } },
            currentDocument: { exists: false },
          },
          {
            update: { name: usageName, fields: { user: fsVal(u.email), month: fsVal(u.month) } },
            updateMask: { fieldPaths: ['user', 'month'] },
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

// ---- Core operations ----

export function makeApp(
  cfg,
  store = makeStore(cfg),
  group = makeGroup(cfg),
  now = () => Date.now(),
  notifyAlert = (alert) => sendAlertWebhook(cfg, alert),
) {
  const currentMonth = () => new Date(now()).toISOString().slice(0, 7);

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

  async function limits(email) {
    const o = (await store.get('overrides', email)) || {};
    return {
      capUsd: o.monthlyCapUsd > 0 ? o.monthlyCapUsd : cfg.monthlyCapUsd,
      exempt: cfg.exempt.has(email) || o.exempt === true,
    };
  }

  async function block(docId, email, state, extra, capUsd) {
    await store.patch('usage', docId, {
      state,
      blockedAt: new Date(now()),
      groupSynced: false,
      enforced: cfg.enforce,
      ...extra,
    });
    const eventName = state === STATES.CAPPED ? 'user_capped' : 'user_cooldown';
    log('NOTICE', eventName, { user: email, enforced: cfg.enforce });
    await safeNotify({
      event: eventName,
      user: email,
      percent: 100,
      monthlyCapUsd: capUsd,
      mode: cfg.enforce ? 'enforce' : 'monitor',
      ...(cfg.itContactEmail ? { itContactEmail: cfg.itContactEmail } : {}),
    });
    if (!cfg.enforce) return;
    try {
      await group.add(email);
      await store.patch('usage', docId, { groupSynced: true });
    } catch (err) {
      // Left as groupSynced=false; /sweep retries.
      log('ERROR', 'group_add_failed', { user: email, error: String(err.message) });
    }
  }

  async function release(docId, email, reason) {
    if (cfg.enforce) await group.remove(email);
    await store.patch('usage', docId, { state: STATES.OK, groupSynced: true, cooldownUntil: undefined, releasedAt: new Date(now()) });
    log('NOTICE', 'user_released', { user: email, reason });
  }

  async function handleEntry(entry) {
    const u = parseLogEntry(entry, cfg);
    if (u.skip) return { counted: false, reason: u.skip };
    const nowMinute = Math.floor(now() / 60_000);
    const total = await store.addUsage(u, nowMinute);
    if (total === null) return { counted: false, reason: 'duplicate' };
    if (u.month !== currentMonth()) return { counted: true };

    const docId = `${u.month}_${u.email}`;
    const [doc, lim] = await Promise.all([store.get('usage', docId), limits(u.email)]);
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
      await block(docId, u.email, STATES.CAPPED, { cooldownUntil: undefined }, lim.capUsd);
    }
    if (decision.action === 'cooldown') {
      await block(docId, u.email, STATES.COOLDOWN, { cooldownUntil: new Date(now() + cfg.cooldownMin * 60_000) }, lim.capUsd);
    }
    return { counted: true, action: decision.action };
  }

  // Read-only single-user current UTC month status for optional GET /me endpoint.
  async function getMe(email) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) return null;
    const month = currentMonth();
    const docId = `${month}_${cleanEmail}`;
    const [doc, lim] = await Promise.all([store.get('usage', docId), limits(cleanEmail)]);
    const usd = Number((Number(doc?.usd) || 0).toFixed(4));
    const capUsd = lim.capUsd;
    const percent = capUsd > 0 ? Number(((usd / capUsd) * 100).toFixed(1)) : 0;
    return {
      user: cleanEmail,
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
        monthlyCapUsd: cfg.monthlyCapUsd,
        velocityCapUsd: cfg.velocityCapUsd,
        costBasis: cfg.costBasis,
        updatedAt: new Date(now()),
      });
    } catch (err) {
      log('WARNING', 'status_write_failed', { error: String(err.message) });
    }
  }

  // Lifts expired cooldowns and top-ups, retries failed group adds, closes old months.
  async function sweep() {
    await heartbeat();
    const month = currentMonth();
    const result = { released: 0, retried: 0, closed: 0, errors: 0 };
    for (const d of await store.blockedDocs()) {
      if (!EMAIL_RE.test(d.user || '') || !/^\d{4}-\d{2}$/.test(d.month || '')) continue;
      const docId = `${d.month}_${d.user}`;
      // One bad account (for example a deleted user) must not stop the rest.
      try {
        if (d.month !== month) {
          await store.patch('usage', docId, { state: STATES.CLOSED });
          result.closed += 1;
          continue;
        }
        const lim = await limits(d.user);
        const underCap = lim.exempt || (d.usd || 0) < lim.capUsd;
        const cooldownOver = d.state === STATES.COOLDOWN && Date.parse(d.cooldownUntil || '') <= now();
        if (underCap && (d.state === STATES.CAPPED || cooldownOver)) {
          await release(docId, d.user, d.state === STATES.CAPPED ? 'cap_raised' : 'cooldown_over');
          result.released += 1;
        } else if (!underCap && cooldownOver) {
          await store.patch('usage', docId, { state: STATES.CAPPED, cooldownUntil: undefined });
        } else if (cfg.enforce && d.groupSynced === false) {
          await group.add(d.user);
          await store.patch('usage', docId, { groupSynced: true });
          result.retried += 1;
        }
      } catch (err) {
        result.errors += 1;
        log('ERROR', 'sweep_user_failed', { user: d.user, error: String(err.message) });
      }
    }
    return result;
  }

  // Monthly reset: anyone in the group without a block in the current month is let back in.
  async function reset() {
    const swept = await sweep();
    const month = currentMonth();
    let removed = 0;
    if (cfg.enforce) {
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
        const email = extractIapUserEmail(req.headers);
        if (!email) return send(401, { error: 'unauthorized' });
        const status = await app.getMe(email);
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
    log('INFO', 'started', { enforce: cfg.enforce, costBasis: cfg.costBasis, monthlyCapUsd: cfg.monthlyCapUsd });
    if (process.env.K_SERVICE) app.heartbeat();
  });
}
