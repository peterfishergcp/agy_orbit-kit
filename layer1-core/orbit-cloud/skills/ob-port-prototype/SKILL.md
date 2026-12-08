---
name: ob-port-prototype
description: Imports exported prototypes from third-party rapid builders (Replit, Lovable, Bolt, v0, or static ZIP drops), extracts a clean PRD, data schema, and brand palette, strips insecure shortcuts, rebuilds a zero-server Stage 1 HTML preview, and prepares a dry-run Zone 2 Cloud Run + IAP migration blueprint. Trigger on /ob-port-prototype, "port this prototype", "migrate from Replit", "migrate from Lovable", "migrate from Bolt", or "rescue prototype". Don't use for executing untrusted build scripts before inspecting them or deploying public unauthenticated Cloud Run services.
---

# Port External Prototype (`/ob-port-prototype`)

Turn a third-party rapid prototype export into a clean, agency-governed application in two safe stages: **Stage 1** (local zero-server interactive preview) and **Stage 2** (Zone 2 Google Cloud Run behind Identity-Aware Proxy).

## Phase 0 - Untrusted Export Inspection Gate (Read-Only)
1. **Do NOT run `npm install`, `pip install`, `sh`, or post-install hooks** on an unreviewed export.
2. Inventory routes, components, mock datasets, environment variables (`.env.example`), and package manifests read-only.
3. Flag and refuse to copy any embedded secrets, API keys, service-account JSON files, analytics trackers, hardcoded tenant URLs, or proprietary vendor runtime shims (for example `.replit`, vendor DB proxies, or inline auth bypasses).

## Phase 1 - Extract Architecture Artifacts
Produce three concise Markdown artifacts for owner confirmation before writing production code:
1. **Product Requirements Summary (PRD):** Primary user persona, top 3-5 workflows, explicit out-of-scope items, and data classification (`zone-1-public` or `zone-2-internal`).
2. **Logical Data Schema:** Entities, columns, primary/foreign keys, retention period, and recommended Zone 2 storage target (BigQuery read-only analytics, Cloud SQL/AlloyDB transactional, or Firestore document state).
3. **Brand & Layout Tokens:** Extracted hex palette (`#RRGGBB`), light/dark surfaces, typography stack, and navigation geometry mapped onto the agency's Layer 3 `agency-config.json` palette when required.

## Phase 2 - Rebuild Stage 1 Zero-Server HTML Preview
1. Write a clean, single-file self-contained HTML preview using synthetic sample data only.
2. Enforce zero unsafe DOM sinks (`createElement`, `createElementNS`, and `textContent` only - never `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`).
3. Bind zero local network ports and require zero external runtime CDNs where offline viewing is expected.
4. Save the artifact to the conversation artifact directory (`UserFacing: true`) and optionally copy to `~/.gemini/antigravity/plugin_data/orbit-kit/deliverables/` for viewing inside **Orbit Preview**.

## Phase 3 - Stage 2 Zone 2 Cloud Run + IAP Handoff (Dry-Run First)
1. Generate a minimal containerized backend skeleton running as a non-root user, defaulting local bind to `127.0.0.1`, loading secrets exclusively via Google Cloud Secret Manager (`--set-secrets`), and using parameterized SQL bindings (`@param` / `$1`).
2. Emit `.dockerignore` and `.gcloudignore` excluding `.env*`, `*credentials*.json`, `*.pem`, `*.key`, and local test fixtures.
3. Print the exact **dry-run** `gcloud run deploy` command paired with `--no-allow-unauthenticated`, `--ingress internal-and-cloud-load-balancing`, and the pre-provisioned dedicated runtime service account (`orbitapp-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com` - never the default compute service account), plus rollback commands.
4. Pause and hand off to `/ob-deploy-cloudrun` and IT Admin review before executing any deployment command.
