# Orbit Design & Preview (`orbit-design`)

Zero-server HTML dashboards, 4-tab audited budget spreadsheets (/ob-sheets-pro), responsive 16:9 slide decks, 1-page flyers, interactive AI Avatar Studio (/ob-avatar), custom Matrix/agency Antigravity UI themes (/ob-theme), Nano Banana 3 visual asset studio (/ob-nano-banana-3), frontend design, and the sandboxed Orbit Preview viewer.

- **Orbit Kit Tier:** Layer 1 Core (Dashboards, Slides, Flyers, Spreadsheets, Avatars & Themes)
- **Bundled Skills:** 8
- **License:** Apache-2.0 *(Not an officially supported Google product.)*

## What's Included

| Slash Command | Summary |
| :--- | :--- |
| `/ob-avatar` | Designs and exports custom AI profile avatars, agency mascots, and Antigravity custom-agent or plugin icons (`assets/logo.svg` & transparent PNGs) using either an offline zero-server... |
| `/ob-dashboard` | Creates, connects, styles, and updates interactive executive and operational dashboards with 100% serverless rendered Side-Pane HTML Artifact previews (zero Python, zero Node server, and... |
| `/ob-doc-design` | Creates print-ready 1-2 page stakeholder flyers, Bottom-Line-Up-Front (BLUF) decision memos, executive summaries, press releases, and plain-language public notices styled in Public Sector... |
| `/ob-frontend-design` | Design and build polished websites and web apps tailored to the brief. Use when creating or redesigning web interfaces, covering layout, color, typography, custom imagery, and motion. |
| `/ob-nano-banana-3` | Guides users through generating production-grade transparent-background PNGs, brand-locked hero banners, onboarding cards, icons, badges, and multi-turn refined mockups with Nano Banana 3... |
| `/ob-sheets-pro` | Audits spreadsheets for broken formulas (#REF!, #DIV/0!, #VALUE!, #NAME?), hardcoded values in formula columns, and subtotal double-counting; builds deterministic 4-tab public-sector budget... |
| `/ob-slides` | Generates zero-install, responsive 16:9 HTML/CSS executive presentation decks (with keyboard navigation, speaker notes drawer, screenshot palette matching, official Public Sector... |
| `/ob-theme` | Creates, customizes, and installs Antigravity UI theme plugins (color palettes, Prism syntax highlighting, and animated SVG or Nano Banana 3 raster Home & Chat wallpapers) including a... |

### UI & Standing Rules
- **UI Panel:** Includes the **Orbit Preview** sidecar UI panel for zero-server visual rendering and 1-click Chrome/Edge standalone HTML download.
- **Standing Rules:** Includes `rules/AGENTS.md` enforcing zero-server HTML previews (no local TCP servers), Layer 3 brand hex grounding, pure safe DOM APIs (zero `innerHTML`), and spreadsheet formula-injection neutralization.

## Quick Start Prompts

- `/ob-sheets-pro Audit my spreadsheet for broken formulas and hardcodes`
- `/ob-dashboard Build a serverless KPI dashboard preview`
- `/ob-slides Turn my brief into a 16:9 HTML slide deck`

## Cross-Platform & Prerequisites

Works 100% offline on macOS, Windows, and Linux with zero Python/Node web servers required. `/ob-nano-banana-3` and AI portrait mode in `/ob-avatar` use Antigravity's built-in `image-generator` subagent when enabled.

## Attribution & Source

- **Repository:** `peterfishergcp/agy_orbit-kit` (Orbit Kit for Antigravity)
- **Maintainer / Origin:** Peter Fisher (`PF-ORBIT-KIT`)
- **Security Posture:** Zero external npm runtime dependencies, zero compiled binaries, pure safe DOM UI construction, and fail-closed SHA-256 verification.
