import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  loadConfig,
  parseUserPrincipal,
  parseLogEntry,
  evaluate,
  makeApp,
  makeServer,
  makeDenyPolicyBackend,
  validateWebhookUrl,
  extractIapUserEmail,
  sendAlertWebhook,
  DENY_POLICY_SENTINEL_SUBJECT,
  DENY_POLICY_PRINCIPAL_WARN_THRESHOLD,
} from '../server.mjs';

const env = {
  PROJECT_ID: 'demo-project',
  CAP_GROUP_EMAIL: 'agy-spend-capped@example.edu',
  MONTHLY_CAP_USD: '10',
  VELOCITY_CAP_USD: '4',
  VELOCITY_WINDOW_MIN: '5',
  COOLDOWN_MIN: '60',
  ENFORCEMENT_MODE: 'enforce',
};
const { cfg } = loadConfig(env);
const LOG = 'projects/demo-project/logs/businessaicode.googleapis.com%2Finference_response';
const T0 = Date.parse('2026-12-10T12:00:00Z');

let seq = 0;
function entry(usd, over = {}) {
  seq += 1;
  return {
    logName: LOG,
    insertId: `id${seq}`,
    timestamp: new Date(T0).toISOString(),
    labels: { user_id: 'user:Alice@Example.edu' },
    jsonPayload: {
      metadata: { quotaUnitsConsumedWtu: '22036', estimatedPaygCostUsd: usd, totalTokenCount: '128025' },
      output: { candidates: [{ messages: [{ content: 'SECRET PROMPT TEXT' }] }] },
    },
    ...over,
  };
}

// In-memory stand-ins for Firestore and the Cloud Identity group.
function fakes() {
  const docs = new Map();
  const members = new Set();
  const setPath = (obj, path, v) => {
    const parts = path.split('.');
    let node = obj;
    for (const p of parts.slice(0, -1)) node = node[p] ??= {};
    if (v === undefined) delete node[parts.at(-1)];
    else node[parts.at(-1)] = v instanceof Date ? v.toISOString() : v;
  };
  const store = {
    async addUsage(u, minute) {
      if (docs.has(`seen/${u.insertId}`)) return null;
      docs.set(`seen/${u.insertId}`, {});
      const docKey = u.docKey || u.email;
      const key = `usage/${u.month}_${docKey}`;
      const d = docs.get(key) || {
        user: u.email,
        month: u.month,
        docKey,
        principal: u.principal || `principal://goog/subject/${u.email}`,
        principalKind: u.principalKind || 'google',
        usd: 0,
        wtu: 0,
        tokens: 0,
        calls: 0,
        vb: {},
      };
      d.usd += u.usd; d.wtu += u.wtu; d.tokens += u.tokens; d.calls += 1;
      d.vb[`m${minute}`] = (d.vb[`m${minute}`] || 0) + u.usd;
      docs.set(key, d);
      return d.usd;
    },
    async get(coll, id) { return docs.get(`${coll}/${id}`) || null; },
    async patch(coll, id, fields) {
      const d = docs.get(`${coll}/${id}`) || {};
      for (const [k, v] of Object.entries(fields)) setPath(d, k, v);
      docs.set(`${coll}/${id}`, d);
    },
    async blockedDocs() {
      return [...docs.entries()].filter(([k, d]) => k.startsWith('usage/') && ['capped', 'cooldown'].includes(d.state)).map(([, d]) => d);
    },
  };
  const group = {
    async add(e) { members.add(e); },
    async remove(e) { members.delete(e); },
    async members() { return [...members]; },
  };
  return { docs, members, store, group };
}

function httpGet(port, pathWithQuery, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathWithQuery, method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, headers: res.headers, body: text ? JSON.parse(text) : null });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('config validation rejects missing values', () => {
  assert.ok(loadConfig({}).errors.length >= 3);
  assert.equal(loadConfig(env).errors.length, 0);
  assert.equal(loadConfig({ ...env, ENFORCEMENT_MODE: '' }).cfg.enforce, false);
});

test('parseLogEntry reads only user and metadata', () => {
  const u = parseLogEntry(entry(0.0440727), cfg);
  assert.equal(u.email, 'alice@example.edu');
  assert.equal(u.usd, 0.0440727);
  assert.equal(u.wtu, 22036);
  assert.equal(u.tokens, 128025);
  assert.equal(u.month, '2026-12');
  assert.ok(!JSON.stringify(u).includes('SECRET'));
});

test('parseLogEntry skips other logs, unknown users and bad ids', () => {
  assert.equal(parseLogEntry(entry(1, { logName: 'projects/x/logs/other' }), cfg).skip, 'other_log');
  assert.equal(parseLogEntry(entry(1, { labels: { user_id: 'unknown' } }), cfg).skip, 'unattributed_user');
  assert.equal(parseLogEntry(entry(1, { labels: { user_id: 'user:a/b@x.edu' } }), cfg).skip, 'unattributed_user');
  assert.equal(parseLogEntry(entry(1, { insertId: '../x' }), cfg).skip, 'bad_insert_id');
  assert.equal(parseLogEntry(null, cfg).skip, 'not_an_entry');
});

test('cost basis and fallbacks', () => {
  const noCost = entry(undefined);
  delete noCost.jsonPayload.metadata.estimatedPaygCostUsd;
  assert.deepEqual([parseLogEntry(noCost, cfg).usd, parseLogEntry(noCost, cfg).priced], [0, false]);
  const withRate = { ...cfg, fallbackUsdPerMillionWtu: 2 };
  assert.ok(Math.abs(parseLogEntry({ ...noCost, insertId: 'r1' }, withRate).usd - 0.044072) < 1e-9);
  const e = entry(0.5);
  e.jsonPayload.metadata.actualOverageChargeUsd = 0.2;
  assert.equal(parseLogEntry(e, { ...cfg, costBasis: 'overage' }).usd, 0.2);
  assert.equal(parseLogEntry(entry(0.5), { ...cfg, costBasis: 'overage' }).usd, 0);
  assert.equal(parseLogEntry(entry(-5), cfg).usd, 0);
});

test('evaluate thresholds', () => {
  const base = { prevUsd: 0, windowUsd: 0, state: undefined, capUsd: 10, exempt: false };
  assert.deepEqual(evaluate({ ...base, usd: 4 }, cfg), { action: 'none', newAlerts: [] });
  assert.deepEqual(evaluate({ ...base, usd: 5 }, cfg).newAlerts, [50]);
  assert.deepEqual(evaluate({ ...base, prevUsd: 5, usd: 9 }, cfg).newAlerts, [80]);
  assert.deepEqual(evaluate({ ...base, prevUsd: 9, usd: 9.5 }, cfg).newAlerts, []);
  assert.deepEqual(evaluate({ ...base, usd: 11 }, cfg).newAlerts, [50, 80]);
  assert.equal(evaluate({ ...base, usd: 10 }, cfg).action, 'cap');
  assert.equal(evaluate({ ...base, usd: 10, state: 'capped' }, cfg).action, 'none');
  assert.equal(evaluate({ ...base, usd: 4, windowUsd: 4 }, cfg).action, 'cooldown');
  assert.equal(evaluate({ ...base, usd: 4, windowUsd: 4, state: 'cooldown' }, cfg).action, 'none');
  assert.equal(evaluate({ ...base, usd: 99, exempt: true }, cfg).action, 'none');
});

test('cap flow: count, dedupe, block, top-up release', async () => {
  const f = fakes();
  const app = makeApp({ ...cfg, velocityCapUsd: 0 }, f.store, f.group, () => T0);
  const first = entry(6);
  assert.deepEqual(await app.handleEntry(first), { counted: true, action: 'none' });
  assert.deepEqual(await app.handleEntry(first), { counted: false, reason: 'duplicate' });
  assert.equal(f.members.size, 0);
  assert.equal((await app.handleEntry(entry(5))).action, 'cap');
  assert.ok(f.members.has('alice@example.edu'));
  const doc = f.docs.get('usage/2026-12_alice@example.edu');
  assert.equal(doc.state, 'capped');
  assert.equal(doc.usd, 11);
  assert.equal((await app.sweep()).released, 0);
  f.docs.set('overrides/alice@example.edu', { monthlyCapUsd: 20 });
  assert.equal((await app.sweep()).released, 1);
  assert.equal(f.members.size, 0);
  assert.equal(doc.state, 'ok');
});

test('velocity cooldown lifts after the window, monitor mode never touches the group', async () => {
  const f = fakes();
  let t = T0;
  const app = makeApp(cfg, f.store, f.group, () => t);
  assert.equal((await app.handleEntry(entry(4.5))).action, 'cooldown');
  assert.ok(f.members.has('alice@example.edu'));
  t = T0 + 30 * 60_000;
  assert.equal((await app.sweep()).released, 0);
  t = T0 + 61 * 60_000;
  assert.equal((await app.sweep()).released, 1);
  assert.equal(f.members.size, 0);

  const m = fakes();
  const monitor = makeApp({ ...cfg, enforce: false }, m.store, m.group, () => T0);
  assert.equal((await monitor.handleEntry(entry(50))).action, 'cap');
  assert.equal(m.members.size, 0);
  assert.equal(m.docs.get('usage/2026-12_alice@example.edu').enforced, false);
});

test('exempt users are metered but never blocked', async () => {
  const f = fakes();
  const app = makeApp({ ...cfg, exempt: new Set(['alice@example.edu']) }, f.store, f.group, () => T0);
  assert.equal((await app.handleEntry(entry(500))).action, 'none');
  assert.equal(f.members.size, 0);
});

test('monthly reset releases last month, keeps this month', async () => {
  const f = fakes();
  let t = T0;
  const app = makeApp({ ...cfg, velocityCapUsd: 0 }, f.store, f.group, () => t);
  await app.handleEntry(entry(12));
  f.members.add('bob@example.edu'); // capped by hand or by last month
  assert.equal((await app.reset()).removed, 1);
  assert.deepEqual([...f.members], ['alice@example.edu']);
  t = Date.parse('2027-01-01T00:05:00Z');
  const r = await app.reset();
  assert.equal(r.closed, 1);
  assert.equal(r.removed, 1);
  assert.equal(f.members.size, 0);
});

test('sweep keeps going when one account fails', async () => {
  const f = fakes();
  const app = makeApp({ ...cfg, velocityCapUsd: 0 }, f.store, f.group, () => T0);
  f.docs.set('usage/2026-12_gone@example.edu', { user: 'gone@example.edu', month: '2026-12', usd: 99, state: 'capped', groupSynced: false });
  f.docs.set('usage/2026-12_carol@example.edu', { user: 'carol@example.edu', month: '2026-12', usd: 1, state: 'capped', groupSynced: true });
  f.members.add('carol@example.edu');
  const realAdd = f.group.add;
  f.group.add = async (e) => { if (e.startsWith('gone@')) throw new Error('group add HTTP 404'); return realAdd(e); };
  const r = await app.sweep();
  assert.equal(r.errors, 1);
  assert.equal(r.released, 1);
  assert.ok(!f.members.has('carol@example.edu'));
});

test('sweep records the service mode and default cap for dashboards', async () => {
  const f = fakes();
  await makeApp({ ...cfg, enforce: false }, f.store, f.group, () => T0).sweep();
  const st = f.docs.get('status/service');
  assert.equal(st.mode, 'monitor');
  assert.equal(st.monthlyCapUsd, 10);
  assert.equal(st.updatedAt, new Date(T0).toISOString());
  await makeApp(cfg, f.store, f.group, () => T0).sweep();
  assert.equal(f.docs.get('status/service').mode, 'enforce');
});

test('validateWebhookUrl allows https public hooks and rejects http, file, metadata, and private IPs', () => {
  assert.equal(validateWebhookUrl('').ok, true);
  assert.equal(validateWebhookUrl('https://hooks.agency.example.gov/spend-alerts').ok, true);
  for (const bad of [
    'http://hooks.agency.example.gov/spend-alerts',
    'file:///etc/passwd',
    'https://169.254.169.254/computeMetadata/v1/',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://localhost/hook',
    'https://127.0.0.1:8443/hook',
    'https://10.0.0.5/hook',
    'https://192.168.1.10/hook',
    'https://user:pass@hooks.agency.example.gov/hook',
    'not-a-url',
  ]) {
    assert.equal(validateWebhookUrl(bad).ok, false, `expected reject for ${bad}`);
  }
  const badCfg = loadConfig({ ...env, ALERT_WEBHOOK_URL: 'http://insecure.example.gov/hook' });
  assert.ok(badCfg.errors.some((e) => e.includes('https://')));
  const badEmail = loadConfig({ ...env, IT_CONTACT_EMAIL: 'not an email' });
  assert.ok(badEmail.errors.some((e) => e.includes('IT_CONTACT_EMAIL')));
});

test('webhook alerting fires on 50%, 80%, user_capped, and user_cooldown with metadata-only payload and fail-open resilience', async () => {
  const delivered = [];
  const { cfg: alertCfg, errors } = loadConfig({
    ...env,
    VELOCITY_CAP_USD: '0',
    ALERT_WEBHOOK_URL: 'https://hooks.agency.example.gov/alerts',
    IT_CONTACT_EMAIL: 'ai-helpdesk@example.edu',
  });
  assert.equal(errors.length, 0);

  const mockFetch = async (url, opts) => {
    delivered.push({ url, method: opts.method, redirect: opts.redirect, body: JSON.parse(opts.body) });
    return { ok: true, status: 200 };
  };

  const f = fakes();
  const app = makeApp(alertCfg, f.store, f.group, () => T0, (alert) => sendAlertWebhook(alertCfg, alert, mockFetch));

  await app.handleEntry(entry(5.5)); // crosses 50%
  await app.handleEntry(entry(3.0)); // crosses 80% (8.5)
  await app.handleEntry(entry(2.0)); // crosses 100% -> user_capped (10.5)

  assert.equal(delivered.length, 3);
  assert.deepEqual(
    delivered.map((d) => [d.body.event, d.body.percent, d.body.user, d.body.monthlyCapUsd, d.body.mode, d.body.itContactEmail]),
    [
      ['spend_alert', 50, 'alice@example.edu', 10, 'enforce', 'ai-helpdesk@example.edu'],
      ['spend_alert', 80, 'alice@example.edu', 10, 'enforce', 'ai-helpdesk@example.edu'],
      ['user_capped', 100, 'alice@example.edu', 10, 'enforce', 'ai-helpdesk@example.edu'],
    ],
  );
  // Zero prompts, code, or responses in any webhook payload; redirect: manual enforced
  for (const d of delivered) {
    assert.equal(d.redirect, 'manual');
    assert.equal(JSON.stringify(d.body).includes('SECRET'), false);
    assert.deepEqual(Object.keys(d.body).sort(), ['event', 'itContactEmail', 'mode', 'monthlyCapUsd', 'percent', 'user']);
  }

  // Velocity cooldown also notifies webhook with event='user_cooldown'
  const cdEvents = [];
  const cdCfg = { ...alertCfg, velocityCapUsd: 4 };
  const fCd = fakes();
  const cdApp = makeApp(cdCfg, fCd.store, fCd.group, () => T0, async (alert) => { cdEvents.push(alert); });
  await cdApp.handleEntry(entry(4.5));
  assert.equal(cdEvents.length, 1);
  assert.equal(cdEvents[0].event, 'user_cooldown');
  assert.equal(cdEvents[0].percent, 100);

  // Fail-open: webhook failure (throw or HTTP 500) must NEVER block metering or enforcement
  const fFail = fakes();
  const failFetch = async () => { throw new Error('webhook timeout'); };
  const failApp = makeApp(alertCfg, fFail.store, fFail.group, () => T0, (alert) => sendAlertWebhook(alertCfg, alert, failFetch));
  const res = await failApp.handleEntry(entry(12));
  assert.deepEqual(res, { counted: true, action: 'cap' });
  assert.ok(fFail.members.has('alice@example.edu'));
});

test('GET /me enforces IAP x-goog-authenticated-user-email (401 fail-closed) and isolates single-user current UTC month totals', async () => {
  assert.equal(extractIapUserEmail({}), null);
  assert.equal(extractIapUserEmail({ 'x-goog-authenticated-user-email': 'not-an-email' }), null);
  assert.equal(extractIapUserEmail({ 'x-goog-authenticated-user-email': 'accounts.google.com:Alice@Example.edu' }), 'alice@example.edu');

  const f = fakes();
  const { cfg: meCfg } = loadConfig({ ...env, VELOCITY_CAP_USD: '0', IT_CONTACT_EMAIL: 'it-help@example.edu' });
  const app = makeApp(meCfg, f.store, f.group, () => T0);

  // Seed Alice and Bob in current month, plus Alice in a previous month
  await app.handleEntry(entry(8.5, { labels: { user_id: 'user:alice@example.edu' } }));
  await app.handleEntry(entry(99.0, { labels: { user_id: 'user:bob@example.edu' } }));
  f.docs.set('usage/2026-11_alice@example.edu', { user: 'alice@example.edu', month: '2026-11', usd: 50, state: 'closed' });
  f.docs.set('overrides/bob@example.edu', { monthlyCapUsd: 200 });

  const srv = makeServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();

  try {
    // Missing / malformed header -> 401 fail-closed
    const rMissing = await httpGet(port, '/me');
    assert.equal(rMissing.status, 401);
    assert.equal(rMissing.headers['cache-control'], 'no-store');
    assert.equal(rMissing.headers['x-content-type-options'], 'nosniff');

    const rBad = await httpGet(port, '/me', { 'x-goog-authenticated-user-email': 'accounts.google.com:../bad' });
    assert.equal(rBad.status, 401);

    // Authenticated Alice sees ONLY Alice's current UTC month totals even if ?user=bob@example.edu is passed
    const rAlice = await httpGet(port, '/me?user=bob@example.edu', {
      'x-goog-authenticated-user-email': 'accounts.google.com:Alice@Example.edu',
    });
    assert.equal(rAlice.status, 200);
    assert.equal(rAlice.body.user, 'alice@example.edu');
    assert.equal(rAlice.body.month, '2026-12');
    assert.equal(rAlice.body.usd, 8.5);
    assert.equal(rAlice.body.capUsd, 10);
    assert.equal(rAlice.body.percent, 85);
    assert.equal(rAlice.body.state, 'ok');
    assert.equal(rAlice.body.mode, 'enforce');
    assert.equal(rAlice.body.itContactEmail, 'it-help@example.edu');
    assert.equal(JSON.stringify(rAlice.body).includes('bob@example.edu'), false);

    // Authenticated Bob gets Bob's override cap ($200)
    const rBob = await httpGet(port, '/me', { 'x-goog-authenticated-user-email': 'bob@example.edu' });
    assert.equal(rBob.status, 200);
    assert.equal(rBob.body.user, 'bob@example.edu');
    assert.equal(rBob.body.usd, 99);
    assert.equal(rBob.body.capUsd, 200);
    assert.equal(rBob.body.percent, 49.5);

    // New user with no usage doc yet returns clean $0 / state ok
    const rNew = await httpGet(port, '/me', { 'x-goog-authenticated-user-email': 'accounts.google.com:carol@example.edu' });
    assert.equal(rNew.status, 200);
    assert.equal(rNew.body.user, 'carol@example.edu');
    assert.equal(rNew.body.usd, 0);
    assert.equal(rNew.body.percent, 0);
    assert.equal(rNew.body.state, 'ok');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('parseUserPrincipal parses standard Google and WIF principals and rejects malformed values', () => {
  const g1 = parseUserPrincipal('user:Alice@Agency.gov');
  assert.deepEqual(g1, {
    kind: 'google',
    principal: 'principal://goog/subject/alice@agency.gov',
    poolId: null,
    subject: 'alice@agency.gov',
    email: 'alice@agency.gov',
    display: 'alice@agency.gov',
    docKey: 'alice@agency.gov',
  });

  const g2 = parseUserPrincipal('principal://goog/subject/Bob@Agency.gov');
  assert.equal(g2.kind, 'google');
  assert.equal(g2.docKey, 'bob@agency.gov');

  const wEmail = parseUserPrincipal(
    'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/Alice@Agency.gov'
  );
  assert.deepEqual(wEmail, {
    kind: 'wif',
    principal: 'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/Alice@Agency.gov',
    poolId: 'state-entra',
    subject: 'Alice@Agency.gov',
    email: 'alice@agency.gov',
    display: 'alice@agency.gov',
    docKey: 'wif_state-entra_alice@agency.gov',
  });

  const wOid = parseUserPrincipal(
    'principal://iam.googleapis.com/locations/global/workforcePools/state-okta/subject/9b1deb4d-3b7d-4bad-9bdd'
  );
  assert.equal(wOid.kind, 'wif');
  assert.equal(wOid.poolId, 'state-okta');
  assert.equal(wOid.subject, '9b1deb4d-3b7d-4bad-9bdd');
  assert.equal(wOid.email, '');
  assert.equal(wOid.display, '9b1deb4d-3b7d-4bad-9bdd');
  assert.equal(wOid.docKey, 'wif_state-okta_9b1deb4d-3b7d-4bad-9bdd');

  for (const bad of [
    '',
    null,
    'unknown',
    'user:a/b@agency.gov',
    'principal://iam.googleapis.com/locations/global/workforcePools/bad_pool/subject/alice@agency.gov',
    'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/a/b',
    'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/..',
    'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/',
    'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/alice bob',
    'principalSet://iam.googleapis.com/locations/global/workforcePools/state-entra/group/g1',
  ]) {
    assert.equal(parseUserPrincipal(bad), null, `expected null for ${String(bad)}`);
  }
});

test('loadConfig validates ENFORCEMENT_BACKEND, optional CAP_GROUP_EMAIL for iam_deny_policy, DENY_POLICY_ID, and WIF_POOL_ID', () => {
  // Default backend remains cloud_identity_group and requires CAP_GROUP_EMAIL
  const def = loadConfig(env);
  assert.equal(def.errors.length, 0);
  assert.equal(def.cfg.enforcementBackend, 'cloud_identity_group');
  assert.equal(def.cfg.denyPolicyId, 'agy-spend-cap-deny');

  // iam_deny_policy does NOT require CAP_GROUP_EMAIL
  const wifCfg = loadConfig({
    PROJECT_ID: 'demo-project',
    MONTHLY_CAP_USD: '25',
    ENFORCEMENT_MODE: 'enforce',
    ENFORCEMENT_BACKEND: 'iam_deny_policy',
    DENY_POLICY_ID: 'custom-wif-deny',
    WIF_POOL_ID: 'state-entra',
  });
  assert.equal(wifCfg.errors.length, 0);
  assert.equal(wifCfg.cfg.enforcementBackend, 'iam_deny_policy');
  assert.equal(wifCfg.cfg.denyPolicyId, 'custom-wif-deny');
  assert.equal(wifCfg.cfg.wifPoolId, 'state-entra');

  // auto requires CAP_GROUP_EMAIL
  const autoNoGroup = loadConfig({
    PROJECT_ID: 'demo-project',
    MONTHLY_CAP_USD: '25',
    ENFORCEMENT_BACKEND: 'auto',
  });
  assert.ok(autoNoGroup.errors.some((e) => e.includes('CAP_GROUP_EMAIL')));

  // Invalid backend / policy id / pool id rejected
  assert.ok(loadConfig({ ...env, ENFORCEMENT_BACKEND: 'bogus' }).errors.some((e) => e.includes('ENFORCEMENT_BACKEND')));
  assert.ok(loadConfig({ ...env, DENY_POLICY_ID: 'BAD/ID' }).errors.some((e) => e.includes('DENY_POLICY_ID')));
  assert.ok(loadConfig({ ...env, WIF_POOL_ID: 'BAD_POOL' }).errors.some((e) => e.includes('WIF_POOL_ID')));
});

test('WIF log parsing and WIF GET /me header resolution (including fail-closed 401)', async () => {
  const wifPrincipal = 'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/Dana@Agency.gov';
  const wifOidPrincipal = 'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/oid-abc-123';

  assert.equal(
    extractIapUserEmail({ 'x-goog-authenticated-user-email': `accounts.google.com:${wifPrincipal}` }),
    wifPrincipal
  );
  assert.equal(
    extractIapUserEmail({ 'x-goog-authenticated-user-email': `sts.google.com:${wifPrincipal}` }),
    wifPrincipal
  );
  assert.equal(extractIapUserEmail({ 'x-goog-authenticated-user-email': wifPrincipal }), wifPrincipal);
  assert.equal(
    extractIapUserEmail({ 'x-goog-authenticated-user-email': 'sts.google.com:principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/a/b' }),
    null
  );

  const { cfg: wifCfg, errors } = loadConfig({
    PROJECT_ID: 'demo-project',
    MONTHLY_CAP_USD: '20',
    ENFORCEMENT_MODE: 'monitor',
    ENFORCEMENT_BACKEND: 'iam_deny_policy',
    WIF_POOL_ID: 'state-entra',
  });
  assert.equal(errors.length, 0);

  const parsed = parseLogEntry(entry(7.5, { labels: { user_id: wifPrincipal } }), wifCfg);
  assert.equal(parsed.principalKind, 'wif');
  assert.equal(parsed.principal, wifPrincipal);
  assert.equal(parsed.email, 'dana@agency.gov');
  assert.equal(parsed.docKey, 'wif_state-entra_dana@agency.gov');

  const f = fakes();
  const app = makeApp(wifCfg, f.store, f.group, () => T0);
  await app.handleEntry(entry(7.5, { labels: { user_id: wifPrincipal } }));
  await app.handleEntry(entry(12.0, { labels: { user_id: wifOidPrincipal } }));

  const srv = makeServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  try {
    // 1. Direct WIF principal in x-goog-authenticated-user-email
    const rDirect = await httpGet(port, '/me', {
      'x-goog-authenticated-user-email': `sts.google.com:${wifPrincipal}`,
    });
    assert.equal(rDirect.status, 200);
    assert.equal(rDirect.body.user, 'dana@agency.gov');
    assert.equal(rDirect.body.principalKind, 'wif');
    assert.equal(rDirect.body.usd, 7.5);
    assert.equal(rDirect.body.percent, 37.5);

    // 2. Standard IAP email header matched via WIF_POOL_ID
    const rPoolEmail = await httpGet(port, '/me', {
      'x-goog-authenticated-user-email': 'accounts.google.com:dana@agency.gov',
    });
    assert.equal(rPoolEmail.status, 200);
    assert.equal(rPoolEmail.body.principalKind, 'wif');
    assert.equal(rPoolEmail.body.usd, 7.5);

    // 3. Opaque WIF OID correlated via x-goog-authenticated-user-id alongside email header
    const rOid = await httpGet(port, '/me', {
      'x-goog-authenticated-user-email': 'accounts.google.com:oid-user@agency.gov',
      'x-goog-authenticated-user-id': `sts.google.com:${wifOidPrincipal}`,
    });
    assert.equal(rOid.status, 200);
    assert.equal(rOid.body.user, 'oid-abc-123');
    assert.equal(rOid.body.principalKind, 'wif');
    assert.equal(rOid.body.usd, 12);

    // 4. Malformed WIF principal -> fail-closed 401
    const rMalformed = await httpGet(port, '/me', {
      'x-goog-authenticated-user-email': 'sts.google.com:principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/..',
    });
    assert.equal(rMalformed.status, 401);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('makeDenyPolicyBackend handles etag optimistic concurrency, 409 retry, sentinel preservation, limit warning, and members()', async () => {
  const { cfg: wifCfg } = loadConfig({
    PROJECT_ID: 'demo-project',
    MONTHLY_CAP_USD: '10',
    ENFORCEMENT_MODE: 'enforce',
    ENFORCEMENT_BACKEND: 'iam_deny_policy',
    DENY_POLICY_ID: 'agy-spend-cap-deny',
    WIF_POOL_ID: 'state-entra',
  });
  const sentinel = `principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/${DENY_POLICY_SENTINEL_SUBJECT}`;
  const aliceWif = 'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/alice@agency.gov';
  const bobWif = 'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/bob@agency.gov';

  let etagNum = 1;
  let forceConflictOnce = true;
  let storedPolicy = {
    name: 'policies/cloudresourcemanager.googleapis.com%2Fprojects%2Fdemo-project/denypolicies/agy-spend-cap-deny',
    etag: 'etag-1',
    displayName: 'Antigravity per-user spend cap (WIF)',
    rules: [
      {
        denyRule: {
          deniedPrincipals: [sentinel],
          deniedPermissions: ['businessaicode.googleapis.com/locations.generateContent'],
        },
      },
    ],
  };
  const calls = [];
  const fakeApi = async (method, url, body) => {
    calls.push({ method, url, etag: body?.etag });
    assert.equal(
      url,
      'https://iam.googleapis.com/v2/policies/cloudresourcemanager.googleapis.com%2Fprojects%2Fdemo-project/denypolicies/agy-spend-cap-deny'
    );
    if (method === 'GET') {
      return { status: 200, ok: true, json: structuredClone(storedPolicy) };
    }
    if (method === 'PUT') {
      if (forceConflictOnce) {
        forceConflictOnce = false;
        etagNum += 1;
        storedPolicy.etag = `etag-${etagNum}`;
        return { status: 409, ok: false, json: { error: { message: 'etag mismatch' } } };
      }
      assert.equal(body.etag, storedPolicy.etag, 'PUT must send current etag');
      etagNum += 1;
      storedPolicy = { ...structuredClone(body), etag: `etag-${etagNum}` };
      return { status: 200, ok: true, json: { name: 'operations/mock-op', done: true } };
    }
    throw new Error(`unexpected method ${method}`);
  };

  const backend = makeDenyPolicyBackend(wifCfg, fakeApi);

  // Add Alice -> hits 409 conflict on first PUT, retries GET with new etag, succeeds on 2nd PUT
  await backend.add(aliceWif);
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 2);
  assert.deepEqual(storedPolicy.rules[0].denyRule.deniedPrincipals, [sentinel, aliceWif]);

  // Idempotent add -> no extra PUT
  const putsBefore = calls.filter((c) => c.method === 'PUT').length;
  await backend.add(aliceWif);
  assert.equal(calls.filter((c) => c.method === 'PUT').length, putsBefore);

  // Add Bob and verify members() excludes sentinel
  await backend.add(bobWif);
  assert.deepEqual(await backend.members(), [aliceWif, bobWif]);

  // Remove Alice and Bob -> sentinel stays intact so deniedPrincipals is NEVER empty
  await backend.remove(aliceWif);
  await backend.remove(bobWif);
  assert.deepEqual(storedPolicy.rules[0].denyRule.deniedPrincipals, [sentinel]);
  assert.deepEqual(await backend.members(), []);

  // Even if policy somehow had ONLY aliceWif (no sentinel), removing aliceWif inserts default sentinel
  storedPolicy.rules[0].denyRule.deniedPrincipals = [aliceWif];
  await backend.remove(aliceWif);
  assert.deepEqual(storedPolicy.rules[0].denyRule.deniedPrincipals, [sentinel]);

  // Approaching IAM deny principal limit logs a WARNING
  const crowded = [sentinel];
  for (let i = 0; i < DENY_POLICY_PRINCIPAL_WARN_THRESHOLD - 1; i += 1) {
    crowded.push(`principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/user${i}@agency.gov`);
  }
  storedPolicy.rules[0].denyRule.deniedPrincipals = crowded;
  const origWrite = process.stdout.write;
  const logged = [];
  process.stdout.write = (chunk) => { logged.push(String(chunk)); return true; };
  try {
    await backend.add(bobWif);
  } finally {
    process.stdout.write = origWrite;
  }
  assert.ok(
    logged.some((line) => line.includes('deny_policy_principal_limit_approaching')),
    'should log WARNING when deniedPrincipals reaches limit threshold'
  );
});

test('auto mixed-fleet mode routes Google users to Cloud Identity group and WIF users to IAM v2 deny policy across cap, sweep, and reset', async () => {
  const { cfg: autoCfg, errors } = loadConfig({
    ...env,
    VELOCITY_CAP_USD: '0',
    ENFORCEMENT_BACKEND: 'auto',
    DENY_POLICY_ID: 'agy-spend-cap-deny',
    WIF_POOL_ID: 'state-entra',
  });
  assert.equal(errors.length, 0);

  const f = fakes();
  const deniedPrincipals = new Set();
  const fakeDenyPolicy = {
    async add(p) { deniedPrincipals.add(p); },
    async remove(p) { deniedPrincipals.delete(p); },
    async members() { return [...deniedPrincipals]; },
  };

  let t = T0;
  const app = makeApp(autoCfg, f.store, f.group, () => t, undefined, fakeDenyPolicy);
  const wifUser = 'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/erin@agency.gov';
  const staleWif = 'principal://iam.googleapis.com/locations/global/workforcePools/state-entra/subject/stale@agency.gov';

  // Cap one Google user and one WIF user
  assert.equal((await app.handleEntry(entry(12, { labels: { user_id: 'user:alice@example.edu' } }))).action, 'cap');
  assert.equal((await app.handleEntry(entry(12, { labels: { user_id: wifUser } }))).action, 'cap');

  assert.deepEqual([...f.members], ['alice@example.edu'], 'Google user routed to Cloud Identity group');
  assert.deepEqual([...deniedPrincipals], [wifUser], 'WIF user routed to IAM v2 deny policy');

  // Override raises WIF user's cap -> sweep releases WIF user from deny policy only
  f.docs.set('overrides/erin@agency.gov', { monthlyCapUsd: 50 });
  const sw = await app.sweep();
  assert.equal(sw.released, 1);
  assert.equal(deniedPrincipals.size, 0);
  assert.deepEqual([...f.members], ['alice@example.edu']);

  // Seed a stale WIF principal in deny policy and a stale Google user in group -> reset cleans both
  deniedPrincipals.add(staleWif);
  f.members.add('stale-google@example.edu');
  const rMid = await app.reset();
  assert.equal(rMid.removed, 2);
  assert.deepEqual([...f.members], ['alice@example.edu']);
  assert.equal(deniedPrincipals.size, 0);

  // Next month rollover closes Alice's prior month doc and removes Alice from group
  t = Date.parse('2027-01-01T00:05:00Z');
  const rNext = await app.reset();
  assert.equal(rNext.closed, 1);
  assert.equal(rNext.removed, 1);
  assert.equal(f.members.size, 0);
});
