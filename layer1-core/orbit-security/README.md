# Orbit Security Guardrails (`orbit-security`)

Always-on secure coding guardrails, IAM and Secret Manager hygiene audits, and OWASP/Well-Architected/Assured Workloads architecture reviews.

- **Orbit Kit Tier:** Layer 1 Core (Always-On Security & IAM Guardrails)
- **Bundled Skills:** 2
- **License:** Apache-2.0 *(Not an officially supported Google product.)*

## What's Included

| Slash Command | Summary |
| :--- | :--- |
| `/ob-iam-secret-hygiene` | Audits IAM policies, service accounts, repository files, and deployment manifests to eliminate primitive roles (roles/owner, roles/editor), default compute service accounts, service-account... |
| `/ob-security-audit` | Performs a comprehensive, zero-install security audit of code, APIs, MCP servers, and Google Cloud architectures against OWASP Top 10, Google Cloud Well-Architected Framework (Security... |

### UI & Standing Rules
- **UI Panel:** Skills-only plugin (no UI sidecar).
- **Standing Rules:** Includes `rules/AGENTS.md` enforcing zero hardcoded secrets or SA keys, parameterized SQL, zero unsafe DOM sinks, loopback defaults, and end-user identity passthrough.

## Quick Start Prompts

- `/ob-security-audit Audit this code or architecture for security risks`
- `/ob-iam-secret-hygiene Check manifests for hardcoded secrets and broad IAM roles`

## Cross-Platform & Prerequisites

Zero external dependencies; runs across macOS, Windows, and Linux.

## Attribution & Source

- **Repository:** `peterfishergcp/agy_orbit-kit` (Orbit Kit for Antigravity)
- **Maintainer / Origin:** Peter Fisher (`PF-ORBIT-KIT`)
- **Security Posture:** Zero external npm runtime dependencies, zero compiled binaries, pure safe DOM UI construction, and fail-closed SHA-256 verification.
