# Orbit Automations (`orbit-automations`)

Guided setup for recurring read-only local automations and scheduled refresh workflows.

- **Orbit Kit Tier:** Layer 1 Core (Scheduled Briefings & Compaction)
- **Bundled Skills:** 1
- **License:** Apache-2.0 *(Not an officially supported Google product.)*

## What's Included

| Slash Command | Summary |
| :--- | :--- |
| `/ob-automations` | Configures IANA timezone, run hours, and workspace permissions for the 4 opt-in Antigravity Scheduled Automations (Morning Kickoff Brief via /ob-daily-brief, Twice-Daily Follow-Up Plan via... |

### UI & Standing Rules
- **UI Panel:** Skills-only plugin (no UI sidecar).
- **Standing Rules:** None (configures opt-in read-only local schedules without auto-enabling automations silently).

## Quick Start Prompts

- `/ob-automations Design a recurring morning kickoff automation`

## Cross-Platform & Prerequisites

Works locally on macOS, Windows, and Linux using Antigravity's built-in Automations panel.

## Attribution & Source

- **Repository:** `peterfishergcp/agy_orbit-kit` (Orbit Kit for Antigravity)
- **Maintainer / Origin:** Peter Fisher (`PF-ORBIT-KIT`)
- **Security Posture:** Zero external npm runtime dependencies, zero compiled binaries, pure safe DOM UI construction, and fail-closed SHA-256 verification.
