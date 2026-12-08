-- Copyright 2026 Google LLC
--
-- Licensed under the Apache License, Version 2.0 (the "License");
-- you may not use this file except in compliance with the License.
-- You may obtain a copy of the License at
--
--     https://www.apache.org/licenses/LICENSE-2.0
--
-- Unless required by applicable law or agreed to in writing, software
-- distributed under the License is distributed on an "AS IS" BASIS,
-- WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
-- See the License for the specific language governing permissions and
-- limitations under the License.

-- Read-only BigQuery view templates for the Tier B Agency Skill & Telemetry Hub.
-- Replace YOUR_PROJECT_ID and YOUR_TRACE_DATASET before running in BigQuery.
-- Grant the hub runtime service account ONLY `roles/bigquery.dataViewer` on the
-- `antigravity_telemetry` dataset and `roles/bigquery.jobUser` on the project.

CREATE SCHEMA IF NOT EXISTS `YOUR_PROJECT_ID.antigravity_telemetry`
OPTIONS (location = 'US');

CREATE OR REPLACE VIEW `YOUR_PROJECT_ID.antigravity_telemetry.v_model_usage_daily` AS
SELECT
  DATE(start_time) AS usage_date,
  STRING(attributes['gen_ai.request.model']) AS model_name,
  SAFE_CAST(STRING(attributes['gen_ai.usage.input_tokens']) AS INT64) AS input_tokens,
  COALESCE(SAFE_CAST(STRING(attributes['gen_ai.usage.cache_read_input_tokens']) AS INT64), 0) AS cached_tokens,
  SAFE_CAST(STRING(attributes['gen_ai.usage.output_tokens']) AS INT64) AS output_tokens
FROM `YOUR_PROJECT_ID.YOUR_TRACE_DATASET._AllSpans`
WHERE start_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 90 DAY)
  AND STRING(attributes['gen_ai.request.model']) IS NOT NULL;

CREATE OR REPLACE VIEW `YOUR_PROJECT_ID.antigravity_telemetry.v_seat_activation_funnel` AS
SELECT
  DATE(event_timestamp) AS report_date,
  COUNT(DISTINCT user_principal_hash) AS active_users
FROM `YOUR_PROJECT_ID.antigravity_telemetry.seat_activity_events`
WHERE event_timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 90 DAY)
GROUP BY report_date;

CREATE OR REPLACE VIEW `YOUR_PROJECT_ID.antigravity_telemetry.v_cloudrun_inventory` AS
SELECT
  resource_name,
  location,
  service_account,
  ingress_setting,
  last_observed_at
FROM `YOUR_PROJECT_ID.antigravity_telemetry.cloudrun_posture_snapshots`
WHERE last_observed_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY);
