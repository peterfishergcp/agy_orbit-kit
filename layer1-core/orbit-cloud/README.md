# Orbit Cloud Engineering (`orbit-cloud`)

BigQuery SQL translation, Google Cloud CLI onboarding, IAP-protected Cloud Run deployment, legacy refactoring, official Marketplace cloud skill lookup, and /ob-port-prototype.

- **Orbit Kit Tier:** Layer 1 Core (Google Cloud Engineering, BigQuery & Prototype Rescue)
- **Bundled Skills:** 6
- **License:** Apache-2.0 *(Not an officially supported Google product.)*

## What's Included

| Slash Command | Summary |
| :--- | :--- |
| `/ob-bigquery-architect` | Translates legacy SQL (SQL Server T-SQL, Oracle PL/SQL, DB2, PostgreSQL) to BigQuery Standard SQL, designs partitioned/clustered schemas, enforces dry-run and maximumBytesBilled cost... |
| `/ob-connect-cloud` | Fast, plain-English Google Cloud sign-in and Application Default Credentials (ADC) helper using gcloud auth login --update-adc. Handles authentication only (no service or MCP server checks... |
| `/ob-deploy-cloudrun` | Prepares, hardens, and deploys web apps, APIs, and MCP services to Google Cloud Run directly from source (gcloud run deploy --source . via remote Cloud Build—zero local Docker required)... |
| `/ob-find-cloud-skill` | Dynamically locates and fetches specialized official Google Cloud and developer skills from github.com/google/skills over HTTPS 443 on demand (covering GKE, AlloyDB, Cloud SQL, Spanner... |
| `/ob-modernize-refactor` | Refactors, modernizes, or migrates legacy applications using a stage-gated 3-phase engineering protocol (Stage 0 Untrusted Build Inspection Gate, Stage 1 6-Section Architectural Blueprint &... |
| `/ob-port-prototype` | Imports exported prototypes from third-party rapid builders (Replit, Lovable, Bolt, v0, or static ZIP drops), extracts a clean PRD, data schema, and brand palette, strips insecure... |

### UI & Standing Rules
- **UI Panel:** Skills-only plugin (no UI sidecar).
- **Standing Rules:** None (enforces dry-run checks, parameterized BigQuery SQL with `maximumBytesBilled`, and IAP-protected Cloud Run defaults inside each skill).

## Quick Start Prompts

- `/ob-port-prototype Inspect an exported prototype and plan a Zone 2 Cloud Run migration`
- `/ob-connect-cloud Verify my gcloud CLI and agency project setup`
- `/ob-bigquery-architect Translate legacy SQL to parameterized BigQuery SQL`

## Cross-Platform & Prerequisites

Cross-platform (macOS, Windows, Linux). Cloud deployment and live BigQuery queries require `gcloud` CLI authenticated via `gcloud auth login --update-adc` (guided by `/ob-connect-cloud`).

## Attribution & Source

- **Repository:** `peterfishergcp/agy_orbit-kit` (Orbit Kit for Antigravity)
- **Maintainer / Origin:** Peter Fisher (`PF-ORBIT-KIT`)
- **Security Posture:** Zero external npm runtime dependencies, zero compiled binaries, pure safe DOM UI construction, and fail-closed SHA-256 verification.
