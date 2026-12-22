# Orbit Hub (`orbit-hub`)

Workspace hub sidecar with display-only M-W-F bulletins, local Markdown memory, initiatives, stakeholders, and clean skill export/sharing.

- **Orbit Kit Tier:** Layer 1 Core (Workspace Hub, Memory & Operations)
- **Bundled Skills:** 11
- **License:** Apache-2.0 *(Not an officially supported Google product.)*

## What's Included

| Slash Command | Summary |
| :--- | :--- |
| `/ob-break-down-meeting` | Breaks down any Google Calendar meeting, Meet video recording, Notes by Gemini multi-tab Google Doc, or raw transcript into a plain-English TL;DR, timestamped key themes and caveats, an... |
| `/ob-deep-research` | Conduct deep, multi-agent research on complex topics by spawning parallel subagents that independently search, analyze, and synthesize information. Use for broad surveys, multi-angle... |
| `/ob-followup-plan` | Executes a structured Follow-Up & Action Item sweep across ~/.gemini/antigravity/plugin_data/orbit-kit/memory/action_items.md, recent meeting notes, and any connected Mail/Chat/Calendar... |
| `/ob-meeting-notes` | Ingests meeting transcripts, Gemini Meet Notes, Teams/Zoom summaries, or raw call notes into ~/.gemini/antigravity/plugin_data/orbit-kit/memory/, strips embedded base64 bloat, applies... |
| `/ob-meeting-prep` | T-15m Pre-Meeting Just-In-Time (JIT) Brief & Adversarial Minto Pyramid (SCQA) Coach. Reads the target initiative's 4-file folder... |
| `/ob-memory` | Initialize, inspect, search, update, and organize persistent Personal Workspace Memory (~/.gemini/antigravity/plugin_data/orbit-kit/memory/), including preset setup (public-sector, pm... |
| `/ob-no-ai-slop` | Hardlined anti-slop editor and writing guardrail. Strips 17 common LLM filler patterns (binary contrasts, throat-clearing openers, colon reveals, trailing -ing puffery, buzzword bloat... |
| `/ob-outbound-scrub` | Runs deterministic outbound safety, PII/secret, unresolved-placeholder, and anti-slop checks on any external email, memo, code sample, or customer/constituent deliverable before sharing.... |
| `/ob-replace-demo-data` | Replaces starter demo data in My Hub (~/.gemini/antigravity/plugin_data/orbit-kit/memory/) with real action items, contacts, and initiatives pulled from connected Gmail and Calendar (or... |
| `/ob-swarm-prep` | Multi-agent parallel orchestrator for Google Antigravity. Fans out 4 specialized subagents concurrently (context-memory-scout, scqa-redteam-critic, domain-solution-architect... |
| `/ob-weekly-impact` | Friday Closeout, 3-Altitude Visibility Narrator & Body-of-Work Ledger updater. Summarizes weekly completions from ~/.gemini/antigravity/plugin_data/orbit-kit/memory/action_items.md and... |

### UI & Standing Rules
- **UI Panel:** Includes the **Orbit Hub** sidecar UI panel (Aux Pane & Sidebar) for M-W-F enablement bulletins, action items, 4-file initiatives, stakeholder check-ins, and skill export/sharing.
- **Standing Rules:** Includes `rules/AGENTS.md` enforcing lean Markdown reads, zero action-item decay, anti-slop prose, draft-only outbound labels, and display-only bulletin handling.

## Quick Start Prompts

- `/ob-memory Initialize my workspace memory under orbit-kit`
- `/ob-meeting-prep Build a 1-page pre-meeting brief with SCQA pushback`
- `/ob-weekly-impact Summarize my completions at 3 altitudes`

## Cross-Platform & Prerequisites

Works 100% locally on macOS, Windows, and Linux with zero external dependencies and zero Google Cloud setup required. Optional Google Workspace connectors (Gmail, Calendar, Drive) enrich daily sweeps.

## Attribution & Source

- **Repository:** `peterfishergcp/agy_orbit-kit` (Orbit Kit for Antigravity)
- **Maintainer / Origin:** Peter Fisher (`PF-ORBIT-KIT`)
- **Security Posture:** Zero external npm runtime dependencies, zero compiled binaries, pure safe DOM UI construction, and fail-closed SHA-256 verification.
