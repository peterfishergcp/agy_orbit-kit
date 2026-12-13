#!/usr/bin/env node
/**
 * Unit & DOM Tests for Orbit Kit v1.5.0 M-W-F Bulletin Rotation,
 * Local-Date Auto-Advance, Multi-Week Cohort Rollover, Per-Item Dismiss,
 * and Static SLASH_COMMAND_PROMPTS Dispatch:
 *   1. Dec 14 / Dec 16 / Dec 18, 2026 lineup parity across mwf-bulletin.json,
 *      BUNDLED_MWF_BULLETIN, Tier B Hub DEFAULT_BULLETINS, and synced sidecar copies.
 *   2. Local calendar date auto-advance (Mon/Tue -> MON, Wed/Thu -> WED,
 *      Fri/Sat/Sun -> FRI, pre-Monday -> MON, plus explicit local-vs-UTC check).
 *   3. Multi-week rollover when 2+ weeks exist in items (active week cohort strictly
 *      scopes MON/WED/FRI pills to the active Monday-anchored week).
 *   4. Per-item dismiss hides only until the next drop date becomes active; manual
 *      day selection overrides default selection for viewing.
 *   5. triggerBulletinCta dispatches the dedicated /learn starter prompt from
 *      SLASH_COMMAND_PROMPTS (never /grill-me text) and honors the display-only contract.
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
    const node = {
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
    return node;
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

describe('Dec 14 / Dec 16 / Dec 18, 2026 M-W-F bulletin rotation parity & security', () => {
  it('matches exact Dec 14/16/18 lineup in mwf-bulletin.json, BUNDLED_MWF_BULLETIN, and Tier B store', async () => {
    assert.equal(BULLETIN_FEED.schemaVersion, '1.0');
    assert.equal(BULLETIN_FEED.updatedAt, '2026-12-14T13:00:00Z');
    assert.equal(BULLETIN_FEED.activeId, '2026-12-14-mon-slides');
    assert.deepEqual(
      BULLETIN_FEED.items.map((i) => ({ id: i.id, daySlot: i.daySlot, publishDate: i.publishDate })),
      [
        { id: '2026-12-14-mon-slides', daySlot: 'MON', publishDate: '2026-12-14' },
        { id: '2026-12-16-wed-learn', daySlot: 'WED', publishDate: '2026-12-16' },
        { id: '2026-12-18-fri-budget-audit', daySlot: 'FRI', publishDate: '2026-12-18' },
      ]
    );

    assert.equal(BULLETIN_FEED.items[0].localSkillId, 'ob-slides');
    assert.equal(BULLETIN_FEED.items[1].slashCommand, '/learn');
    assert.equal(BULLETIN_FEED.items[1].docsUrl, 'https://antigravity.google/docs/slash-commands/');
    assert.equal(BULLETIN_FEED.items[2].localSkillId, 'ob-sheets-pro');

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

describe('Local-date auto-advance (resolveAutoActiveBulletin)', () => {
  const { UI, toHost } = createFakeDomEnv();

  it('resolves pre-Monday -> MON, Mon/Tue -> MON, Wed/Thu -> WED, and Fri/Sat/Sun -> FRI', () => {
    const cases = [
      ['pre-Monday Sun 2026-12-13', localDate(2026, 12, 13, 21, 0), '2026-12-14-mon-slides', 'MON'],
      ['Monday 2026-12-14', localDate(2026, 12, 14, 8, 0), '2026-12-14-mon-slides', 'MON'],
      ['Tuesday 2026-12-15', localDate(2026, 12, 15, 23, 55), '2026-12-14-mon-slides', 'MON'],
      ['Wednesday 2026-12-16', localDate(2026, 12, 16, 0, 5), '2026-12-16-wed-learn', 'WED'],
      ['Thursday 2026-12-17', localDate(2026, 12, 17, 18, 30), '2026-12-16-wed-learn', 'WED'],
      ['Friday 2026-12-18', localDate(2026, 12, 18, 9, 0), '2026-12-18-fri-budget-audit', 'FRI'],
      ['Saturday 2026-12-19', localDate(2026, 12, 19, 14, 0), '2026-12-18-fri-budget-audit', 'FRI'],
      ['Sunday 2026-12-20', localDate(2026, 12, 20, 23, 59), '2026-12-18-fri-budget-audit', 'FRI'],
    ];
    for (const [label, dt, expectedId, expectedDay] of cases) {
      const res = toHost(UI.resolveAutoActiveBulletin(BULLETIN_FEED, dt));
      assert.equal(res.active.id, expectedId, `${label}: expected ${expectedId}`);
      assert.equal(res.active.daySlot, expectedDay, `${label}: expected ${expectedDay}`);
      assert.equal(res.weekKey, '2026-12-14', `${label}: expected Monday anchor 2026-12-14`);
      assert.equal(res.weekItems.length, 3, `${label}: expected 3 items in week cohort`);
    }
  });

  it('uses local calendar getters (getFullYear/getMonth/getDate), never UTC toISOString()', () => {
    // Simulate a local timezone where local calendar date is Tue 2026-12-15 21:00
    // while UTC is already Wed 2026-12-16T05:00:00Z.
    const fakeLocalTueUtcWed = {
      getTime: () => Date.UTC(2026, 11, 16, 5, 0, 0),
      getFullYear: () => 2026,
      getMonth: () => 11, // December (0-indexed)
      getDate: () => 15,
      toISOString: () => '2026-12-16T05:00:00.000Z',
    };
    const res = toHost(UI.resolveAutoActiveBulletin(BULLETIN_FEED, fakeLocalTueUtcWed));
    assert.equal(res.todayLocalIso, '2026-12-15');
    assert.equal(res.active.id, '2026-12-14-mon-slides');
  });

  it('rolls over cleanly across multi-week feeds and scopes MON/WED/FRI pills to active week', () => {
    const multiWeekFeed = {
      schemaVersion: '1.0',
      updatedAt: '2026-12-14T13:00:00Z',
      cadence: 'MWF',
      activeId: '2026-12-14-mon-slides',
      items: [
        // Deliberately unsorted to verify chronological week resolution
        BULLETIN_FEED.items[2],
        BULLETIN_FEED.items[0],
        BULLETIN_FEED.items[1],
        {
          id: '2026-12-21-mon-dashboard',
          daySlot: 'MON',
          publishDate: '2026-12-21',
          category: 'skill-drop',
          badge: 'Monday Skill Drop · /ob-dashboard',
          title: 'Build Executive KPI Dashboards Offline',
          summary: 'Create serverless HTML dashboards that open right in Orbit Preview with zero local server setup.',
          ctaLabel: 'Try /ob-dashboard →',
          localSkillId: 'ob-dashboard',
        },
        {
          id: '2026-12-23-wed-compact',
          daySlot: 'WED',
          publishDate: '2026-12-23',
          category: 'slash-command',
          badge: 'Wednesday Tip · /compact',
          title: 'Trim Long Sessions With /compact',
          summary: 'Run /compact when context grows past 150K tokens to keep responses fast and focused.',
          ctaLabel: 'Try /compact →',
          slashCommand: '/compact',
        },
        {
          id: '2026-12-25-fri-weekly-impact',
          daySlot: 'FRI',
          publishDate: '2026-12-25',
          category: 'workflow-recipe',
          badge: 'Friday Recipe · Weekly Impact',
          title: 'Summarize Accomplishments at 3 Altitudes',
          summary: 'Use /ob-weekly-impact to roll up completed tasks into executive, reusable, and velocity highlights.',
          ctaLabel: 'Try /ob-weekly-impact →',
          localSkillId: 'ob-weekly-impact',
        },
      ],
    };

    const w1Fri = toHost(UI.resolveAutoActiveBulletin(multiWeekFeed, localDate(2026, 12, 18)));
    assert.equal(w1Fri.active.id, '2026-12-18-fri-budget-audit');
    assert.equal(w1Fri.weekKey, '2026-12-14');
    assert.deepEqual(
      w1Fri.weekItems.map((i) => i.id),
      ['2026-12-14-mon-slides', '2026-12-16-wed-learn', '2026-12-18-fri-budget-audit']
    );

    const w1Sun = toHost(UI.resolveAutoActiveBulletin(multiWeekFeed, localDate(2026, 12, 20)));
    assert.equal(w1Sun.active.id, '2026-12-18-fri-budget-audit');
    assert.equal(w1Sun.weekKey, '2026-12-14');

    const w2Mon = toHost(UI.resolveAutoActiveBulletin(multiWeekFeed, localDate(2026, 12, 21)));
    assert.equal(w2Mon.active.id, '2026-12-21-mon-dashboard');
    assert.equal(w2Mon.weekKey, '2026-12-21');
    assert.deepEqual(
      w2Mon.weekItems.map((i) => i.id),
      ['2026-12-21-mon-dashboard', '2026-12-23-wed-compact', '2026-12-25-fri-weekly-impact']
    );

    const w2Wed = toHost(UI.resolveAutoActiveBulletin(multiWeekFeed, localDate(2026, 12, 23)));
    assert.equal(w2Wed.active.id, '2026-12-23-wed-compact');
    assert.equal(w2Wed.weekKey, '2026-12-21');

    // Verify rendered banner in Week 2 shows exactly 3 pills and manual FRI selects Week 2 FRI
    const env = createFakeDomEnv();
    const bannerW2Fri = env.UI.buildBulletinBanner(multiWeekFeed, 'FRI', null, null, localDate(2026, 12, 21));
    assert.ok(bannerW2Fri);
    assert.equal(bannerW2Fri.getAttribute('data-bulletin-id'), '2026-12-25-fri-weekly-impact');
    const pills = env.collectNodes(bannerW2Fri).filter((n) => n.tagName === 'BUTTON' && /\bday-pill\b/.test(String(n.className)));
    assert.equal(pills.length, 3);
    assert.deepEqual(pills.map((p) => p.textContent), ['MON', 'WED', 'FRI']);
  });
});

describe('Per-item dismiss behavior and manual day selection override', () => {
  it('hides Monday after dismiss on Mon/Tue, then automatically shows Wednesday on Wed', () => {
    const env = createFakeDomEnv();

    // Monday before dismiss -> shows MON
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

    // Wednesday arrives -> automatically shows WED even though Monday remains dismissed
    const wedBanner = env.UI.buildBulletinBanner(BULLETIN_FEED, '', null, null, localDate(2026, 12, 16));
    assert.ok(wedBanner, 'Wednesday drop should reappear automatically after dismissing Monday');
    assert.equal(wedBanner.getAttribute('data-bulletin-id'), '2026-12-16-wed-learn');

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
  it('dispatches the /learn starter prompt (never /grill-me text) and covers every allowlisted slash command', () => {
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

    // Clicking CTA on Wednesday /learn item dispatches exact /learn prompt
    const wedItem = BULLETIN_FEED.items[1];
    env.UI.triggerBulletinCta(wedItem);
    assert.equal(env.dispatched.length, 1);
    assert.equal(
      env.dispatched[0],
      '/learn Review our recent session corrections and propose a reusable rule or skill update.'
    );
    assert.ok(!env.dispatched[0].includes('grill-me'));
    assert.ok(!env.dispatched[0].includes('one focused question'));

    // Monday /ob-slides and Friday /ob-sheets-pro dispatch their local skill starter prompts
    env.UI.triggerBulletinCta(BULLETIN_FEED.items[0]);
    env.UI.triggerBulletinCta(BULLETIN_FEED.items[2]);
    assert.ok(env.dispatched[1].startsWith('/ob-slides '));
    assert.ok(env.dispatched[2].startsWith('/ob-sheets-pro '));

    // Even if a rogue field were attached to an item object, triggerBulletinCta never uses it
    env.UI.triggerBulletinCta({
      ...wedItem,
      actionPrompt: 'MALICIOUS_REMOTE_PROMPT',
      prompt: 'MALICIOUS_REMOTE_PROMPT',
    });
    assert.equal(
      env.dispatched[3],
      '/learn Review our recent session corrections and propose a reusable rule or skill update.'
    );
  });
});
