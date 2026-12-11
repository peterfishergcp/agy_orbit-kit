#!/usr/bin/env node
/**
 * Provenance: Created by Peter Fisher (github.com/peterfishergcp/agy_orbit-kit) | PF-ORBIT-KIT
 * Clean-Room Public Vertex AI / Gemini Token & Cost Simulator (`simulate_tokens.mjs`)
 *
 * Estimate only, not official Google Cloud pricing.
 * Grounded strictly in public Google Cloud Vertex AI Generative AI list pricing:
 * https://cloud.google.com/vertex-ai/generative-ai/pricing
 *
 * Security & runtime guarantees:
 *   - Pure Node.js (zero Python, zero npm dependencies, zero child_process, zero /tmp writes).
 *   - Generated interactive HTML uses createElement/textContent/addEventListener only
 *     (zero raw HTML string sinks, zero inline event handlers, strict SHA-256 CSP, zero external network calls).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DISCLAIMER =
  'Estimate only, not official Google Cloud pricing. Verify current rates at https://cloud.google.com/vertex-ai/generative-ai/pricing.';
export const PRICING_URL = 'https://cloud.google.com/vertex-ai/generative-ai/pricing';
export const TOKENS_PER_PAGE = 750;
export const DEFAULT_WORKDAYS_PER_MONTH = 22;
export const LONG_CONTEXT_THRESHOLD = 200_000;
export const IMPLICIT_CACHE_HIT_RATE = 0.7;
export const EXPLICIT_CACHE_HIT_RATE = 0.9;
export const MIN_CACHEABLE_TOKENS = 1024;
export const L1_DEFLECTION_RATE = 0.2;
export const L1_BASE_MONTHLY_USD = 45;
export const L1_PER_HIT_USD = 0.00025;
export const PT_PEAK_FACTOR = 2.0;

export const TASK_PRESETS = Object.freeze({
  simple: Object.freeze({ label: 'Simple Q&A / Classification', userTokens: 400, outputTokens: 350, defaultSharedTokens: 1500 }),
  rag: Object.freeze({ label: 'Document RAG / Policy Search', userTokens: 600, outputTokens: 700, defaultSharedTokens: 15000 }),
  deep: Object.freeze({ label: 'Deep Analysis / Long Synthesis', userTokens: 1200, outputTokens: 2500, defaultSharedTokens: 60000 }),
  mixed: Object.freeze({ label: 'Mixed Agency Workload', userTokens: 750, outputTokens: 1000, defaultSharedTokens: 12000 }),
});

export const FSP_DISCOUNTS = Object.freeze({
  none: 0,
  '1yr': 0.1,
  '3yr': 0.2,
});

// Public Google Cloud Vertex AI list pricing (USD per 1M tokens, USD per 1M tokens/hr storage,
// and modeled burndown-adjusted throughput per GSU).
export const MODEL_GENERATIONS = Object.freeze({
  gen3: Object.freeze({
    id: 'gen3',
    label: 'Gemini 3.x (Public GA)',
    longContextNote: 'Gemini 3.1 Pro applies >200K long-context tier pricing ($4.00 in / $18.00 out / $0.40 cache read).',
    tiers: Object.freeze({
      S: Object.freeze({
        tier: 'S',
        role: 'Simple / High-Volume',
        name: 'Gemini 3.5 Flash-Lite',
        inPer1M: 0.3,
        outPer1M: 2.5,
        cacheReadPer1M: 0.03,
        storagePer1MPerHr: 1.0,
        longCtxThreshold: null,
        inLongPer1M: 0.3,
        outLongPer1M: 2.5,
        cacheReadLongPer1M: 0.03,
        gsuTps: 1500,
        cacheBurndown: 0.1,
        outBurndown: 4,
      }),
      E: Object.freeze({
        tier: 'E',
        role: 'Everyday / Balanced',
        name: 'Gemini 3.8 Flash',
        inPer1M: 0.75,
        outPer1M: 3.75,
        cacheReadPer1M: 0.075,
        storagePer1MPerHr: 1.0,
        longCtxThreshold: null,
        inLongPer1M: 0.75,
        outLongPer1M: 3.75,
        cacheReadLongPer1M: 0.075,
        gsuTps: 675,
        cacheBurndown: 0.1,
        outBurndown: 4,
        pricingNote: 'Introductory global rate ($0.75 in / $3.75 out); verify standard post-intro rates on pricing page.',
      }),
      H: Object.freeze({
        tier: 'H',
        role: 'Heavy Reasoning / Complex',
        name: 'Gemini 3.1 Pro',
        inPer1M: 2.0,
        outPer1M: 12.0,
        cacheReadPer1M: 0.2,
        storagePer1MPerHr: 4.5,
        longCtxThreshold: LONG_CONTEXT_THRESHOLD,
        inLongPer1M: 4.0,
        outLongPer1M: 18.0,
        cacheReadLongPer1M: 0.4,
        gsuTps: 300,
        cacheBurndown: 0.1,
        outBurndown: 6,
      }),
    }),
  }),
  gen4: Object.freeze({
    id: 'gen4',
    label: 'Gemini 4 (Public GA, Flat 1M Context)',
    longContextNote: 'Gemini 4 uses flat 1M-token context pricing with no >200K tier cliff.',
    tiers: Object.freeze({
      S: Object.freeze({
        tier: 'S',
        role: 'Simple / Fast Execution',
        name: 'Gemini 4 Hydrogen',
        inPer1M: 1.5,
        outPer1M: 7.5,
        cacheReadPer1M: 0.075,
        storagePer1MPerHr: 1.0,
        longCtxThreshold: null,
        inLongPer1M: 1.5,
        outLongPer1M: 7.5,
        cacheReadLongPer1M: 0.075,
        gsuTps: 675,
        cacheBurndown: 0.05,
        outBurndown: 5,
      }),
      E: Object.freeze({
        tier: 'E',
        role: 'Everyday / Balanced Frontier',
        name: 'Gemini 4 Neon',
        inPer1M: 3.0,
        outPer1M: 15.0,
        cacheReadPer1M: 0.15,
        storagePer1MPerHr: 2.25,
        longCtxThreshold: null,
        inLongPer1M: 3.0,
        outLongPer1M: 15.0,
        cacheReadLongPer1M: 0.15,
        gsuTps: 400,
        cacheBurndown: 0.05,
        outBurndown: 5,
      }),
      H: Object.freeze({
        tier: 'H',
        role: 'Heavy Reasoning / Frontier',
        name: 'Gemini 4 Argon',
        inPer1M: 4.0,
        outPer1M: 20.0,
        cacheReadPer1M: 0.2,
        storagePer1MPerHr: 4.5,
        longCtxThreshold: null,
        inLongPer1M: 4.0,
        outLongPer1M: 20.0,
        cacheReadLongPer1M: 0.2,
        gsuTps: 250,
        cacheBurndown: 0.05,
        outBurndown: 5,
      }),
    }),
  }),
  gen25: Object.freeze({
    id: 'gen25',
    label: 'Gemini 2.5 (Public GA)',
    longContextNote: 'Gemini 2.5 Pro applies >200K long-context tier pricing ($2.50 in / $15.00 out / $0.25 cache read).',
    tiers: Object.freeze({
      S: Object.freeze({
        tier: 'S',
        role: 'Simple / High-Volume',
        name: 'Gemini 2.5 Flash-Lite',
        inPer1M: 0.1,
        outPer1M: 0.4,
        cacheReadPer1M: 0.01,
        storagePer1MPerHr: 1.0,
        longCtxThreshold: null,
        inLongPer1M: 0.1,
        outLongPer1M: 0.4,
        cacheReadLongPer1M: 0.01,
        gsuTps: 2000,
        cacheBurndown: 0.1,
        outBurndown: 4,
      }),
      E: Object.freeze({
        tier: 'E',
        role: 'Everyday / Balanced',
        name: 'Gemini 2.5 Flash',
        inPer1M: 0.3,
        outPer1M: 2.5,
        cacheReadPer1M: 0.03,
        storagePer1MPerHr: 1.0,
        longCtxThreshold: null,
        inLongPer1M: 0.3,
        outLongPer1M: 2.5,
        cacheReadLongPer1M: 0.03,
        gsuTps: 1000,
        cacheBurndown: 0.1,
        outBurndown: 4,
      }),
      H: Object.freeze({
        tier: 'H',
        role: 'Heavy Reasoning / Complex',
        name: 'Gemini 2.5 Pro',
        inPer1M: 1.25,
        outPer1M: 10.0,
        cacheReadPer1M: 0.125,
        storagePer1MPerHr: 4.5,
        longCtxThreshold: LONG_CONTEXT_THRESHOLD,
        inLongPer1M: 2.5,
        outLongPer1M: 15.0,
        cacheReadLongPer1M: 0.25,
        gsuTps: 350,
        cacheBurndown: 0.1,
        outBurndown: 6,
      }),
    }),
  }),
});

export function parseMix(mixStr) {
  const parts = String(mixStr || '50-35-15')
    .trim()
    .split(/[-,:]/)
    .map((s) => Number(s.trim()));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error(`Invalid --mix "${mixStr}": expected three non-negative percentages like 50-35-15`);
  }
  const sum = parts[0] + parts[1] + parts[2];
  if (Math.abs(sum - 100) > 0.01) {
    throw new Error(`Invalid --mix "${mixStr}": percentages must sum to 100 (got ${sum})`);
  }
  return { S: parts[0], E: parts[1], H: parts[2] };
}

export function parseArgs(argv) {
  const opts = {
    users: 100,
    asksPerDay: 20,
    pages: null,
    sharedTokens: null,
    mix: '50-35-15',
    task: 'mixed',
    hours: 10,
    workdays: DEFAULT_WORKDAYS_PER_MONTH,
    cache: 'implicit',
    pt: 'no',
    fsp: 'none',
    gen: 'gen3',
    budget: null,
    userTokens: null,
    outputTokens: null,
    json: false,
    htmlOut: '',
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === '--users') opts.users = Number(next());
    else if (a === '--asks-per-day') opts.asksPerDay = Number(next());
    else if (a === '--pages') opts.pages = Number(next());
    else if (a === '--shared-tokens') opts.sharedTokens = Number(next());
    else if (a === '--mix') opts.mix = String(next());
    else if (a === '--task') opts.task = String(next()).toLowerCase();
    else if (a === '--hours') opts.hours = Number(next());
    else if (a === '--workdays') opts.workdays = Number(next());
    else if (a === '--cache') opts.cache = String(next()).toLowerCase();
    else if (a === '--pt') opts.pt = String(next()).toLowerCase();
    else if (a === '--fsp') opts.fsp = String(next()).toLowerCase();
    else if (a === '--gen') opts.gen = String(next()).toLowerCase();
    else if (a === '--budget') opts.budget = Number(next());
    else if (a === '--user-tokens') opts.userTokens = Number(next());
    else if (a === '--output-tokens') opts.outputTokens = Number(next());
    else if (a === '--json') opts.json = true;
    else if (a === '--html-out') opts.htmlOut = path.resolve(String(next()));
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`Unknown flag: ${a}`);
  }
  return opts;
}

function getEffectiveRates(model, totalPromptTokens) {
  const isLong = Boolean(model.longCtxThreshold && totalPromptTokens > model.longCtxThreshold);
  return {
    isLong,
    inPer1M: isLong ? model.inLongPer1M : model.inPer1M,
    outPer1M: isLong ? model.outLongPer1M : model.outPer1M,
    cacheReadPer1M: isLong ? model.cacheReadLongPer1M : model.cacheReadPer1M,
    storagePer1MPerHr: model.storagePer1MPerHr,
  };
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function round4(n) {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

export function simulate(rawOpts = {}) {
  const taskKey = String(rawOpts.task || 'mixed').toLowerCase();
  const taskPreset = TASK_PRESETS[taskKey];
  if (!taskPreset) {
    throw new Error(`Invalid --task "${rawOpts.task}": choose simple, rag, deep, or mixed`);
  }
  const genKey = String(rawOpts.gen || 'gen3').toLowerCase();
  const gen = MODEL_GENERATIONS[genKey];
  if (!gen) {
    throw new Error(`Invalid --gen "${rawOpts.gen}": choose gen3, gen4, or gen25`);
  }
  const cacheMode = String(rawOpts.cache || 'implicit').toLowerCase();
  if (!['none', 'implicit', 'explicit', 'multitier'].includes(cacheMode)) {
    throw new Error(`Invalid --cache "${rawOpts.cache}": choose none, implicit, explicit, or multitier`);
  }
  const ptMode = String(rawOpts.pt || 'no').toLowerCase();
  if (!['no', 'yes'].includes(ptMode)) {
    throw new Error(`Invalid --pt "${rawOpts.pt}": choose no or yes`);
  }
  const fspKey = String(rawOpts.fsp || 'none').toLowerCase();
  if (!(fspKey in FSP_DISCOUNTS)) {
    throw new Error(`Invalid --fsp "${rawOpts.fsp}": choose none, 1yr, or 3yr`);
  }

  const users = Number(rawOpts.users ?? 100);
  const asksPerDay = Number(rawOpts.asksPerDay ?? 20);
  const hours = Number(rawOpts.hours ?? 10);
  const workdays = Number(rawOpts.workdays ?? DEFAULT_WORKDAYS_PER_MONTH);
  if (!(users > 0 && Number.isFinite(users))) throw new Error('--users must be a positive number');
  if (!(asksPerDay > 0 && Number.isFinite(asksPerDay))) throw new Error('--asks-per-day must be a positive number');
  if (!(hours > 0 && hours <= 24 && Number.isFinite(hours))) throw new Error('--hours must be between 1 and 24');
  if (!(workdays > 0 && workdays <= 31 && Number.isFinite(workdays))) throw new Error('--workdays must be between 1 and 31');

  const mix = typeof rawOpts.mix === 'object' && rawOpts.mix !== null ? rawOpts.mix : parseMix(rawOpts.mix || '50-35-15');
  const userTokens = rawOpts.userTokens !== null && rawOpts.userTokens !== undefined ? Number(rawOpts.userTokens) : taskPreset.userTokens;
  const outputTokens =
    rawOpts.outputTokens !== null && rawOpts.outputTokens !== undefined ? Number(rawOpts.outputTokens) : taskPreset.outputTokens;
  if (!(userTokens >= 0 && Number.isFinite(userTokens))) throw new Error('--user-tokens must be >= 0');
  if (!(outputTokens >= 0 && Number.isFinite(outputTokens))) throw new Error('--output-tokens must be >= 0');

  let sharedTokens;
  let pagesEquivalent;
  if (rawOpts.sharedTokens !== null && rawOpts.sharedTokens !== undefined) {
    sharedTokens = Number(rawOpts.sharedTokens);
    if (!(sharedTokens >= 0 && Number.isFinite(sharedTokens))) throw new Error('--shared-tokens must be >= 0');
    pagesEquivalent = round2(sharedTokens / TOKENS_PER_PAGE);
  } else if (rawOpts.pages !== null && rawOpts.pages !== undefined) {
    const pages = Number(rawOpts.pages);
    if (!(pages >= 0 && Number.isFinite(pages))) throw new Error('--pages must be >= 0');
    sharedTokens = Math.round(pages * TOKENS_PER_PAGE);
    pagesEquivalent = pages;
  } else {
    sharedTokens = taskPreset.defaultSharedTokens;
    pagesEquivalent = round2(sharedTokens / TOKENS_PER_PAGE);
  }

  let budgetPerUser = null;
  if (rawOpts.budget !== null && rawOpts.budget !== undefined && rawOpts.budget !== '') {
    budgetPerUser = Number(rawOpts.budget);
    if (!(budgetPerUser > 0 && Number.isFinite(budgetPerUser))) throw new Error('--budget must be a positive number');
  }

  const totalPromptTokens = sharedTokens + userTokens;
  const monthlyAsksTotal = users * asksPerDay * workdays;
  const monthlyActiveHours = hours * workdays;
  const cacheEligible = sharedTokens >= MIN_CACHEABLE_TOKENS;
  const fspDiscount = FSP_DISCOUNTS[fspKey];
  const gsuMonthlyRate = fspKey === 'none' ? 2700 : 2000;

  // Stage 0: Unoptimized baseline (100% Heavy tier, no caching, no FSP)
  const heavyModel = gen.tiers.H;
  const heavyRates = getEffectiveRates(heavyModel, totalPromptTokens);
  const baselineMonthlyUsd =
    (monthlyAsksTotal * ((totalPromptTokens / 1e6) * heavyRates.inPer1M + (outputTokens / 1e6) * heavyRates.outPer1M));

  // Compute tier-by-tier routing & caching
  const tierKeys = ['S', 'E', 'H'];
  const activeModels = tierKeys.filter((k) => mix[k] > 0);
  const activeCacheCopies = cacheMode === 'explicit' || cacheMode === 'multitier' ? activeModels.length : 0;

  let afterRoutingMonthlyUsd = 0;
  let llmTokenMonthlyUsd = 0;
  let cacheStorageMonthlyUsd = 0;
  let l1NonFspMonthlyUsd = 0;
  let totalFullPtGsus = 0;
  let fullPtComputeUsd = 0;
  let totalHybridGsus = 0;
  let hybridPtComputeUsd = 0;
  let hybridSpilloverPayGoUsd = 0;
  let anyLongContextCliff = false;

  const tierBreakdown = [];
  for (const k of tierKeys) {
    const sharePct = mix[k];
    const share = sharePct / 100;
    const model = gen.tiers[k];
    const rates = getEffectiveRates(model, totalPromptTokens);
    if (share > 0 && rates.isLong) anyLongContextCliff = true;

    const tierMonthlyAsks = monthlyAsksTotal * share;
    const uncachedTierUsd =
      tierMonthlyAsks * ((totalPromptTokens / 1e6) * rates.inPer1M + (outputTokens / 1e6) * rates.outPer1M);
    afterRoutingMonthlyUsd += uncachedTierUsd;

    // Apply cache mode
    let effectiveAsks = tierMonthlyAsks;
    let l1DeflectedAsks = 0;
    let cacheHitRate = 0;
    let tierStorageUsd = 0;
    let tierL1Usd = 0;

    if (share > 0) {
      if (cacheMode === 'implicit') {
        cacheHitRate = cacheEligible ? IMPLICIT_CACHE_HIT_RATE : 0;
      } else if (cacheMode === 'explicit') {
        cacheHitRate = cacheEligible ? EXPLICIT_CACHE_HIT_RATE : 0;
        if (cacheEligible) {
          // 1 explicit cache copy per active routed model
          tierStorageUsd = rates.storagePer1MPerHr * (sharedTokens / 1e6) * monthlyActiveHours;
        }
      } else if (cacheMode === 'multitier') {
        l1DeflectedAsks = tierMonthlyAsks * L1_DEFLECTION_RATE;
        effectiveAsks = tierMonthlyAsks - l1DeflectedAsks;
        tierL1Usd = l1DeflectedAsks * L1_PER_HIT_USD + L1_BASE_MONTHLY_USD * share;
        cacheHitRate = cacheEligible ? EXPLICIT_CACHE_HIT_RATE : 0;
        if (cacheEligible) {
          tierStorageUsd = rates.storagePer1MPerHr * (sharedTokens / 1e6) * monthlyActiveHours;
        }
      }
    }

    const cachedSharedTokPerAsk = sharedTokens * cacheHitRate;
    const uncachedInputTokPerAsk = userTokens + sharedTokens * (1 - cacheHitRate);
    const tierTokenUsd =
      effectiveAsks *
      ((uncachedInputTokPerAsk / 1e6) * rates.inPer1M +
        (cachedSharedTokPerAsk / 1e6) * rates.cacheReadPer1M +
        (outputTokens / 1e6) * rates.outPer1M);

    llmTokenMonthlyUsd += tierTokenUsd;
    cacheStorageMonthlyUsd += tierStorageUsd;
    l1NonFspMonthlyUsd += tierL1Usd;

    // Provisioned Throughput (GSU) sizing per active routed model
    const steadyQps = share > 0 ? (users * asksPerDay * share * (1 - (cacheMode === 'multitier' ? L1_DEFLECTION_RATE : 0))) / (hours * 3600) : 0;
    const burndownTokPerAsk =
      uncachedInputTokPerAsk + cachedSharedTokPerAsk * model.cacheBurndown + outputTokens * model.outBurndown;
    const steadyBurndownTps = steadyQps * burndownTokPerAsk;
    const peakBurndownTps = steadyBurndownTps * PT_PEAK_FACTOR;
    const fullGsus = share > 0 ? Math.max(1, Math.ceil(peakBurndownTps / model.gsuTps)) : 0;
    const tierFullPtUsd = fullGsus * gsuMonthlyRate;

    // Hybrid PT + PayGo spillover: reserve baseline GSUs only when steady load >= 50% of 1 GSU, else keep on PayGo
    const hybridGsus = share > 0 && steadyBurndownTps >= model.gsuTps * 0.5 ? Math.max(1, Math.floor(steadyBurndownTps / model.gsuTps)) : 0;
    const coveredFraction =
      peakBurndownTps > 0 ? Math.min(1, (hybridGsus * model.gsuTps) / Math.max(steadyBurndownTps, 1e-9)) : 0;
    const spilloverFraction = hybridGsus === 0 ? 1 : Math.max(0.15, 1 - coveredFraction * 0.85);
    const tierHybridPtUsd = hybridGsus * gsuMonthlyRate;
    const tierHybridSpillUsd = tierTokenUsd * (1 - fspDiscount) * spilloverFraction;

    totalFullPtGsus += fullGsus;
    fullPtComputeUsd += tierFullPtUsd;
    totalHybridGsus += hybridGsus;
    hybridPtComputeUsd += tierHybridPtUsd;
    hybridSpilloverPayGoUsd += tierHybridSpillUsd;

    tierBreakdown.push({
      tier: k,
      role: model.role,
      modelName: model.name,
      sharePct,
      monthlyAsks: Math.round(tierMonthlyAsks),
      l1DeflectedAsks: Math.round(l1DeflectedAsks),
      longContextTierTriggered: share > 0 && rates.isLong,
      effectiveInPer1M: rates.inPer1M,
      effectiveOutPer1M: rates.outPer1M,
      effectiveCacheReadPer1M: rates.cacheReadPer1M,
      cacheCopyActive: share > 0 && cacheEligible && (cacheMode === 'explicit' || cacheMode === 'multitier'),
      uncachedMonthlyUsd: round2(uncachedTierUsd),
      tokenMonthlyUsd: round2(tierTokenUsd),
      cacheStorageMonthlyUsd: round2(tierStorageUsd),
      l1NonFspMonthlyUsd: round2(tierL1Usd),
      netAfterFspMonthlyUsd: round2((tierTokenUsd + tierStorageUsd) * (1 - fspDiscount) + tierL1Usd),
      steadyBurndownTps: round2(steadyBurndownTps),
      peakBurndownTps: round2(peakBurndownTps),
      fullPtGsus: fullGsus,
      fullPtMonthlyUsd: round2(tierFullPtUsd),
      hybridGsus,
      hybridMonthlyUsd: round2(tierHybridPtUsd + tierHybridSpillUsd),
    });
  }

  const afterCachingMonthlyUsd = llmTokenMonthlyUsd + cacheStorageMonthlyUsd + l1NonFspMonthlyUsd;
  const fspEligibleMonthlyUsd = llmTokenMonthlyUsd + cacheStorageMonthlyUsd;
  const fspSavingsUsd = fspEligibleMonthlyUsd * fspDiscount;
  const finalPayGoMonthlyUsd = fspEligibleMonthlyUsd - fspSavingsUsd + l1NonFspMonthlyUsd;

  // PT totals (Explicit cache storage + non-FSP L1 infra still apply alongside PT compute)
  const fullPtTotalMonthlyUsd = fullPtComputeUsd + cacheStorageMonthlyUsd * (1 - fspDiscount) + l1NonFspMonthlyUsd;
  const hybridTotalMonthlyUsd = hybridPtComputeUsd + hybridSpilloverPayGoUsd + cacheStorageMonthlyUsd * (1 - fspDiscount) + l1NonFspMonthlyUsd;

  let recommendedMode = 'PayGo (On-Demand)';
  let activeMonthlyTotalUsd = finalPayGoMonthlyUsd;
  if (ptMode === 'yes') {
    if (fullPtTotalMonthlyUsd <= hybridTotalMonthlyUsd && fullPtTotalMonthlyUsd <= finalPayGoMonthlyUsd) {
      recommendedMode = 'Full Provisioned Throughput (GSU)';
      activeMonthlyTotalUsd = fullPtTotalMonthlyUsd;
    } else if (hybridTotalMonthlyUsd < finalPayGoMonthlyUsd) {
      recommendedMode = 'Hybrid PT + PayGo Spillover';
      activeMonthlyTotalUsd = hybridTotalMonthlyUsd;
    } else {
      recommendedMode = 'PayGo (cheaper than min-1-GSU PT at current QPS)';
      activeMonthlyTotalUsd = finalPayGoMonthlyUsd;
    }
  }

  const monthlyPerUserUsd = activeMonthlyTotalUsd / users;
  const costPerAskUsd = monthlyAsksTotal > 0 ? activeMonthlyTotalUsd / monthlyAsksTotal : 0;
  const totalSavingsVsBaselineUsd = Math.max(0, baselineMonthlyUsd - finalPayGoMonthlyUsd);
  const totalSavingsPct = baselineMonthlyUsd > 0 ? (totalSavingsVsBaselineUsd / baselineMonthlyUsd) * 100 : 0;

  let budgetAnalysis = null;
  if (budgetPerUser !== null) {
    const orgBudgetUsd = budgetPerUser * users;
    const utilizationPct = (monthlyPerUserUsd / budgetPerUser) * 100;
    const maxSustainableAsksPerDay =
      monthlyPerUserUsd > 0 ? Math.max(0, Math.floor(asksPerDay * (budgetPerUser / monthlyPerUserUsd))) : asksPerDay;
    budgetAnalysis = {
      budgetPerUserUsd: round2(budgetPerUser),
      orgBudgetMonthlyUsd: round2(orgBudgetUsd),
      estimatedPerUserUsd: round2(monthlyPerUserUsd),
      headroomPerUserUsd: round2(budgetPerUser - monthlyPerUserUsd),
      utilizationPct: round2(utilizationPct),
      withinBudget: monthlyPerUserUsd <= budgetPerUser,
      maxSustainableAsksPerDay,
    };
  }

  return {
    disclaimer: DISCLAIMER,
    pricingReferenceUrl: PRICING_URL,
    inputs: {
      users,
      asksPerDay,
      workdays,
      hours,
      pagesEquivalent,
      sharedTokens,
      userTokens,
      outputTokens,
      totalPromptTokens,
      mix,
      task: taskKey,
      taskLabel: taskPreset.label,
      cache: cacheMode,
      pt: ptMode,
      fsp: fspKey,
      fspDiscountPct: Math.round(fspDiscount * 100),
      gen: genKey,
      genLabel: gen.label,
      budgetPerUser,
    },
    workload: {
      monthlyAsksTotal: Math.round(monthlyAsksTotal),
      monthlyActiveHours,
      activeRoutedModels: activeModels.length,
      activeCacheCopies,
      cacheEligible,
      longContextThreshold: LONG_CONTEXT_THRESHOLD,
      longContextCliffTriggered: anyLongContextCliff,
      longContextNote: gen.longContextNote,
    },
    waterfall: [
      {
        stage: '1. Baseline (100% Heavy Model, No Cache, No FSP)',
        monthlyUsd: round2(baselineMonthlyUsd),
        perUserUsd: round2(baselineMonthlyUsd / users),
        deltaUsd: 0,
      },
      {
        stage: `2. After Tiered Model Routing (${mix.S}-${mix.E}-${mix.H} S-E-H)`,
        monthlyUsd: round2(afterRoutingMonthlyUsd),
        perUserUsd: round2(afterRoutingMonthlyUsd / users),
        deltaUsd: round2(afterRoutingMonthlyUsd - baselineMonthlyUsd),
      },
      {
        stage: `3. After Caching (${cacheMode}${activeCacheCopies > 0 ? `, ${activeCacheCopies} cache ${activeCacheCopies === 1 ? 'copy' : 'copies'}` : ''})`,
        monthlyUsd: round2(afterCachingMonthlyUsd),
        perUserUsd: round2(afterCachingMonthlyUsd / users),
        deltaUsd: round2(afterCachingMonthlyUsd - afterRoutingMonthlyUsd),
      },
      {
        stage: `4. After FSP (${fspKey === 'none' ? 'None 0%' : `${fspKey.toUpperCase()} -${Math.round(fspDiscount * 100)}% on FSP-eligible`})`,
        monthlyUsd: round2(finalPayGoMonthlyUsd),
        perUserUsd: round2(finalPayGoMonthlyUsd / users),
        deltaUsd: round2(-fspSavingsUsd),
      },
    ],
    totals: {
      baselineMonthlyUsd: round2(baselineMonthlyUsd),
      payGoMonthlyUsd: round2(finalPayGoMonthlyUsd),
      fspEligibleMonthlyUsd: round2(fspEligibleMonthlyUsd),
      fspSavingsMonthlyUsd: round2(fspSavingsUsd),
      cacheStorageMonthlyUsd: round2(cacheStorageMonthlyUsd),
      l1NonFspMonthlyUsd: round2(l1NonFspMonthlyUsd),
      activeMonthlyTotalUsd: round2(activeMonthlyTotalUsd),
      monthlyPerUserUsd: round2(monthlyPerUserUsd),
      annualizedTotalUsd: round2(activeMonthlyTotalUsd * 12),
      costPerAskUsd: round4(costPerAskUsd),
      totalSavingsVsBaselineUsd: round2(totalSavingsVsBaselineUsd),
      totalSavingsPct: round2(totalSavingsPct),
    },
    provisionedThroughput: {
      enabled: ptMode === 'yes',
      gsuMonthlyRateUsd: gsuMonthlyRate,
      peakFactor: PT_PEAK_FACTOR,
      minGsusPerActiveModel: 1,
      totalFullPtGsus,
      fullPtMonthlyUsd: round2(fullPtTotalMonthlyUsd),
      totalHybridGsus,
      hybridMonthlyUsd: round2(hybridTotalMonthlyUsd),
      payGoMonthlyUsd: round2(finalPayGoMonthlyUsd),
      recommendedMode,
    },
    tiers: tierBreakdown,
    budget: budgetAnalysis,
  };
}

function fmtUsd(n) {
  return '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtInt(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

export function formatMarkdown(res) {
  const lines = [
    '# Vertex AI / Gemini Token & Cost Simulation',
    '',
    `> **${res.disclaimer}**`,
    '',
    '## Scenario Inputs',
    `- **Model Generation:** ${res.inputs.genLabel} (\`--gen ${res.inputs.gen}\`)`,
    `- **Scale:** ${fmtInt(res.inputs.users)} users × ${fmtInt(res.inputs.asksPerDay)} asks/day × ${res.inputs.workdays} workdays = **${fmtInt(res.workload.monthlyAsksTotal)} asks/month** (${res.inputs.hours} active hrs/day)`,
    `- **Task & Token Profile:** ${res.inputs.taskLabel} — Shared context: **${fmtInt(res.inputs.sharedTokens)} tokens** (~${res.inputs.pagesEquivalent} pages @ 750 tok/page) + User prompt: ${fmtInt(res.inputs.userTokens)} tok + Output/Thinking: ${fmtInt(res.inputs.outputTokens)} tok`,
    `- **Tiered Routing Mix (S-E-H):** \`${res.inputs.mix.S}-${res.inputs.mix.E}-${res.inputs.mix.H}\` across ${res.workload.activeRoutedModels} active model(s)`,
    `- **Caching & Commitment:** Cache = \`${res.inputs.cache}\`${res.workload.activeCacheCopies > 0 ? ` (${res.workload.activeCacheCopies} explicit cache copies — 1 per routed model)` : ''} · FSP = \`${res.inputs.fsp}\` (${res.inputs.fspDiscountPct}% on FSP-eligible spend) · PT = \`${res.inputs.pt}\``,
    `- **Long-Context Pricing Check:** ${res.workload.longContextCliffTriggered ? '⚠️ >200K long-context tier triggered on Pro model.' : 'Within flat/standard prompt tier.'} ${res.workload.longContextNote}`,
    '',
    '## Cost Optimization Waterfall (Monthly Estimate)',
    '| Stage | Monthly Estimate | Per User / Mo | Step Delta |',
    '| :--- | ---: | ---: | ---: |',
  ];

  for (const w of res.waterfall) {
    const delta = w.deltaUsd === 0 ? '—' : (w.deltaUsd > 0 ? '+' : '-') + fmtUsd(Math.abs(w.deltaUsd));
    lines.push(`| ${w.stage} | **${fmtUsd(w.monthlyUsd)}** | ${fmtUsd(w.perUserUsd)} | ${delta} |`);
  }

  lines.push(
    '',
    `- **Total PayGo Savings vs. Baseline:** **${fmtUsd(res.totals.totalSavingsVsBaselineUsd)}/mo (${res.totals.totalSavingsPct}%)**`,
    `- **Estimated Cost per Ask:** $${res.totals.costPerAskUsd.toFixed(4)} · **Annualized Estimate:** ${fmtUsd(res.totals.annualizedTotalUsd)}/yr`,
  );
  if (res.totals.l1NonFspMonthlyUsd > 0) {
    lines.push(`- **Non-FSP L1 Semantic Cache Estimate:** ${fmtUsd(res.totals.l1NonFspMonthlyUsd)}/mo (excluded from FSP discount)`);
  }

  lines.push(
    '',
    '## Routed Model Tier Breakdown',
    '| Tier | Model | Mix | Monthly Asks | Effective In / Out / Cache Read ($/1M) | Cache Copy | Net Monthly Est. |',
    '| :--- | :--- | ---: | ---: | :--- | :---: | ---: |',
  );
  for (const t of res.tiers) {
    lines.push(
      `| **${t.tier}** (${t.role}) | ${t.modelName}${t.longContextTierTriggered ? ' *(>200K)*' : ''} | ${t.sharePct}% | ${fmtInt(t.monthlyAsks)} | $${t.effectiveInPer1M.toFixed(2)} / $${t.effectiveOutPer1M.toFixed(2)} / $${t.effectiveCacheReadPer1M.toFixed(3)} | ${t.cacheCopyActive ? '1 copy' : '—'} | **${fmtUsd(t.netAfterFspMonthlyUsd)}** |`,
    );
  }

  if (res.provisionedThroughput.enabled) {
    const pt = res.provisionedThroughput;
    lines.push(
      '',
      '## Provisioned Throughput (GSU) Comparison',
      `- **GSU Rate Assumed:** ${fmtUsd(pt.gsuMonthlyRateUsd)}/GSU/mo (min 1 GSU per active routed model; ${pt.peakFactor}x peak burst factor)`,
      `- **Full PT (${pt.totalFullPtGsus} GSUs across ${res.workload.activeRoutedModels} routed models):** ${fmtUsd(pt.fullPtMonthlyUsd)}/mo`,
      `- **Hybrid PT + PayGo Spillover (${pt.totalHybridGsus} baseline GSUs + burst PayGo):** ${fmtUsd(pt.hybridMonthlyUsd)}/mo`,
      `- **Pure PayGo (with FSP):** ${fmtUsd(pt.payGoMonthlyUsd)}/mo`,
      `- **Recommended Mode:** **${pt.recommendedMode}**`,
    );
  }

  if (res.budget) {
    const b = res.budget;
    lines.push(
      '',
      '## Per-User Budget Check',
      `- **Target Budget:** ${fmtUsd(b.budgetPerUserUsd)}/user/mo (${fmtUsd(b.orgBudgetMonthlyUsd)}/mo org-wide)`,
      `- **Estimated Spend:** ${fmtUsd(b.estimatedPerUserUsd)}/user/mo (**${b.utilizationPct}%** of budget — ${b.withinBudget ? 'Within Budget' : 'Over Budget'})`,
      `- **Headroom / (Overage):** ${b.headroomPerUserUsd >= 0 ? '+' : '-'}${fmtUsd(Math.abs(b.headroomPerUserUsd))}/user/mo`,
      `- **Max Sustainable Asks/Day at Target Budget:** **${fmtInt(b.maxSustainableAsksPerDay)} asks/user/day**`,
    );
  }

  return lines.join('\n');
}

// Client-side interactive script for the zero-server Orbit Preview HTML simulator.
// Strictly uses createElement / textContent / replaceChildren / addEventListener (zero raw HTML string sinks).
function buildClientScript(initialInputs) {
  const bootstrap = JSON.stringify({
    initialInputs,
    generations: MODEL_GENERATIONS,
    taskPresets: TASK_PRESETS,
    fspDiscounts: FSP_DISCOUNTS,
    constants: {
      TOKENS_PER_PAGE,
      DEFAULT_WORKDAYS_PER_MONTH,
      LONG_CONTEXT_THRESHOLD,
      IMPLICIT_CACHE_HIT_RATE,
      EXPLICIT_CACHE_HIT_RATE,
      MIN_CACHEABLE_TOKENS,
      L1_DEFLECTION_RATE,
      L1_BASE_MONTHLY_USD,
      L1_PER_HIT_USD,
      PT_PEAK_FACTOR,
      DISCLAIMER,
      PRICING_URL,
    },
  }).replace(/</g, '\\u003c');

  return `(function(){
  'use strict';
  var DATA = ${bootstrap};
  var C = DATA.constants;
  var state = Object.assign({}, DATA.initialInputs);

  function el(tag, props, children) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined) return;
        if (k === 'className') node.className = String(v);
        else if (k === 'text') node.textContent = String(v);
        else if (k === 'style' && typeof v === 'object') {
          Object.keys(v).forEach(function (sk) { node.style[sk] = String(v[sk]); });
        } else if (k.indexOf('on') === 0 && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else {
          node.setAttribute(k, String(v));
        }
      });
    }
    if (Array.isArray(children)) {
      children.forEach(function (ch) {
        if (ch === null || ch === undefined) return;
        node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
      });
    }
    return node;
  }

  function fmtUsd(n) {
    return '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtInt(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US');
  }
  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function compute(inp) {
    var gen = DATA.generations[inp.gen] || DATA.generations.gen3;
    var preset = DATA.taskPresets[inp.task] || DATA.taskPresets.mixed;
    var users = Math.max(1, Number(inp.users) || 100);
    var asksPerDay = Math.max(1, Number(inp.asksPerDay) || 20);
    var hours = Math.min(24, Math.max(1, Number(inp.hours) || 10));
    var workdays = Math.min(31, Math.max(1, Number(inp.workdays) || C.DEFAULT_WORKDAYS_PER_MONTH));
    var sharedTokens = Math.max(0, Number(inp.sharedTokens) || 0);
    var userTokens = Math.max(0, Number(inp.userTokens) || preset.userTokens);
    var outputTokens = Math.max(0, Number(inp.outputTokens) || preset.outputTokens);
    var totalPrompt = sharedTokens + userTokens;
    var cacheMode = inp.cache || 'implicit';
    var fspKey = inp.fsp || 'none';
    var fspDiscount = DATA.fspDiscounts[fspKey] || 0;
    var ptOn = inp.pt === 'yes';
    var gsuRate = fspKey === 'none' ? 2700 : 2000;
    var rawS = Math.max(0, Number(inp.mix.S) || 0);
    var rawE = Math.max(0, Number(inp.mix.E) || 0);
    var rawH = Math.max(0, Number(inp.mix.H) || 0);
    var mSum = rawS + rawE + rawH || 100;
    var mix = { S: round2((rawS / mSum) * 100), E: round2((rawE / mSum) * 100), H: round2((rawH / mSum) * 100) };

    var monthlyAsks = users * asksPerDay * workdays;
    var activeHours = hours * workdays;
    var cacheEligible = sharedTokens >= C.MIN_CACHEABLE_TOKENS;

    function ratesFor(m) {
      var isLong = Boolean(m.longCtxThreshold && totalPrompt > m.longCtxThreshold);
      return {
        isLong: isLong,
        inPer1M: isLong ? m.inLongPer1M : m.inPer1M,
        outPer1M: isLong ? m.outLongPer1M : m.outPer1M,
        cacheReadPer1M: isLong ? m.cacheReadLongPer1M : m.cacheReadPer1M,
        storagePer1MPerHr: m.storagePer1MPerHr,
      };
    }

    var heavyR = ratesFor(gen.tiers.H);
    var baselineUsd = monthlyAsks * ((totalPrompt / 1e6) * heavyR.inPer1M + (outputTokens / 1e6) * heavyR.outPer1M);

    var afterRoutingUsd = 0;
    var tokenUsd = 0;
    var storageUsd = 0;
    var l1Usd = 0;
    var fullPtGsus = 0;
    var fullPtCompute = 0;
    var hybridGsus = 0;
    var hybridPtCompute = 0;
    var hybridSpill = 0;
    var activeModels = 0;
    var anyLong = false;
    var tiers = [];

    ['S', 'E', 'H'].forEach(function (k) {
      var sharePct = mix[k];
      var share = sharePct / 100;
      if (share > 0) activeModels += 1;
      var m = gen.tiers[k];
      var r = ratesFor(m);
      if (share > 0 && r.isLong) anyLong = true;
      var tAsks = monthlyAsks * share;
      var uncachedUsd = tAsks * ((totalPrompt / 1e6) * r.inPer1M + (outputTokens / 1e6) * r.outPer1M);
      afterRoutingUsd += uncachedUsd;

      var effAsks = tAsks;
      var hitRate = 0;
      var tStorage = 0;
      var tL1 = 0;
      if (share > 0) {
        if (cacheMode === 'implicit') hitRate = cacheEligible ? C.IMPLICIT_CACHE_HIT_RATE : 0;
        else if (cacheMode === 'explicit') {
          hitRate = cacheEligible ? C.EXPLICIT_CACHE_HIT_RATE : 0;
          if (cacheEligible) tStorage = r.storagePer1MPerHr * (sharedTokens / 1e6) * activeHours;
        } else if (cacheMode === 'multitier') {
          var l1Hits = tAsks * C.L1_DEFLECTION_RATE;
          effAsks = tAsks - l1Hits;
          tL1 = l1Hits * C.L1_PER_HIT_USD + C.L1_BASE_MONTHLY_USD * share;
          hitRate = cacheEligible ? C.EXPLICIT_CACHE_HIT_RATE : 0;
          if (cacheEligible) tStorage = r.storagePer1MPerHr * (sharedTokens / 1e6) * activeHours;
        }
      }
      var cachedTok = sharedTokens * hitRate;
      var uncachedInTok = userTokens + sharedTokens * (1 - hitRate);
      var tTokUsd = effAsks * ((uncachedInTok / 1e6) * r.inPer1M + (cachedTok / 1e6) * r.cacheReadPer1M + (outputTokens / 1e6) * r.outPer1M);
      tokenUsd += tTokUsd;
      storageUsd += tStorage;
      l1Usd += tL1;

      var steadyQps = share > 0 ? (users * asksPerDay * share * (1 - (cacheMode === 'multitier' ? C.L1_DEFLECTION_RATE : 0))) / (hours * 3600) : 0;
      var burnTok = uncachedInTok + cachedTok * m.cacheBurndown + outputTokens * m.outBurndown;
      var steadyTps = steadyQps * burnTok;
      var peakTps = steadyTps * C.PT_PEAK_FACTOR;
      var fGsus = share > 0 ? Math.max(1, Math.ceil(peakTps / m.gsuTps)) : 0;
      var hGsus = share > 0 && steadyTps >= m.gsuTps * 0.5 ? Math.max(1, Math.floor(steadyTps / m.gsuTps)) : 0;
      var cov = peakTps > 0 ? Math.min(1, (hGsus * m.gsuTps) / Math.max(steadyTps, 1e-9)) : 0;
      var spillFrac = hGsus === 0 ? 1 : Math.max(0.15, 1 - cov * 0.85);
      fullPtGsus += fGsus;
      fullPtCompute += fGsus * gsuRate;
      hybridGsus += hGsus;
      hybridPtCompute += hGsus * gsuRate;
      hybridSpill += tTokUsd * (1 - fspDiscount) * spillFrac;

      tiers.push({
        tier: k, role: m.role, name: m.name, sharePct: sharePct, asks: Math.round(tAsks),
        inPer1M: r.inPer1M, outPer1M: r.outPer1M, cacheReadPer1M: r.cacheReadPer1M,
        isLong: share > 0 && r.isLong,
        cacheCopy: share > 0 && cacheEligible && (cacheMode === 'explicit' || cacheMode === 'multitier'),
        netUsd: round2((tTokUsd + tStorage) * (1 - fspDiscount) + tL1),
        fGsus: fGsus, hGsus: hGsus,
      });
    });

    var afterCacheUsd = tokenUsd + storageUsd + l1Usd;
    var fspEligible = tokenUsd + storageUsd;
    var payGoFinal = fspEligible * (1 - fspDiscount) + l1Usd;
    var fullPtTotal = fullPtCompute + storageUsd * (1 - fspDiscount) + l1Usd;
    var hybridTotal = hybridPtCompute + hybridSpill + storageUsd * (1 - fspDiscount) + l1Usd;
    var activeTotal = payGoFinal;
    var recMode = 'PayGo (On-Demand)';
    if (ptOn) {
      if (fullPtTotal <= hybridTotal && fullPtTotal <= payGoFinal) { activeTotal = fullPtTotal; recMode = 'Full Provisioned Throughput (GSU)'; }
      else if (hybridTotal < payGoFinal) { activeTotal = hybridTotal; recMode = 'Hybrid PT + PayGo Spillover'; }
      else { recMode = 'PayGo (cheaper than min-1-GSU PT at current QPS)'; }
    }
    var perUser = activeTotal / users;
    var savingsPct = baselineUsd > 0 ? Math.max(0, ((baselineUsd - payGoFinal) / baselineUsd) * 100) : 0;
    var budgetVal = Number(inp.budgetPerUser) > 0 ? Number(inp.budgetPerUser) : null;

    return {
      gen: gen, users: users, asksPerDay: asksPerDay, sharedTokens: sharedTokens, totalPrompt: totalPrompt,
      monthlyAsks: monthlyAsks, activeModels: activeModels, anyLong: anyLong,
      baselineUsd: round2(baselineUsd), afterRoutingUsd: round2(afterRoutingUsd), afterCacheUsd: round2(afterCacheUsd),
      payGoFinal: round2(payGoFinal), l1Usd: round2(l1Usd), storageUsd: round2(storageUsd),
      activeTotal: round2(activeTotal), perUser: round2(perUser), savingsPct: round2(savingsPct),
      ptOn: ptOn, fullPtGsus: fullPtGsus, fullPtTotal: round2(fullPtTotal), hybridGsus: hybridGsus,
      hybridTotal: round2(hybridTotal), recMode: recMode, gsuRate: gsuRate,
      tiers: tiers, budgetVal: budgetVal,
      maxAsksPerDay: budgetVal && perUser > 0 ? Math.max(0, Math.floor(asksPerDay * (budgetVal / perUser))) : null,
    };
  }

  function buildControl(label, inputEl) {
    return el('label', { className: 'ctrl' }, [el('span', { className: 'ctrl-lbl', text: label }), inputEl]);
  }

  function renderControls(root) {
    var genSel = el('select', { className: 'inp', 'aria-label': 'Model generation' }, [
      el('option', { value: 'gen3', text: 'Gemini 3.x (Public GA)' }),
      el('option', { value: 'gen4', text: 'Gemini 4 (Flat 1M Context)' }),
      el('option', { value: 'gen25', text: 'Gemini 2.5 (Public GA)' }),
    ]);
    genSel.value = state.gen;
    genSel.addEventListener('change', function () { state.gen = genSel.value; renderResults(); });

    var taskSel = el('select', { className: 'inp', 'aria-label': 'Task preset' }, [
      el('option', { value: 'simple', text: 'Simple Q&A' }),
      el('option', { value: 'rag', text: 'Document RAG' }),
      el('option', { value: 'deep', text: 'Deep Analysis' }),
      el('option', { value: 'mixed', text: 'Mixed Agency' }),
    ]);
    taskSel.value = state.task;

    var usersIn = el('input', { className: 'inp', type: 'number', min: '1', max: '1000000', value: String(state.users) });
    usersIn.addEventListener('input', function () { state.users = Math.max(1, Number(usersIn.value) || 1); renderResults(); });

    var asksIn = el('input', { className: 'inp', type: 'number', min: '1', max: '5000', value: String(state.asksPerDay) });
    asksIn.addEventListener('input', function () { state.asksPerDay = Math.max(1, Number(asksIn.value) || 1); renderResults(); });

    var pagesIn = el('input', { className: 'inp', type: 'number', min: '0', max: '1200', value: String(Math.round(state.sharedTokens / C.TOKENS_PER_PAGE)) });
    pagesIn.addEventListener('input', function () {
      var p = Math.max(0, Number(pagesIn.value) || 0);
      state.sharedTokens = Math.round(p * C.TOKENS_PER_PAGE);
      renderResults();
    });

    taskSel.addEventListener('change', function () {
      state.task = taskSel.value;
      var tp = DATA.taskPresets[state.task];
      state.userTokens = tp.userTokens;
      state.outputTokens = tp.outputTokens;
      state.sharedTokens = tp.defaultSharedTokens;
      pagesIn.value = String(Math.round(state.sharedTokens / C.TOKENS_PER_PAGE));
      renderResults();
    });

    var mixS = el('input', { className: 'inp', type: 'number', min: '0', max: '100', value: String(state.mix.S) });
    var mixE = el('input', { className: 'inp', type: 'number', min: '0', max: '100', value: String(state.mix.E) });
    var mixH = el('input', { className: 'inp', type: 'number', min: '0', max: '100', value: String(state.mix.H) });
    [mixS, mixE, mixH].forEach(function (inp) {
      inp.addEventListener('input', function () {
        state.mix = { S: Number(mixS.value) || 0, E: Number(mixE.value) || 0, H: Number(mixH.value) || 0 };
        renderResults();
      });
    });

    var cacheSel = el('select', { className: 'inp', 'aria-label': 'Cache strategy' }, [
      el('option', { value: 'none', text: 'None (0% hit)' }),
      el('option', { value: 'implicit', text: 'Implicit (Free, ~70% hit)' }),
      el('option', { value: 'explicit', text: 'Explicit (Paid, ~90% hit, 1 copy/model)' }),
      el('option', { value: 'multitier', text: 'Multi-Tier (L1 Semantic + L2 Explicit)' }),
    ]);
    cacheSel.value = state.cache;
    cacheSel.addEventListener('change', function () { state.cache = cacheSel.value; renderResults(); });

    var fspSel = el('select', { className: 'inp', 'aria-label': 'FSP commitment' }, [
      el('option', { value: 'none', text: 'None (0%)' }),
      el('option', { value: '1yr', text: '1-Year FSP (-10%)' }),
      el('option', { value: '3yr', text: '3-Year FSP (-20%)' }),
    ]);
    fspSel.value = state.fsp;
    fspSel.addEventListener('change', function () { state.fsp = fspSel.value; renderResults(); });

    var ptSel = el('select', { className: 'inp', 'aria-label': 'Provisioned Throughput' }, [
      el('option', { value: 'no', text: 'No (Pay-As-You-Go)' }),
      el('option', { value: 'yes', text: 'Yes (Compare GSU PT & Hybrid)' }),
    ]);
    ptSel.value = state.pt;
    ptSel.addEventListener('change', function () { state.pt = ptSel.value; renderResults(); });

    var budgetIn = el('input', { className: 'inp', type: 'number', min: '0', step: '1', placeholder: 'Optional', value: state.budgetPerUser ? String(state.budgetPerUser) : '' });
    budgetIn.addEventListener('input', function () {
      state.budgetPerUser = Number(budgetIn.value) > 0 ? Number(budgetIn.value) : null;
      renderResults();
    });

    root.replaceChildren(
      buildControl('Model Generation', genSel),
      buildControl('Task Preset', taskSel),
      buildControl('Active Users', usersIn),
      buildControl('Asks / User / Day', asksIn),
      buildControl('Shared Context (Pages @ 750 tok)', pagesIn),
      buildControl('Simple Tier %', mixS),
      buildControl('Everyday Tier %', mixE),
      buildControl('Heavy Tier %', mixH),
      buildControl('Caching Strategy', cacheSel),
      buildControl('Flexible Savings Plan', fspSel),
      buildControl('Provisioned Throughput', ptSel),
      buildControl('Target Budget ($/user/mo)', budgetIn)
    );
  }

  function renderResults() {
    var r = compute(state);
    var out = document.getElementById('sim-output');
    var maxBar = Math.max(r.baselineUsd, r.activeTotal, 1);

    var kpis = el('section', { className: 'kpi-grid' }, [
      el('div', { className: 'kpi' }, [
        el('div', { className: 'kpi-lbl', text: 'Estimated Monthly Total' }),
        el('div', { className: 'kpi-val', text: fmtUsd(r.activeTotal) }),
        el('div', { className: 'kpi-sub', text: fmtUsd(r.perUser) + '/user/mo · ' + fmtInt(r.monthlyAsks) + ' asks/mo' }),
      ]),
      el('div', { className: 'kpi' }, [
        el('div', { className: 'kpi-lbl', text: 'Optimization Savings' }),
        el('div', { className: 'kpi-val ok', text: r.savingsPct + '%' }),
        el('div', { className: 'kpi-sub', text: 'Down from ' + fmtUsd(r.baselineUsd) + '/mo unoptimized baseline' }),
      ]),
      el('div', { className: 'kpi' }, [
        el('div', { className: 'kpi-lbl', text: 'Context & Pricing Tier' }),
        el('div', { className: 'kpi-val', text: fmtInt(r.totalPrompt) + ' tok' }),
        el('div', { className: 'kpi-sub', text: r.anyLong ? '>200K Pro long-context tier active' : r.gen.longContextNote }),
      ]),
      el('div', { className: 'kpi' }, [
        el('div', { className: 'kpi-lbl', text: 'Billing Mode' }),
        el('div', { className: 'kpi-val sm', text: r.recMode }),
        el('div', { className: 'kpi-sub', text: r.l1Usd > 0 ? 'Includes ' + fmtUsd(r.l1Usd) + '/mo non-FSP L1 cache' : 'All compute FSP-eligible' }),
      ]),
    ]);

    var wfRows = [
      { label: '1. Baseline (100% Heavy, No Cache)', val: r.baselineUsd, color: '#C1452C' },
      { label: '2. After Tiered Model Routing', val: r.afterRoutingUsd, color: '#D5A245' },
      { label: '3. After Context Caching', val: r.afterCacheUsd, color: '#2563EB' },
      { label: '4. After FSP Commitment (Net PayGo)', val: r.payGoFinal, color: '#053254' },
    ];
    var wfCard = el('section', { className: 'panel' }, [
      el('h2', { text: 'Cost Optimization Waterfall (Monthly Estimate)' }),
      el('div', { className: 'wf-list' }, wfRows.map(function (w) {
        var pct = Math.max(2, Math.min(100, Math.round((w.val / maxBar) * 100)));
        return el('div', { className: 'wf-row' }, [
          el('div', { className: 'wf-head' }, [
            el('span', { text: w.label }),
            el('strong', { text: fmtUsd(w.val) + ' (' + fmtUsd(w.val / r.users) + '/user)' }),
          ]),
          el('div', { className: 'wf-track' }, [
            el('div', { className: 'wf-fill', style: { width: pct + '%', background: w.color } }),
          ]),
        ]);
      })),
    ]);

    var tbody = el('tbody', null, r.tiers.map(function (t) {
      return el('tr', null, [
        el('td', { text: t.tier + ' · ' + t.role }),
        el('td', { text: t.name + (t.isLong ? ' (>200K)' : '') }),
        el('td', { className: 'num', text: t.sharePct + '%' }),
        el('td', { className: 'num', text: fmtInt(t.asks) }),
        el('td', { className: 'num', text: '$' + t.inPer1M.toFixed(2) + ' / $' + t.outPer1M.toFixed(2) + ' / $' + t.cacheReadPer1M.toFixed(3) }),
        el('td', { className: 'num', text: t.cacheCopy ? '1 copy' : '—' }),
        el('td', { className: 'num strong', text: fmtUsd(t.netUsd) }),
      ]);
    }));

    var tableCard = el('section', { className: 'panel' }, [
      el('h2', { text: 'Tiered Model Routing Breakdown' }),
      el('table', null, [
        el('thead', null, [
          el('tr', null, [
            el('th', { text: 'Tier' }),
            el('th', { text: 'Model' }),
            el('th', { className: 'num', text: 'Mix' }),
            el('th', { className: 'num', text: 'Asks / Mo' }),
            el('th', { className: 'num', text: 'In / Out / Cache ($/1M)' }),
            el('th', { className: 'num', text: 'Explicit Cache' }),
            el('th', { className: 'num', text: 'Net Monthly Est.' }),
          ]),
        ]),
        tbody,
      ]),
    ]);

    var blocks = [kpis, wfCard, tableCard];

    if (r.ptOn) {
      blocks.push(el('section', { className: 'panel' }, [
        el('h2', { text: 'Provisioned Throughput (GSU) vs. Hybrid vs. PayGo' }),
        el('p', { className: 'sub', text: 'Assumes ' + fmtUsd(r.gsuRate) + '/GSU/mo, minimum 1 GSU per active routed model, and ' + C.PT_PEAK_FACTOR + 'x peak burst factor.' }),
        el('div', { className: 'kpi-grid' }, [
          el('div', { className: 'kpi' }, [
            el('div', { className: 'kpi-lbl', text: 'Full PT (' + r.fullPtGsus + ' GSUs)' }),
            el('div', { className: 'kpi-val', text: fmtUsd(r.fullPtTotal) }),
            el('div', { className: 'kpi-sub', text: 'Min 1 GSU across ' + r.activeModels + ' active models' }),
          ]),
          el('div', { className: 'kpi' }, [
            el('div', { className: 'kpi-lbl', text: 'Hybrid PT + PayGo (' + r.hybridGsus + ' GSUs)' }),
            el('div', { className: 'kpi-val', text: fmtUsd(r.hybridTotal) }),
            el('div', { className: 'kpi-sub', text: 'Baseline GSUs + on-demand burst spillover' }),
          ]),
          el('div', { className: 'kpi' }, [
            el('div', { className: 'kpi-lbl', text: 'Pure PayGo (with FSP)' }),
            el('div', { className: 'kpi-val', text: fmtUsd(r.payGoFinal) }),
            el('div', { className: 'kpi-sub', text: 'Recommended: ' + r.recMode }),
          ]),
        ]),
      ]));
    }

    if (r.budgetVal) {
      var over = r.perUser > r.budgetVal;
      blocks.push(el('section', { className: 'panel ' + (over ? 'warn-border' : 'ok-border') }, [
        el('h2', { text: 'Per-User Monthly Budget Check (' + fmtUsd(r.budgetVal) + '/user/mo)' }),
        el('p', {
          text:
            'Estimated ' + fmtUsd(r.perUser) + '/user/mo (' + Math.round((r.perUser / r.budgetVal) * 100) + '% of target). ' +
            (over
              ? 'Over budget by ' + fmtUsd(r.perUser - r.budgetVal) + '/user/mo — max sustainable volume at current mix is ' + fmtInt(r.maxAsksPerDay) + ' asks/user/day.'
              : 'Within budget with ' + fmtUsd(r.budgetVal - r.perUser) + '/user/mo headroom (supports up to ' + fmtInt(r.maxAsksPerDay) + ' asks/user/day).'),
        }),
      ]));
    }

    out.replaceChildren.apply(out, blocks);
  }

  document.getElementById('btn-print').addEventListener('click', function () { window.print(); });
  document.getElementById('btn-download').addEventListener('click', function () {
    var html = '<!doctype html>\\n' + new XMLSerializer().serializeToString(document.documentElement);
    var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'orbit-token-simulator.html';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  renderControls(document.getElementById('sim-controls'));
  renderResults();
})();`;
}

export function buildInteractiveHtml(result) {
  const clientScript = buildClientScript(result.inputs);
  const scriptSha = crypto.createHash('sha256').update(clientScript, 'utf-8').digest('base64');
  const csp = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `script-src 'sha256-${scriptSha}'`,
    'img-src data:',
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <title>Orbit Token &amp; Cost Simulator (Estimate Only)</title>
  <style>
    :root { --navy:#053254; --gold:#D5A245; --rust:#C1452C; --bg:#F4F6F8; --card:#FFFFFF; --fg:#111827; --muted:#4B5563; --border:#D1D5DB; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 20px 24px 44px; font-family: "Fira Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--fg); }
    .shell { max-width: 1120px; margin: 0 auto; }
    .hdr { background: var(--navy); color: #fff; border-radius: 14px; padding: 18px 22px; display: flex; justify-content: space-between; align-items: flex-start; gap: 14px; flex-wrap: wrap; border-bottom: 4px solid var(--gold); }
    .hdr h1 { margin: 0; font-size: 20px; }
    .hdr p { margin: 5px 0 0; font-size: 12.5px; color: #E5E7EB; }
    .disclaimer { margin: 12px 0 16px; padding: 10px 14px; border-radius: 10px; background: #FEF3C7; border: 1px solid #F59E0B; color: #78350F; font-size: 13px; }
    .btn-row { display: flex; gap: 8px; }
    .btn { border-radius: 999px; border: 1px solid rgba(255,255,255,0.35); background: rgba(255,255,255,0.12); color: #fff; padding: 7px 14px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .btn.primary { background: var(--gold); color: #111827; border-color: var(--gold); }
    .panel { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 16px 18px; margin-bottom: 16px; overflow-x: auto; }
    .panel.warn-border { border-left: 5px solid var(--rust); }
    .panel.ok-border { border-left: 5px solid #059669; }
    .panel h2 { margin: 0 0 12px; font-size: 15px; color: var(--navy); }
    .sub { margin: -4px 0 12px; font-size: 12.5px; color: var(--muted); }
    .ctrl-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 10px; }
    .ctrl { display: flex; flex-direction: column; gap: 4px; }
    .ctrl-lbl { font-size: 11.5px; font-weight: 600; color: var(--muted); }
    .inp { padding: 7px 9px; border: 1px solid var(--border); border-radius: 8px; font: inherit; font-size: 13px; background: #fff; color: var(--fg); }
    .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .kpi { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; }
    .kpi-lbl { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .kpi-val { font-size: 24px; font-weight: 700; margin: 6px 0 4px; color: var(--navy); }
    .kpi-val.ok { color: #047857; }
    .kpi-val.sm { font-size: 16px; }
    .kpi-sub { font-size: 12px; color: var(--muted); }
    .wf-list { display: flex; flex-direction: column; gap: 10px; }
    .wf-head { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 4px; gap: 8px; }
    .wf-track { width: 100%; height: 12px; background: #E5E7EB; border-radius: 999px; overflow: hidden; }
    .wf-fill { height: 100%; border-radius: 999px; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th { text-align: left; color: var(--muted); font-weight: 600; padding: 8px 10px; border-bottom: 1px solid var(--border); white-space: nowrap; }
    th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
    td { padding: 9px 10px; border-bottom: 1px solid var(--border); }
    td.strong { font-weight: 700; color: var(--navy); }
    footer { font-size: 11.5px; color: var(--muted); text-align: center; margin-top: 12px; }
    @media print { .no-print { display: none; } body { background: #fff; padding: 0; } }
  </style>
</head>
<body>
  <div class="shell">
    <header class="hdr">
      <div>
        <h1>Orbit Token &amp; Cost Simulator (Public Vertex AI List Pricing)</h1>
        <p>Interactive zero-server cost modeling for tiered Gemini routing, context caching, FSP commitments, and Provisioned Throughput (GSU).</p>
      </div>
      <div class="btn-row no-print">
        <button type="button" class="btn" id="btn-print">Print / Save PDF</button>
        <button type="button" class="btn primary" id="btn-download">Download HTML</button>
      </div>
    </header>
    <div class="disclaimer"><strong>Estimate only, not official Google Cloud pricing.</strong> Rates are modeled from public Google Cloud Vertex AI list pricing (<code>https://cloud.google.com/vertex-ai/generative-ai/pricing</code>) and may vary by region, billing agreement, and usage profile.</div>
    <section class="panel no-print">
      <h2>Workload &amp; Architecture Controls</h2>
      <div id="sim-controls" class="ctrl-grid"></div>
    </section>
    <div id="sim-output"></div>
    <footer>Orbit Kit for Antigravity · Clean-Room Token Simulator · Estimate only, not official Google Cloud pricing</footer>
  </div>
  <script>${clientScript}</script>
</body>
</html>
`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        'Usage: node simulate_tokens.mjs [options]',
        '  --users <n>            Active users (default: 100)',
        '  --asks-per-day <n>     Asks per user per workday (default: 20)',
        '  --pages <n>            Shared context pages at 750 tok/page',
        '  --shared-tokens <n>    Shared context tokens per ask (overrides --pages)',
        '  --mix <S-E-H>          Tier routing mix summing to 100 (default: 50-35-15)',
        '  --task <mode>          simple | rag | deep | mixed (default: mixed)',
        '  --hours <n>            Active business hours/day (default: 10)',
        '  --cache <mode>         none | implicit | explicit | multitier (default: implicit)',
        '  --pt <no|yes>          Compare Provisioned Throughput GSU (default: no)',
        '  --fsp <none|1yr|3yr>   Flexible Savings Plan discount: 0%, 10%, 20% (default: none)',
        '  --gen <gen3|gen4|gen25> Public GA Gemini generation (default: gen3)',
        '  --budget <usd>         Target monthly USD budget per user',
        '  --user-tokens <n>      Override user prompt tokens per ask',
        '  --output-tokens <n>    Override output/thinking tokens per ask',
        '  --json                 Output structured JSON',
        '  --html-out <path>      Write zero-server CSP-safe interactive HTML simulator',
      ].join('\n'),
    );
    return;
  }

  const res = simulate(opts);
  if (opts.htmlOut) {
    fs.mkdirSync(path.dirname(opts.htmlOut), { recursive: true });
    fs.writeFileSync(opts.htmlOut, buildInteractiveHtml(res), 'utf-8');
  }
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(formatMarkdown(res));
    if (opts.htmlOut) {
      console.log(`\nWrote interactive Orbit Preview HTML simulator: ${opts.htmlOut}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}
