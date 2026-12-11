/**
 * Provenance: Created by Peter Fisher (github.com/peterfishergcp/agy_orbit-kit) | PF-ORBIT-KIT
 * Local Antigravity Transcript Usage & Context Hygiene Scanner (`usage_hygiene.mjs`)
 *
 * Security & privacy invariants:
 *   - Zero BigQuery queries, zero /tmp writes, zero child_process calls.
 *   - Reads only regular non-symlink `transcript.jsonl` files under Antigravity brain dirs.
 *   - Optional authoritative spend-cap banner uses read-only HTTPS GET via `tls_ca.mjs`
 *     with strict non-private/non-metadata host validation, zero redirects, and fail-open fallback.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { httpsGetBuffer } from './tls_ca.mjs';

const MAX_TRANSCRIPT_BYTES = 250 * 1024 * 1024;
const HEAVY_CONTEXT_THRESHOLD = 150_000;
const ESTIMATE_LABEL = 'Local Transcript Estimate (not official billing)';

// Blended public reference rates (USD / 1M tokens) strictly for local ballpark awareness.
const LOCAL_EST_RATES = Object.freeze({
  inputPer1M: 0.75,
  cacheReadPer1M: 0.075,
  outputPer1M: 3.75,
});

function emptyBucket() {
  return {
    turns: 0,
    userPrompts: 0,
    delegations: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedUsd: 0,
  };
}

export function estimateLocalCostUsd(bucket) {
  if (!bucket) return 0;
  const usd =
    ((Number(bucket.inputTokens) || 0) / 1e6) * LOCAL_EST_RATES.inputPer1M +
    ((Number(bucket.cacheReadTokens) || 0) / 1e6) * LOCAL_EST_RATES.cacheReadPer1M +
    ((Number(bucket.outputTokens) || 0) / 1e6) * LOCAL_EST_RATES.outputPer1M;
  return Math.round(usd * 100) / 100;
}

export function cacheHitPercent(bucket) {
  const denom = (Number(bucket && bucket.inputTokens) || 0) + (Number(bucket && bucket.cacheReadTokens) || 0);
  if (denom <= 0) return 0;
  return Math.round(((Number(bucket.cacheReadTokens) || 0) / denom) * 1000) / 10;
}

function addStep(bucket, inp, cacheRead, out, isTurn, isUser, delegations) {
  if (isTurn) bucket.turns += 1;
  if (isUser) bucket.userPrompts += 1;
  bucket.delegations += delegations;
  bucket.inputTokens += inp;
  bucket.cacheReadTokens += cacheRead;
  bucket.outputTokens += out;
  bucket.totalTokens += inp + cacheRead + out;
}

export function discoverBrainRoots(explicitDirs = []) {
  const candidates = Array.isArray(explicitDirs) && explicitDirs.length > 0 ? [...explicitDirs] : [];
  if (candidates.length === 0) {
    if (process.env.ANTIGRAVITY_BRAIN_DIR && process.env.ANTIGRAVITY_BRAIN_DIR.trim()) {
      candidates.push(process.env.ANTIGRAVITY_BRAIN_DIR.trim());
    }
    candidates.push(path.join(os.homedir(), '.gemini', 'antigravity', 'brain'));
    candidates.push(path.join(os.homedir(), '.gemini', 'jetski', 'brain'));
  }

  const seen = new Set();
  const valid = [];
  for (const dir of candidates) {
    try {
      const st = fs.lstatSync(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      const real = fs.realpathSync(dir);
      if (seen.has(real)) continue;
      seen.add(real);
      valid.push(real);
    } catch {
      // Skip non-existent or unreadable brain directories cleanly.
    }
  }
  return valid;
}

async function analyzeTranscriptFile(txPath, convId, nowMs, windows) {
  const conv = {
    convId,
    shortId: String(convId || '').slice(0, 8),
    lastAt: '',
    lastMs: 0,
    previewPrompt: '',
    turns: 0,
    delegations: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    peakContextTokens: 0,
  };

  const stream = fs.createReadStream(txPath, { encoding: 'utf-8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line || line[0] !== '{') continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    const createdAt = typeof obj.created_at === 'string' ? obj.created_at : '';
    const stepMs = createdAt ? Date.parse(createdAt) || 0 : 0;
    if (createdAt && stepMs >= conv.lastMs) {
      conv.lastMs = stepMs;
      conv.lastAt = createdAt;
    }

    const isUser = obj.type === 'USER_INPUT';
    if (isUser && !conv.previewPrompt && typeof obj.content === 'string') {
      const cleaned = obj.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (cleaned) conv.previewPrompt = cleaned.slice(0, 84);
    }

    const inp = Math.max(0, Number(obj.input_tokens) || 0);
    const cacheRead = Math.max(0, Number(obj.cache_read_tokens) || 0);
    const out = Math.max(0, Number(obj.output_tokens) || 0);
    const hasTokens = inp > 0 || cacheRead > 0 || out > 0;
    const isTurn = obj.type === 'PLANNER_RESPONSE' || hasTokens;

    let delegations = 0;
    if (Array.isArray(obj.tool_calls)) {
      for (const tc of obj.tool_calls) {
        const name = (tc && (tc.name || tc.tool_name || (tc.function && tc.function.name))) || '';
        if (name === 'invoke_subagent' || name === 'swarm') delegations += 1;
      }
    }

    const turnCtx = inp + cacheRead;
    if (turnCtx > conv.peakContextTokens) conv.peakContextTokens = turnCtx;

    if (isTurn) conv.turns += 1;
    conv.delegations += delegations;
    conv.inputTokens += inp;
    conv.cacheReadTokens += cacheRead;
    conv.outputTokens += out;
    conv.totalTokens += inp + cacheRead + out;

    addStep(windows.allTime, inp, cacheRead, out, isTurn, isUser, delegations);
    if (stepMs > 0) {
      const ageMs = nowMs - stepMs;
      if (ageMs >= 0 && ageMs <= 5 * 3600 * 1000) addStep(windows.last5h, inp, cacheRead, out, isTurn, isUser, delegations);
      if (ageMs >= 0 && ageMs <= 24 * 3600 * 1000) addStep(windows.last24h, inp, cacheRead, out, isTurn, isUser, delegations);
      if (ageMs >= 0 && ageMs <= 7 * 24 * 3600 * 1000) addStep(windows.last7d, inp, cacheRead, out, isTurn, isUser, delegations);
    }
  }
  return conv;
}

export async function scanLocalTranscripts({
  brainDirs = [],
  nowMs = Date.now(),
  heavyThreshold = HEAVY_CONTEXT_THRESHOLD,
  topN = 10,
} = {}) {
  const roots = discoverBrainRoots(brainDirs);
  const windows = {
    last5h: emptyBucket(),
    last24h: emptyBucket(),
    last7d: emptyBucket(),
    allTime: emptyBucket(),
  };

  const conversations = [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith('.')) continue;
      const txPath = path.join(root, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = fs.lstatSync(txPath);
        if (!st.isFile() || st.isSymbolicLink() || st.size === 0 || st.size > MAX_TRANSCRIPT_BYTES) continue;
        const summary = await analyzeTranscriptFile(txPath, ent.name, nowMs, windows);
        if (summary.totalTokens > 0 || summary.turns > 0) conversations.push(summary);
      } catch {
        continue;
      }
    }
  }

  for (const k of Object.keys(windows)) {
    windows[k].estimatedUsd = estimateLocalCostUsd(windows[k]);
    windows[k].cacheHitPct = cacheHitPercent(windows[k]);
  }

  const heavyThreads = conversations
    .filter((c) => c.peakContextTokens > heavyThreshold)
    .sort((a, b) => b.peakContextTokens - a.peakContextTokens)
    .slice(0, topN);

  const topConversations = conversations
    .slice()
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, topN);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    conversationsScanned: conversations.length,
    heavyThresholdTokens: heavyThreshold,
    estimateLabel: ESTIMATE_LABEL,
    windows,
    heavyThreads,
    topConversations,
  };
}

function isDisallowedStatusHost(hostname) {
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
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (h.includes(':') && (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('::ffff:'))) {
    return true;
  }
  return false;
}

export async function fetchAuthoritativeSpendCapStatus(
  urlStr,
  { httpsGet = httpsGetBuffer, timeoutMs = 4000 } = {},
) {
  const raw = String(urlStr || '').trim();
  if (!raw) return { configured: false, available: false };
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { configured: false, available: false, error: 'Invalid spendCapStatusUrl' };
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || isDisallowedStatusHost(parsed.hostname)) {
    return { configured: false, available: false, error: 'Refused unsafe spendCapStatusUrl' };
  }
  try {
    const buf = await httpsGet(parsed.toString(), {
      allowedHosts: new Set([parsed.hostname.toLowerCase()]),
      maxBytes: 64 * 1024,
      timeoutMs,
      redirectsLeft: 0,
    });
    const data = JSON.parse(buf.toString('utf-8'));
    if (!data || typeof data !== 'object') {
      return { configured: true, available: false, error: 'Invalid JSON response' };
    }
    const usd = Math.max(0, Number(data.usd) || 0);
    const capUsd = Math.max(0, Number(data.capUsd ?? data.monthlyCapUsd) || 0);
    const computedPct = capUsd > 0 ? Math.round((usd / capUsd) * 1000) / 10 : 0;
    const percent = Number.isFinite(Number(data.percent)) ? Math.max(0, Number(data.percent)) : computedPct;
    const state = ['ok', 'cooldown', 'capped', 'closed'].includes(String(data.state || '').toLowerCase())
      ? String(data.state).toLowerCase()
      : 'ok';
    const mode = data.mode === 'enforce' ? 'enforce' : 'monitor';
    const severity =
      percent >= 100 || state === 'capped' || state === 'cooldown'
        ? 'capped'
        : percent >= 80
          ? 'warning'
          : 'ok';
    return {
      configured: true,
      available: true,
      month: typeof data.month === 'string' ? data.month.slice(0, 7) : '',
      usd: Math.round(usd * 100) / 100,
      capUsd: Math.round(capUsd * 100) / 100,
      percent: Math.round(percent * 10) / 10,
      state,
      mode,
      severity,
      itContactEmail: typeof data.itContactEmail === 'string' ? data.itContactEmail.trim().slice(0, 120) : '',
    };
  } catch (err) {
    return {
      configured: true,
      available: false,
      error: String((err && err.message) || 'Unavailable'),
    };
  }
}
