-- Copyright 2026 Google LLC
-- SPDX-License-Identifier: Apache-2.0
--
-- Orbit Kit Wave 4: Cloud Sandbox Fleet Visibility & Audit Queries
-- Target: Cloud Logging Log Analytics (_Default / _AllLogs linked dataset) or BigQuery Log Sink
-- Guardrail: STRICTLY READ-ONLY SELECT statements. Always set maximumBytesBilled (e.g., 1 GB).
-- Replace `YOUR_PROJECT_ID.YOUR_LOG_DATASET` with your agency's linked Cloud Logging dataset.

-- 1. Active IAP TCP SSH Tunnel Sessions by Principal (Last 7 Days)
SELECT
  TIMESTAMP_TRUNC(timestamp, HOUR) AS hour_utc,
  proto_payload.audit_log.authentication_info.principal_email AS principal_email,
  proto_payload.audit_log.method_name AS iap_method,
  proto_payload.audit_log.resource_name AS target_resource,
  COUNT(*) AS tunnel_events
FROM `YOUR_PROJECT_ID.YOUR_LOG_DATASET._AllLogs`
WHERE
  timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 7 DAY)
  AND proto_payload.audit_log.service_name = 'iap.googleapis.com'
GROUP BY 1, 2, 3, 4
ORDER BY hour_utc DESC, tunnel_events DESC
LIMIT 200;

-- 2. Host Linux auditd & Auth Activity Streamed by Google Cloud Ops Agent (Last 24 Hours)
SELECT
  timestamp,
  JSON_VALUE(resource.labels, '$.instance_id') AS instance_id,
  JSON_VALUE(resource.labels, '$.zone') AS zone,
  REGEXP_EXTRACT(log_name, r'[^/]+$') AS log_stream,
  SUBSTR(COALESCE(text_payload, JSON_VALUE(json_payload, '$.message')), 1, 240) AS event_preview
FROM `YOUR_PROJECT_ID.YOUR_LOG_DATASET._AllLogs`
WHERE
  timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 24 HOUR)
  AND (
    log_name LIKE '%orbit_auditd%'
    OR log_name LIKE '%orbit_auth%'
    OR log_name LIKE '%orbit_lifecycle%'
  )
ORDER BY timestamp DESC
LIMIT 250;

-- 3. Shielded VM Integrity Verification Events (Flag Any Non-Passing Boot Measurement)
SELECT
  timestamp,
  JSON_VALUE(resource.labels, '$.instance_id') AS instance_id,
  JSON_VALUE(resource.labels, '$.zone') AS zone,
  severity,
  JSON_VALUE(json_payload, '$.earlyBootReportEvent.policyEvaluationPassed') AS early_boot_passed,
  JSON_VALUE(json_payload, '$.lateBootReportEvent.policyEvaluationPassed') AS late_boot_passed
FROM `YOUR_PROJECT_ID.YOUR_LOG_DATASET._AllLogs`
WHERE
  timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY)
  AND log_name LIKE '%compute.googleapis.com%2Fshielded_vm_integrity%'
ORDER BY timestamp DESC
LIMIT 100;

-- 4. Logged Cloud NAT Egress Summary (Detect Unexpected High-Volume Outbound Targets)
SELECT
  JSON_VALUE(json_payload, '$.connection.src_ip') AS sandbox_private_ip,
  JSON_VALUE(json_payload, '$.connection.dest_ip') AS destination_ip,
  JSON_VALUE(json_payload, '$.connection.dest_port') AS destination_port,
  COUNT(*) AS connection_count
FROM `YOUR_PROJECT_ID.YOUR_LOG_DATASET._AllLogs`
WHERE
  timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 24 HOUR)
  AND log_name LIKE '%compute.googleapis.com%2Fnat_flows%'
GROUP BY 1, 2, 3
ORDER BY connection_count DESC
LIMIT 100;
