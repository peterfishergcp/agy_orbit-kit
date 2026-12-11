#!/usr/bin/env node
/**
 * Unit tests for clean-room /ob-token-simulator (`simulate_tokens.mjs`).
 * Verifies tiered routing, implicit/explicit/multitier caching (1 copy per routed model,
 * non-FSP L1 infra), Provisioned Throughput GSU min-1 + hybrid spillover, FSP 1yr/3yr,
 * >200K long-context tiering on gen3/gen25 Pro vs flat 1M on gen4, budget mode,
 * and strict CSP + zero innerHTML/onclick on generated HTML.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import {
  buildInteractiveHtml,
  formatMarkdown,
  parseArgs,
  parseMix,
  simulate,
} from '../layer2-packs/orbit-pack-gov/skills/ob-token-simulator/scripts/simulate_tokens.mjs';

test('parseArgs and parseMix validate plain-language flags and reject invalid mixes', () => {
  const opts = parseArgs([
    '--users', '250',
    '--asks-per-day', '15',
    '--pages', '20',
    '--mix', '60-30-10',
    '--task', 'rag',
    '--hours', '8',
    '--cache', 'explicit',
    '--pt', 'yes',
    '--fsp', '3yr',
    '--gen', 'gen4',
    '--budget', '25',
    '--user-tokens', '500',
    '--output-tokens', '900',
    '--json',
  ]);
  assert.equal(opts.users, 250);
  assert.equal(opts.pages, 20);
  assert.equal(opts.cache, 'explicit');
  assert.equal(opts.pt, 'yes');
  assert.equal(opts.fsp, '3yr');
  assert.equal(opts.gen, 'gen4');
  assert.equal(opts.budget, 25);
  assert.equal(opts.json, true);

  assert.deepEqual(parseMix('50-35-15'), { S: 50, E: 35, H: 15 });
  assert.throws(() => parseMix('50-50-50'), /sum to 100/i);
  assert.throws(() => parseMix('bad'), /Invalid --mix/i);
});

test('pages convert at 750 tokens/page and --shared-tokens overrides --pages', () => {
  const byPages = simulate({ users: 10, asksPerDay: 10, pages: 20, cache: 'none' });
  assert.equal(byPages.inputs.sharedTokens, 15000);
  assert.equal(byPages.inputs.pagesEquivalent, 20);

  const byShared = simulate({ users: 10, asksPerDay: 10, pages: 20, sharedTokens: 50000, cache: 'none' });
  assert.equal(byShared.inputs.sharedTokens, 50000);
});

test('tiered model routing and caching produce strictly decreasing waterfall vs heavy baseline', () => {
  const res = simulate({
    users: 200,
    asksPerDay: 20,
    pages: 40,
    mix: '50-35-15',
    cache: 'implicit',
    fsp: '1yr',
    gen: 'gen3',
  });
  assert.match(res.disclaimer, /Estimate only, not official Google Cloud pricing/i);
  assert.equal(res.waterfall.length, 4);
  assert.ok(res.waterfall[0].monthlyUsd > res.waterfall[1].monthlyUsd, 'routing saves vs 100% Heavy baseline');
  assert.ok(res.waterfall[1].monthlyUsd > res.waterfall[2].monthlyUsd, 'implicit cache saves vs uncached routing');
  assert.ok(res.waterfall[2].monthlyUsd > res.waterfall[3].monthlyUsd, '1yr FSP saves 10% vs post-cache');
  assert.equal(res.totals.cacheStorageMonthlyUsd, 0, 'implicit cache has $0 storage fee');
});

test('explicit cache charges 1 cache copy per active routed model; multitier separates non-FSP L1 infra', () => {
  const exp3 = simulate({ users: 100, asksPerDay: 20, sharedTokens: 100000, mix: '50-35-15', cache: 'explicit', gen: 'gen3', hours: 10 });
  const exp1 = simulate({ users: 100, asksPerDay: 20, sharedTokens: 100000, mix: '0-100-0', cache: 'explicit', gen: 'gen3', hours: 10 });
  assert.equal(exp3.workload.activeCacheCopies, 3);
  assert.equal(exp1.workload.activeCacheCopies, 1);
  assert.ok(exp3.totals.cacheStorageMonthlyUsd > exp1.totals.cacheStorageMonthlyUsd, '3 routed models require 3 explicit cache copies');

  // Verify FSP discount does NOT apply to non-FSP L1 semantic cache infra
  const mtNone = simulate({ users: 200, asksPerDay: 20, sharedTokens: 30000, cache: 'multitier', fsp: 'none', gen: 'gen3' });
  const mt3yr = simulate({ users: 200, asksPerDay: 20, sharedTokens: 30000, cache: 'multitier', fsp: '3yr', gen: 'gen3' });
  assert.ok(mtNone.totals.l1NonFspMonthlyUsd > 0);
  assert.equal(mtNone.totals.l1NonFspMonthlyUsd, mt3yr.totals.l1NonFspMonthlyUsd, 'L1 semantic cache infra is non-FSP');
  const expectedNet = Math.round((mt3yr.totals.fspEligibleMonthlyUsd * 0.8 + mt3yr.totals.l1NonFspMonthlyUsd) * 100) / 100;
  assert.ok(Math.abs(mt3yr.totals.payGoMonthlyUsd - expectedNet) <= 0.02);
});

test('long-context >200K tiering triggers on gen3 and gen25 Pro, while gen4 stays flat up to 1M', () => {
  const g3Short = simulate({ sharedTokens: 150000, userTokens: 1000, mix: '0-0-100', cache: 'none', gen: 'gen3' });
  const g3Long = simulate({ sharedTokens: 250000, userTokens: 1000, mix: '0-0-100', cache: 'none', gen: 'gen3' });
  assert.equal(g3Short.workload.longContextCliffTriggered, false);
  assert.equal(g3Long.workload.longContextCliffTriggered, true);
  assert.equal(g3Short.tiers[2].effectiveInPer1M, 2.0);
  assert.equal(g3Long.tiers[2].effectiveInPer1M, 4.0);
  assert.equal(g3Long.tiers[2].effectiveOutPer1M, 18.0);

  const g25Long = simulate({ sharedTokens: 250000, userTokens: 1000, mix: '0-0-100', cache: 'none', gen: 'gen25' });
  assert.equal(g25Long.workload.longContextCliffTriggered, true);
  assert.equal(g25Long.tiers[2].effectiveInPer1M, 2.5);
  assert.equal(g25Long.tiers[2].effectiveOutPer1M, 15.0);

  const g4Long = simulate({ sharedTokens: 500000, userTokens: 1000, mix: '0-0-100', cache: 'none', gen: 'gen4' });
  assert.equal(g4Long.workload.longContextCliffTriggered, false);
  assert.equal(g4Long.tiers[2].effectiveInPer1M, 4.0);
  assert.equal(g4Long.tiers[2].effectiveOutPer1M, 20.0);
});

test('Provisioned Throughput enforces min 1 GSU per active routed model and compares hybrid spillover vs PayGo', () => {
  const lowQps = simulate({ users: 50, asksPerDay: 10, mix: '50-35-15', pt: 'yes', fsp: 'none', gen: 'gen3' });
  assert.equal(lowQps.provisionedThroughput.enabled, true);
  assert.equal(lowQps.provisionedThroughput.totalFullPtGsus, 3, 'min 1 GSU per each of 3 active routed models');
  assert.ok(lowQps.provisionedThroughput.fullPtMonthlyUsd >= 8100);
  assert.match(lowQps.provisionedThroughput.recommendedMode, /PayGo/i);

  const highQps = simulate({ users: 25000, asksPerDay: 40, sharedTokens: 20000, mix: '50-35-15', pt: 'yes', fsp: '1yr', gen: 'gen3' });
  assert.ok(highQps.provisionedThroughput.totalFullPtGsus > 3);
  assert.ok(highQps.provisionedThroughput.totalHybridGsus >= 1);
  assert.ok(highQps.provisionedThroughput.hybridMonthlyUsd > 0);
});

test('budget mode calculates headroom, over-budget status, and max sustainable asks/day', () => {
  const tight = simulate({ users: 100, asksPerDay: 40, pages: 50, mix: '0-0-100', cache: 'none', gen: 'gen3', budget: 5 });
  assert.equal(tight.budget.withinBudget, false);
  assert.ok(tight.budget.maxSustainableAsksPerDay < 40);

  const roomy = simulate({ users: 100, asksPerDay: 10, pages: 5, mix: '70-25-5', cache: 'implicit', gen: 'gen25', budget: 25 });
  assert.equal(roomy.budget.withinBudget, true);
  assert.ok(roomy.budget.headroomPerUserUsd > 0);
  assert.ok(roomy.budget.maxSustainableAsksPerDay >= 10);
});

test('generated Markdown and interactive HTML obey strict CSP, zero unsafe DOM sinks, and clean-room IP rules', () => {
  const res = simulate({ users: 150, asksPerDay: 20, pages: 25, pt: 'yes', fsp: '1yr', budget: 20, gen: 'gen3' });
  const md = formatMarkdown(res);
  assert.match(md, /Estimate only, not official Google Cloud pricing/);
  assert.match(md, /Cost Optimization Waterfall/);
  assert.match(md, /Per-User Budget Check/);

  const html = buildInteractiveHtml(res);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /Estimate only, not official Google Cloud pricing/);
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|onclick=|eval\(|new Function/i.test(html), false);
  const forbiddenCleanRoomRe = new RegExp('zip' + 'line|google' + 'plex|vector-' + 'readwrite|horizon-capacity-' + 'review|C7E2-' + '9256', 'i');
  assert.equal(forbiddenCleanRoomRe.test(html), false);

  // Verify the inline script parses cleanly in Node VM
  const scriptMatch = html.match(/<script>([\s\S]+)<\/script>/);
  assert.ok(scriptMatch, 'expected inline script block');
  new vm.Script(scriptMatch[1]);
});
