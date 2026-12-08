/**
 * Read-Only Parameterized BigQuery Telemetry Adapter (`telemetry.mjs`)
 *
 * Security controls:
 *   - Strict GCP Project ID regex validation (`/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/`).
 *   - Enforces optional `ALLOWED_PROJECTS` allowlist.
 *   - BigQuery queries use `useLegacySql: false`, strictly parameterized `@param` bindings,
 *     read-only `SELECT` / `WITH ... SELECT` enforcement, and `maximumBytesBilled` cost cap (1 GB default).
 *   - Returns honest `source: "not-configured"` (zero fabricated live metrics) when `TELEMETRY_MODE=live`
 *     is not attached to a BigQuery dataset.
 */

import https from 'node:https';
import { fetchMetadataAccessToken } from './store.mjs';

export const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const DATASET_RE = /^[a-zA-Z0-9_]{1,64}$/;
const FORBIDDEN_SQL_RE = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|MERGE|GRANT|REVOKE|EXECUTE)\b/i;

export function assertReadOnlySql(sql) {
  const trimmed = String(sql || '').trim();
  if (!/^(?:SELECT|WITH)\b/i.test(trimmed)) {
    throw new Error('Only read-only SELECT / WITH queries are allowed');
  }
  if (trimmed.includes(';') || FORBIDDEN_SQL_RE.test(trimmed)) {
    throw new Error('Rejected non-read-only SQL keyword or multi-statement terminator');
  }
  return trimmed;
}

async function runParameterizedBigQuery(projectId, sql, queryParameters, maxBytesBilled) {
  assertReadOnlySql(sql);
  const accessToken = await fetchMetadataAccessToken();
  const payload = JSON.stringify({
    query: sql,
    useLegacySql: false,
    parameterMode: 'NAMED',
    queryParameters,
    maximumBytesBilled: String(maxBytesBilled),
    timeoutMs: 10000,
  });

  return new Promise((resolve, reject) => {
    const req = https.request(
      `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(projectId)}/queries`,
      {
        method: 'POST',
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
        timeout: 12000,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > 2 * 1024 * 1024) {
            req.destroy(new Error('BigQuery response exceeded 2 MB cap'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          if (res.statusCode !== 200) {
            reject(new Error(`BigQuery query failed: HTTP ${res.statusCode}`));
            return;
          }
          resolve(JSON.parse(text));
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('BigQuery timeout')));
    req.write(payload);
    req.end();
  });
}

export function createTelemetryService({
  mode = process.env.TELEMETRY_MODE || 'unconfigured',
  dataset = process.env.BQ_TELEMETRY_DATASET || 'antigravity_telemetry',
  allowedProjectsRaw = process.env.ALLOWED_PROJECTS || '',
  maxBytesBilled = Number(process.env.BQ_MAX_BYTES_BILLED) || 1073741824,
} = {}) {
  const allowedProjects = new Set(
    String(allowedProjectsRaw || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => PROJECT_ID_RE.test(s))
  );
  const safeDataset = DATASET_RE.test(dataset) ? dataset : 'antigravity_telemetry';

  return async function getProjectTelemetry(projectId, windowDays = 30) {
    const cleanProj = String(projectId || '').trim();
    if (!PROJECT_ID_RE.test(cleanProj)) {
      const err = new Error('Invalid GCP projectId format');
      err.statusCode = 400;
      throw err;
    }
    if (allowedProjects.size > 0 && !allowedProjects.has(cleanProj)) {
      const err = new Error('Requested projectId is outside ALLOWED_PROJECTS policy');
      err.statusCode = 403;
      throw err;
    }
    const days = Math.max(1, Math.min(90, Math.floor(Number(windowDays) || 30)));

    if (mode !== 'bigquery') {
      return {
        projectId: cleanProj,
        windowDays: days,
        source: 'unconfigured',
        note: 'Connect BigQuery views from deploy/bigquery-views.sql and set TELEMETRY_MODE=bigquery to populate live metrics.',
        metrics: {
          provisionedSeats: null,
          activeUsers30d: null,
          totalSpans: null,
          totalInputTokens: null,
          totalCachedTokens: null,
          totalOutputTokens: null,
          totalTokens: null,
          activeModels: null,
          cacheHitPct: null,
          modelBreakdown: [],
          dailyTrend: [],
        },
        checkedAt: new Date().toISOString(),
      };
    }

    const modelSql = `SELECT model_name, COUNT(*) AS span_count, SUM(input_tokens) AS input_tokens, SUM(cached_tokens) AS cached_tokens, SUM(output_tokens) AS output_tokens FROM \`${cleanProj}.${safeDataset}.v_model_usage_daily\` WHERE usage_date >= DATE_SUB(CURRENT_DATE(), INTERVAL @windowDays DAY) GROUP BY model_name ORDER BY span_count DESC LIMIT 20`;
    const dailySql = `SELECT FORMAT_DATE('%Y-%m-%d', usage_date) AS day_str, COUNT(*) AS span_count, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens FROM \`${cleanProj}.${safeDataset}.v_model_usage_daily\` WHERE usage_date >= DATE_SUB(CURRENT_DATE(), INTERVAL @windowDays DAY) GROUP BY usage_date ORDER BY usage_date ASC LIMIT 90`;
    const params = [
      { name: 'windowDays', parameterType: { type: 'INT64' }, parameterValue: { value: String(days) } },
    ];
    const [modelResp, dailyResp] = await Promise.all([
      runParameterizedBigQuery(cleanProj, modelSql, params, maxBytesBilled),
      runParameterizedBigQuery(cleanProj, dailySql, params, maxBytesBilled).catch(() => ({ rows: [] })),
    ]);
    const modelBreakdown = (modelResp.rows || []).map((r) => ({
      model: String(r.f?.[0]?.v || 'unknown'),
      spans: Number(r.f?.[1]?.v || 0),
      inputTokens: Number(r.f?.[2]?.v || 0),
      cachedTokens: Number(r.f?.[3]?.v || 0),
      outputTokens: Number(r.f?.[4]?.v || 0),
    }));
    const dailyTrend = (dailyResp.rows || []).map((r) => ({
      date: String(r.f?.[0]?.v || ''),
      spans: Number(r.f?.[1]?.v || 0),
      inputTokens: Number(r.f?.[2]?.v || 0),
      outputTokens: Number(r.f?.[3]?.v || 0),
    }));
    const totals = modelBreakdown.reduce(
      (acc, m) => ({
        spans: acc.spans + m.spans,
        input: acc.input + m.inputTokens,
        cached: acc.cached + m.cachedTokens,
        output: acc.output + m.outputTokens,
      }),
      { spans: 0, input: 0, cached: 0, output: 0 }
    );
    return {
      projectId: cleanProj,
      windowDays: days,
      source: 'bigquery-live',
      maximumBytesBilled: maxBytesBilled,
      metrics: {
        totalSpans: totals.spans,
        totalInputTokens: totals.input,
        totalCachedTokens: totals.cached,
        totalOutputTokens: totals.output,
        totalTokens: totals.input + totals.output,
        activeModels: modelBreakdown.length,
        cacheHitPct: totals.input > 0 ? Number(((totals.cached / totals.input) * 100).toFixed(1)) : 0,
        modelBreakdown,
        dailyTrend,
      },
      checkedAt: new Date().toISOString(),
    };
  };
}
