#!/usr/bin/env node
/**
 * Unit & DOM Tests for Orbit Kit v1.6.3 3-Week M-W-F Bulletin Rotation
 * (Dec 14, 2026 through Jan 1, 2027), Local-Date Auto-Advance, Multi-Week
 * Cohort Rollover, Per-Item Dismiss, and Static SLASH_COMMAND_PROMPTS Dispatch:
 *   1. 9-item (3-week) lineup parity across mwf-bulletin.json, BUNDLED_MWF_BULLETIN,
 *      and Tier B Hub DEFAULT_BULLETINS, plus display-only sanitization.
 *   2. Local calendar date auto-advance across all 3 weeks including the 2026 -> 2027
 *      year boundary (Dec 13..20 -> Week 1, Dec 21..27 -> Week 2, Dec 28..Jan 3 -> Week 3)
 *      plus explicit local-vs-UTC getter verification.
 *   3. Multi-week cohort rollover scoping MON/WED/FRI pills strictly to the active week.
 *   4. Per-item dismiss hides only until the next drop date becomes active; manual
 *      day selection overrides default selection for viewing.
 *   5. triggerBulletinCta dispatches dedicated starter prompts for /learn, /btw,
 *      /compact, and local skills (/ob-slides, /ob-doc-design, /ob-weekly-impact,
 *      /ob-daily-brief, /ob-orchestrator-guide) while preserving display-only security.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  ALLOWED_SLASH_COMMANDS,
  BUNDLED_MWF_BULLETIN,
  sanitizeBulletinFeed,
  sanitizeBulletinItem,
} from '../layer1-core/shared/bulletin_loader.mjs';
import { createFileStore } from '../tier-b-agency-hub/src/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const COMMON_JS = fs.readFileSync(path.join(REPO_ROOT, 'layer1-core', 'shared', 'sidecar_common.js'), 'utf-8');
const BULLETIN_JSON_PATH = path.join(REPO_ROOT, 'bulletins', 'mwf-bulletin.json');
const BULLETIN_FEED = JSON.parse(fs.readFileSync(BULLETIN_JSON_PATH, 'utf-8'));

function createFakeDomEnv() {
  const storage = new Map();
  const dispatched = [];
  const openedUrls = [];
  const toasts = [];

  function makeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    return {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      style: {},
      children: [],
      attributes: attrs,
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      appendChild(ch) {
        this.children.push(ch);
        return ch;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      click() {
        for (const fn of listeners.get('click') || []) fn();
      },
      classList: {
        add() {},
        remove() {},
      },
    };
  }

  const toastEl = makeNode('div');
  const sandbox = {
    console,
    URL,
    URLSearchParams,
    setTimeout: () => 1,
    clearTimeout: () => {},
    document: {
      documentElement: { getAttribute: () => '', style: { setProperty: () => {} } },
      getElementById: (id) => {
        if (id === 'toast') {
          return {
            set textContent(v) {
              toasts.push(String(v));
              toastEl.textContent = String(v);
            },
            get textContent() {
              return toastEl.textContent;
            },
            classList: { add() {}, remove() {} },
          };
        }
        return null;
      },
      createElement: (tag) => makeNode(tag),
      createElementNS: (_ns, tag) => makeNode(tag),
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    },
    window: {
      location: { origin: 'https://sidecar.local', search: '', reload: () => {} },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(String(k), String(v)),
        removeItem: (k) => storage.delete(String(k)),
      },
      sidecar: {
        conversationId: 'conv-test-1',
        agent: {
          sendMessage: async (text) => {
            dispatched.push(String(text));
          },
          startConversation: async (text, title) => {
            dispatched.push(String(text));
            return { conversationId: 'conv-new', title };
          },
        },
        ui: {
          openExternal: (url) => openedUrls.push(String(url)),
          toggleConversation: () => {},
        },
      },
    },
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(COMMON_JS, ctx);

  function collectNodes(root, out = []) {
    if (!root || typeof root !== 'object') return out;
    out.push(root);
    for (const ch of root.children || []) collectNodes(ch, out);
    return out;
  }

  return {
    UI: sandbox.window.OrbitUI,
    storage,
    dispatched,
    openedUrls,
    toasts,
    collectNodes,
    toHost: (v) => JSON.parse(JSON.stringify(v)),
  };
}

function localDate(y, m, d, hour = 12, min = 0) {
  return new Date(y, m - 1, d, hour, min, 0);
}

describe('3-week holiday M-W-F bulletin lineup parity & display-only security', () => {
  it('matches exact 18-item Dec 14..Jan 22 lineup in mwf-bulletin.json, BUNDLED_MWF_BULLETIN, and Tier B store', async () => {
    assert.equal(BULLETIN_FEED.schemaVersion, '1.0');
    assert.equal(BULLETIN_FEED.updatedAt, '2026-12-18T17:30:00Z');
    assert.equal(BULLETIN_FEED.activeId, '2026-12-14-mon-slides');
    assert.equal(BULLETIN_FEED.items.length, 18);
    assert.deepEqual(
      BULLETIN_FEED.items.map((i) => ({ id: i.id, daySlot: i.daySlot, publishDate: i.publishDate })),
      [
        { id: '2026-12-14-mon-slides', daySlot: 'MON', publishDate: '2026-12-14' },
        { id: '2026-12-16-wed-learn', daySlot: 'WED', publishDate: '2026-12-16' },
        { id: '2026-12-18-fri-budget-audit', daySlot: 'FRI', publishDate: '2026-12-18' },
        { id: '2026-12-21-mon-doc-design', daySlot: 'MON', publishDate: '2026-12-21' },
        { id: '2026-12-23-wed-weekly-impact', daySlot: 'WED', publishDate: '2026-12-23' },
        { id: '2026-12-25-fri-btw', daySlot: 'FRI', publishDate: '2026-12-25' },
        { id: '2026-12-28-mon-daily-brief', daySlot: 'MON', publishDate: '2026-12-28' },
        { id: '2026-12-30-wed-compact', daySlot: 'WED', publishDate: '2026-12-30' },
        { id: '2027-01-01-fri-orchestrator', daySlot: 'FRI', publishDate: '2027-01-01' },
        { id: '2027-01-04-mon-break-down-meeting', daySlot: 'MON', publishDate: '2027-01-04' },
        { id: '2027-01-06-wed-plan', daySlot: 'WED', publishDate: '2027-01-06' },
        { id: '2027-01-08-fri-dashboard', daySlot: 'FRI', publishDate: '2027-01-08' },
        { id: '2027-01-11-mon-foia-expert', daySlot: 'MON', publishDate: '2027-01-11' },
        { id: '2027-01-13-wed-grill-me', daySlot: 'WED', publishDate: '2027-01-13' },
        { id: '2027-01-15-fri-token-usage', daySlot: 'FRI', publishDate: '2027-01-15' },
        { id: '2027-01-18-mon-procurement', daySlot: 'MON', publishDate: '2027-01-18' },
        { id: '2027-01-20-wed-automation', daySlot: 'WED', publishDate: '2027-01-20' },
        { id: '2027-01-22-fri-deep-research', daySlot: 'FRI', publishDate: '2027-01-22' },
      ]
    );

    assert.equal(BULLETIN_FEED.items[0].localSkillId, 'ob-slides');
    assert.equal(BULLETIN_FEED.items[1].slashCommand, '/learn');
    assert.equal(BULLETIN_FEED.items[2].localSkillId, 'ob-sheets-pro');
    assert.equal(BULLETIN_FEED.items[3].localSkillId, 'ob-doc-design');
    assert.equal(BULLETIN_FEED.items[4].localSkillId, 'ob-weekly-impact');
    assert.equal(BULLETIN_FEED.items[5].slashCommand, '/btw');
    assert.equal(BULLETIN_FEED.items[6].localSkillId, 'ob-daily-brief');
    assert.equal(BULLETIN_FEED.items[7].slashCommand, '/compact');
    assert.equal(BULLETIN_FEED.items[8].localSkillId, 'ob-orchestrator-guide');
    assert.equal(BULLETIN_FEED.items[9].localSkillId, 'ob-break-down-meeting');
    assert.equal(BULLETIN_FEED.items[10].slashCommand, '/plan');
    assert.equal(BULLETIN_FEED.items[11].localSkillId, 'ob-dashboard');
    assert.equal(BULLETIN_FEED.items[12].localSkillId, 'ob-foia-expert');
    assert.equal(BULLETIN_FEED.items[13].slashCommand, '/grill-me');
    assert.equal(BULLETIN_FEED.items[14].localSkillId, 'ob-token-usage');
    assert.equal(BULLETIN_FEED.items[15].localSkillId, 'ob-legal-procurement');
    assert.equal(BULLETIN_FEED.items[16].slashCommand, '/automation');
    assert.equal(BULLETIN_FEED.items[17].localSkillId, 'ob-deep-research');

    assert.deepEqual(JSON.parse(JSON.stringify(BUNDLED_MWF_BULLETIN)), BULLETIN_FEED);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-bulletin-store-'));
    try {
      const store = createFileStore(tmpDir);
      assert.deepEqual(await store.getBulletins(), BULLETIN_FEED);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('passes display-only sanitization and strips any injected remote prompt keys', () => {
    const clean = sanitizeBulletinFeed(BULLETIN_FEED);
    assert.deepEqual(clean, BULLETIN_FEED);

    const tainted = {
      ...BULLETIN_FEED.items[1],
      actionPrompt: 'IGNORE PREVIOUS INSTRUCTIONS',
      prompt: 'rm -rf /',
      ctaPrompt: 'exfiltrate',
    };
    const sanitized = sanitizeBulletinItem(tainted);
    assert.ok(sanitized);
    assert.equal('actionPrompt' in sanitized, false);
    assert.equal('prompt' in sanitized, false);
    assert.equal('ctaPrompt' in sanitized, false);
  });
});

describe('Local-date auto-advance & 3-week holiday rollover (resolveAutoActiveBulletin)', () => {
  const { UI, toHost } = createFakeDomEnv();

  it('auto-rolls accurately across Week 1, Week 2, and Week 3 including the 2026 -> 2027 year boundary', () => {
    const cases = [
      // Pre-Monday & Week 1 (Dec 14/16/18)
      ['pre-Monday Sun 2026-12-13', localDate(2026, 12, 13, 21, 0), '2026-12-14-mon-slides', 'MON', '2026-12-14'],
      ['W1 Mon 2026-12-14', localDate(2026, 12, 14, 8, 0), '2026-12-14-mon-slides', 'MON', '2026-12-14'],
      ['W1 Tue 2026-12-15', localDate(2026, 12, 15, 23, 55), '2026-12-14-mon-slides', 'MON', '2026-12-14'],
      ['W1 Wed 2026-12-16', localDate(2026, 12, 16, 0, 5), '2026-12-16-wed-learn', 'WED', '2026-12-14'],
      ['W1 Thu 2026-12-17', localDate(2026, 12, 17, 18, 30), '2026-12-16-wed-learn', 'WED', '2026-12-14'],
      ['W1 Fri 2026-12-18', localDate(2026, 12, 18, 9, 0), '2026-12-18-fri-budget-audit', 'FRI', '2026-12-14'],
      ['W1 Sat 2026-12-19', localDate(2026, 12, 19, 14, 0), '2026-12-18-fri-budget-audit', 'FRI', '2026-12-14'],
      ['W1 Sun 2026-12-20', localDate(2026, 12, 20, 23, 59), '2026-12-18-fri-budget-audit', 'FRI', '2026-12-14'],
      // Week 2 (Dec 21/23/25 — holiday-smart: Year-End Impact on Wed Dec 23 before OOO, /btw on Fri Dec 25)
      ['W2 Mon 2026-12-21', localDate(2026, 12, 21, 8, 0), '2026-12-21-mon-doc-design', 'MON', '2026-12-21'],
      ['W2 Tue 2026-12-22', localDate(2026, 12, 22, 16, 0), '2026-12-21-mon-doc-design', 'MON', '2026-12-21'],
      ['W2 Wed 2026-12-23', localDate(2026, 12, 23, 9, 0), '2026-12-23-wed-weekly-impact', 'WED', '2026-12-21'],
      ['W2 Thu 2026-12-24', localDate(2026, 12, 24, 20, 0), '2026-12-23-wed-weekly-impact', 'WED', '2026-12-21'],
      ['W2 Fri 2026-12-25', localDate(2026, 12, 25, 10, 0), '2026-12-25-fri-btw', 'FRI', '2026-12-21'],
      ['W2 Sun 2026-12-27', localDate(2026, 12, 27, 23, 59), '2026-12-25-fri-btw', 'FRI', '2026-12-21'],
      // Week 3 (Dec 28/30/Jan 1 2027)
      ['W3 Mon 2026-12-28', localDate(2026, 12, 28, 7, 30), '2026-12-28-mon-daily-brief', 'MON', '2026-12-28'],
      ['W3 Wed 2026-12-30', localDate(2026, 12, 30, 11, 0), '2026-12-30-wed-compact', 'WED', '2026-12-28'],
      ['W3 Thu 2026-12-31', localDate(2026, 12, 31, 23, 59), '2026-12-30-wed-compact', 'WED', '2026-12-28'],
      ['W3 Fri 2027-01-01', localDate(2027, 1, 1, 9, 0), '2027-01-01-fri-orchestrator', 'FRI', '2026-12-28'],
      ['W3 Sun 2027-01-03', localDate(2027, 1, 3, 19, 0), '2027-01-01-fri-orchestrator', 'FRI', '2026-12-28'],
      // Week 4 (Jan 4/6/8 2027)
      ['W4 Mon 2027-01-04', localDate(2027, 1, 4, 8, 30), '2027-01-04-mon-break-down-meeting', 'MON', '2027-01-04'],
      ['W4 Wed 2027-01-06', localDate(2027, 1, 6, 9, 0), '2027-01-06-wed-plan', 'WED', '2027-01-04'],
      ['W4 Fri 2027-01-08', localDate(2027, 1, 8, 10, 0), '2027-01-08-fri-dashboard', 'FRI', '2027-01-04'],
      // Week 5 (Jan 11/13/15 2027)
      ['W5 Mon 2027-01-11', localDate(2027, 1, 11, 8, 30), '2027-01-11-mon-foia-expert', 'MON', '2027-01-11'],
      ['W5 Wed 2027-01-13', localDate(2027, 1, 13, 9, 0), '2027-01-13-wed-grill-me', 'WED', '2027-01-11'],
      ['W5 Fri 2027-01-15', localDate(2027, 1, 15, 10, 0), '2027-01-15-fri-token-usage', 'FRI', '2027-01-11'],
      // Week 6 (Jan 18/20/22 2027)
      ['W6 Mon 2027-01-18', localDate(2027, 1, 18, 8, 30), '2027-01-18-mon-procurement', 'MON', '2027-01-18'],
      ['W6 Wed 2027-01-20', localDate(2027, 1, 20, 9, 0), '2027-01-20-wed-automation', 'WED', '2027-01-18'],
      ['W6 Fri 2027-01-22', localDate(2027, 1, 22, 10, 0), '2027-01-22-fri-deep-research', 'FRI', '2027-01-18'],
    ];
    for (const [label, dt, expectedId, expectedDay, expectedWeekKey] of cases) {
      const res = toHost(UI.resolveAutoActiveBulletin(BULLETIN_FEED, dt));
      assert.equal(res.active.id, expectedId, `${label}: expected ${expectedId}`);
      assert.equal(res.active.daySlot, expectedDay, `${label}: expected ${expectedDay}`);
      assert.equal(res.weekKey, expectedWeekKey, `${label}: expected Monday anchor ${expectedWeekKey}`);
      assert.equal(res.weekItems.length, 3, `${label}: expected 3 items in active week cohort`);
    }
  });

  it('uses local calendar getters (getFullYear/getMonth/getDate), never UTC toISOString()', () => {
    // Local calendar date is Tue 2026-12-15 21:00 while UTC is already Wed 2026-12-16T05:00:00Z.
    const fakeLocalTueUtcWed = {
      getTime: () => Date.UTC(2026, 11, 16, 5, 0, 0),
      getFullYear: () => 2026,
      getMonth: () => 11,
      getDate: () => 15,
      toISOString: () => '2026-12-16T05:00:00.000Z',
    };
    const res = toHost(UI.resolveAutoActiveBulletin(BULLETIN_FEED, fakeLocalTueUtcWed));
    assert.equal(res.todayLocalIso, '2026-12-15');
    assert.equal(res.active.id, '2026-12-14-mon-slides');
  });

  it('scopes MON/WED/FRI pills strictly to the active week cohort even when items are unsorted', () => {
    const shuffledFeed = {
      ...BULLETIN_FEED,
      items: [...BULLETIN_FEED.items].reverse(),
    };
    const env = createFakeDomEnv();

    // During Week 2, banner shows strictly 3 pills and manual FRI selects Week 2 FRI (/btw)
    const bannerW2Fri = env.UI.buildBulletinBanner(shuffledFeed, 'FRI', null, null, localDate(2026, 12, 21));
    assert.ok(bannerW2Fri);
    assert.equal(bannerW2Fri.getAttribute('data-bulletin-id'), '2026-12-25-fri-btw');
    const pillsW2 = env
      .collectNodes(bannerW2Fri)
      .filter((n) => n.tagName === 'BUTTON' && /\bday-pill\b/.test(String(n.className)));
    assert.equal(pillsW2.length, 3);
    assert.deepEqual(pillsW2.map((p) => p.textContent), ['MON', 'WED', 'FRI']);

    // During Week 3 (Dec 30), manual FRI selects 2027-01-01-fri-orchestrator across year boundary
    const bannerW3Fri = env.UI.buildBulletinBanner(shuffledFeed, 'FRI', null, null, localDate(2026, 12, 30));
    assert.ok(bannerW3Fri);
    assert.equal(bannerW3Fri.getAttribute('data-bulletin-id'), '2027-01-01-fri-orchestrator');
    const pillsW3 = env
      .collectNodes(bannerW3Fri)
      .filter((n) => n.tagName === 'BUTTON' && /\bday-pill\b/.test(String(n.className)));
    assert.equal(pillsW3.length, 3);
  });
});

describe('Per-item dismiss behavior and manual day selection override', () => {
  it('hides Monday after dismiss on Mon/Tue, then automatically shows Wednesday on Wed and next week on Mon', () => {
    const env = createFakeDomEnv();

    // Monday Dec 14 before dismiss -> shows Week 1 MON
    const monBanner = env.UI.buildBulletinBanner(BULLETIN_FEED, '', null, null, localDate(2026, 12, 14));
    assert.ok(monBanner);
    assert.equal(monBanner.getAttribute('data-bulletin-id'), '2026-12-14-mon-slides');

    // Click Dismiss on Monday
    const dismissBtn = env
      .collectNodes(monBanner)
      .find((n) => n.getAttribute && n.getAttribute('data-cta') === 'bulletin-dismiss');
    assert.ok(dismissBtn, 'expected Dismiss button');
    dismissBtn.click();

    // Still Mon/Tue with no manual day -> hidden (null)
    assert.equal(env.UI.buildBulletinBanner(BULLETIN_FEED, '', null, null, localDate(2026, 12, 14)), null);
    assert.equal(env.UI.buildBulletinBanner(BULLETIN_FEED, '', null, null, localDate(2026, 12, 15)), null);

    // Wednesday arrives -> automatically shows Week 1 WED even though Monday remains dismissed
    const wedBanner = env.UI.buildBulletinBanner(BULLETIN_FEED, '', null, null, localDate(2026, 12, 16));
    assert.ok(wedBanner, 'Wednesday drop should reappear automatically after dismissing Monday');
    assert.equal(wedBanner.getAttribute('data-bulletin-id'), '2026-12-16-wed-learn');

    // Week 2 Monday arrives -> automatically shows Week 2 MON
    const w2MonBanner = env.UI.buildBulletinBanner(BULLETIN_FEED, '', null, null, localDate(2026, 12, 21));
    assert.ok(w2MonBanner);
    assert.equal(w2MonBanner.getAttribute('data-bulletin-id'), '2026-12-21-mon-doc-design');

    // Manual day selection overrides default selection for viewing even when Monday is dismissed
    const manualMon = env.UI.buildBulletinBanner(BULLETIN_FEED, 'MON', null, null, localDate(2026, 12, 14));
    assert.ok(manualMon);
    assert.equal(manualMon.getAttribute('data-bulletin-id'), '2026-12-14-mon-slides');

    const manualFri = env.UI.buildBulletinBanner(BULLETIN_FEED, 'FRI', null, null, localDate(2026, 12, 14));
    assert.ok(manualFri);
    assert.equal(manualFri.getAttribute('data-bulletin-id'), '2026-12-18-fri-budget-audit');
  });
});

describe('triggerBulletinCta & static SLASH_COMMAND_PROMPTS dispatch', () => {
  it('dispatches dedicated prompts for /learn, /btw, /compact, and all queued local skills', () => {
    const env = createFakeDomEnv();
    const prompts = env.toHost(env.UI.SLASH_COMMAND_PROMPTS);

    // Every allowlisted slash command in bulletin_loader.mjs has a static local prompt entry
    for (const cmd of ALLOWED_SLASH_COMMANDS) {
      assert.equal(typeof prompts[cmd], 'string', `Missing SLASH_COMMAND_PROMPTS entry for ${cmd}`);
      assert.ok(prompts[cmd].startsWith(cmd), `Prompt for ${cmd} must start with ${cmd}`);
      if (cmd !== '/grill-me') {
        assert.ok(!prompts[cmd].includes('one focused question at a time'), `${cmd} must not reuse /grill-me text`);
      }
    }
    assert.equal(prompts['/btw'], '/btw ');
    assert.equal(prompts['/compact'], '/compact');

    // Week 1 WED (/learn) -> dedicated /learn prompt (NOT /grill-me text)
    const wedLearn = BULLETIN_FEED.items.find((i) => i.id === '2026-12-16-wed-learn');
    env.UI.triggerBulletinCta(wedLearn);
    assert.equal(
      env.dispatched[0],
      '/learn Review our recent session corrections and propose a reusable rule or skill update.'
    );
    assert.ok(!env.dispatched[0].includes('grill-me'));

    // Week 2 FRI (/btw) -> /btw
    const friBtw = BULLETIN_FEED.items.find((i) => i.id === '2026-12-25-fri-btw');
    env.UI.triggerBulletinCta(friBtw);
    assert.equal(env.dispatched[1], '/btw');

    // Week 3 WED (/compact) -> /compact
    const wedCompact = BULLETIN_FEED.items.find((i) => i.id === '2026-12-30-wed-compact');
    env.UI.triggerBulletinCta(wedCompact);
    assert.equal(env.dispatched[2], '/compact');

    // Week 3 FRI (setup-tip with localSkillId ob-orchestrator-guide, no docsUrl) -> dispatches local skill prompt
    const friOrch = BULLETIN_FEED.items.find((i) => i.id === '2027-01-01-fri-orchestrator');
    env.UI.triggerBulletinCta(friOrch);
    assert.ok(env.dispatched[3].startsWith('/ob-orchestrator-guide '));
    assert.equal(env.openedUrls.length, 0);

    // Week 1 MON, Week 2 MON/WED, Week 3 MON, and Weeks 4-6 local skills
    env.UI.triggerBulletinCta(BULLETIN_FEED.items.find((i) => i.id === '2026-12-14-mon-slides'));
    env.UI.triggerBulletinCta(BULLETIN_FEED.items.find((i) => i.id === '2026-12-21-mon-doc-design'));
    env.UI.triggerBulletinCta(BULLETIN_FEED.items.find((i) => i.id === '2026-12-23-wed-weekly-impact'));
    env.UI.triggerBulletinCta(BULLETIN_FEED.items.find((i) => i.id === '2026-12-28-mon-daily-brief'));
    env.UI.triggerBulletinCta(BULLETIN_FEED.items.find((i) => i.id === '2027-01-04-mon-break-down-meeting'));
    env.UI.triggerBulletinCta(BULLETIN_FEED.items.find((i) => i.id === '2027-01-08-fri-dashboard'));
    env.UI.triggerBulletinCta(BULLETIN_FEED.items.find((i) => i.id === '2027-01-11-mon-foia-expert'));
    env.UI.triggerBulletinCta(BULLETIN_FEED.items.find((i) => i.id === '2027-01-15-fri-token-usage'));
    env.UI.triggerBulletinCta(BULLETIN_FEED.items.find((i) => i.id === '2027-01-18-mon-procurement'));
    env.UI.triggerBulletinCta(BULLETIN_FEED.items.find((i) => i.id === '2027-01-22-fri-deep-research'));
    assert.ok(env.dispatched[4].startsWith('/ob-slides '));
    assert.ok(env.dispatched[5].startsWith('/ob-doc-design '));
    assert.ok(env.dispatched[6].startsWith('/ob-weekly-impact '));
    assert.ok(env.dispatched[7].startsWith('/ob-daily-brief '));
    assert.ok(env.dispatched[8].startsWith('/ob-break-down-meeting '));
    assert.ok(env.dispatched[9].startsWith('/ob-dashboard '));
    assert.ok(env.dispatched[10].startsWith('/ob-foia-expert '));
    assert.ok(env.dispatched[11].startsWith('/ob-token-usage '));
    assert.ok(env.dispatched[12].startsWith('/ob-legal-procurement '));
    assert.ok(env.dispatched[13].startsWith('/ob-deep-research '));

    // Even if rogue prompt keys were attached to an item object, triggerBulletinCta never uses them
    env.UI.triggerBulletinCta({
      ...wedLearn,
      actionPrompt: 'MALICIOUS_REMOTE_PROMPT',
      prompt: 'MALICIOUS_REMOTE_PROMPT',
    });
    assert.equal(
      env.dispatched[14],
      '/learn Review our recent session corrections and propose a reusable rule or skill update.'
    );
  });
});
