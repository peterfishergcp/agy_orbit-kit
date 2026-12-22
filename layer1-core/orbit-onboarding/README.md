# Orbit Skills & Onboarding (`orbit-onboarding`)

Interactive onboarding, displayable Orbit Skills catalog sidecar, daily kickoff brief, inbox triage, authentic voice drafting, model/orchestrator guides, and token usage reporting.

- **Orbit Kit Tier:** Layer 1 Core (Onboarding, Skill Catalog & Model Guides)
- **Bundled Skills:** 10
- **License:** Apache-2.0 *(Not an officially supported Google product.)*

## What's Included

| Slash Command | Summary |
| :--- | :--- |
| `/ob-badge` | Creates a personalized celebration Antigravity Certified Workshop Completion Badge for the Orbit Kit for Antigravity with the user's exact name, role, agency/organization, and completion... |
| `/ob-daily-brief` | Generates a concise morning kickoff or weekly executive briefing combining the user's federated Gemini Enterprise (GE) connectors (Outlook/Gmail, Calendar, SharePoint/OneDrive, Teams) AND... |
| `/ob-inbox-triage` | Triages unread emails (Outlook or Gmail via Federated Gemini Enterprise or pasted exports) and operational incident reports against explicit written threshold rules—separating Immediate... |
| `/ob-model-guide` | Guides Public Sector staff, developers, and IT admins on selecting, configuring, and switching AI models in Google Antigravity—including how to enable and use Anthropic Claude (Claude... |
| `/ob-my-voice` | Drafts emails, Teams/Chat replies, executive decision memos, formal letters to officials, constituent responses, and plain-language rewrites in the user's authentic voice (grounded in... |
| `/ob-onboard` | Interactive 60-second onboarding for Public Sector staff in Google Antigravity, including optional 1-step Personal Workspace Memory setup... |
| `/ob-orchestrator-guide` | Guides users on how to select, customize, and get peak speed and quota efficiency from Google Antigravity's Orchestrator mode powered by Gemini Helium (default Executor, up to 2x faster... |
| `/ob-refresh-automation` | Refreshes installed Orbit Kit for Antigravity skills right now via incremental SHA-256 sync (/ob-update, zero git required) and creates a weekly scheduled automation (default Mondays 8:00... |
| `/ob-token-usage` | Retrieves, analyzes, visualizes, and optimizes your exact Antigravity token consumption and quota usage—scanning local conversation transcripts for 5-hour, 24-hour, 7-day, and all-time... |
| `/ob-update` | Incrementally checks and updates installed Orbit Kit skills, sidecars, and approved agency skills in under 1 second using SHA-256 file diffing over HTTPS 443 (zero git required, no full... |

### UI & Standing Rules
- **UI Panel:** Includes the **Orbit Skills** sidecar UI panel (Aux Pane & Sidebar) to browse, search, toggle, and launch installed skills across all layers.
- **Standing Rules:** None (read-only guidance and local onboarding setup).

## Quick Start Prompts

- `/ob-onboard Walk me through 60-second setup`
- `/ob-daily-brief Build my morning kickoff brief`
- `/ob-orchestrator-guide Explain when to use Orchestrator mode`

## Cross-Platform & Prerequisites

Works 100% locally on macOS, Windows, and Linux with zero external dependencies. Incremental updates run over standard HTTPS 443 using Antigravity's built-in Node runtime.

## Attribution & Source

- **Repository:** `peterfishergcp/agy_orbit-kit` (Orbit Kit for Antigravity)
- **Maintainer / Origin:** Peter Fisher (`PF-ORBIT-KIT`)
- **Security Posture:** Zero external npm runtime dependencies, zero compiled binaries, pure safe DOM UI construction, and fail-closed SHA-256 verification.
