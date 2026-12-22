# Orbit Pack - Government Services (`orbit-pack-gov`)

Optional Layer 2 vertical pack for state and local agencies: FOIA discovery/redaction, document intake, 2 CFR Part 200 expense auditing, legal/procurement review, policy audits, plain-language notices, RFP scoring, and clean-room Vertex AI token cost simulation.

- **Orbit Kit Tier:** Layer 2 Vertical Pack (Government Services & Public Sector Workflows)
- **Bundled Skills:** 11
- **License:** Apache-2.0 *(Not an officially supported Google product.)*

## What's Included

| Slash Command | Summary |
| :--- | :--- |
| `/ob-document-intake` | Ingests, evaluates optical and structural quality, classifies, and validates citizen-submitted payroll, income, tax, asset, residency, and benefits intake proof documents. Evaluates capture... |
| `/ob-expense-auditor` | Audits government expenditure ledgers, receipts, invoices, travel vouchers, and procurement files for compliance with award terms, state rules, and 2 CFR Part 200 (Uniform Guidance).... |
| `/ob-foia-expert` | Formulates compliant multi-corpus FOIA / public records discovery queries across Google Vault (MAIL, DRIVE, GROUPS, CHAT), Microsoft Purview eDiscovery KQL (Outlook, SharePoint, OneDrive... |
| `/ob-foia-request` | First-pass search and report for a FOIA or state public records request: law, matched documents, details to redact, review items, gaps. Asks if the agency or number is unclear. Use when... |
| `/ob-legal-procurement` | Reviews vendor contracts, SaaS/AI agreements, Statements of Work (SOWs), RFPs, and grant agreements against public-sector legal and procurement guardrails (sovereign immunity, fiscal-year... |
| `/ob-plain-language-notice` | Rewrites population-level public notices and advisories into clear plain language. Use when rewriting public advisories (e.g., 40 CFR 141.205 Boil Water Advisories), mass benefit publicity... |
| `/ob-policy-audit` | Analyzes bills, administrative rules, federal guidance, budget variances, and agency program documents—including cross-document consistency audits (catching conflicting numbers, dates, or... |
| `/ob-policy-statute` | Researches controlling federal statutes, regulations, state administrative codes, waivers, and policy transmittals for government program staff, returning pinpoint citations with currency... |
| `/ob-public-records-redaction` | Drafts first-pass redactions of government records for release under federal FOIA or one state's public records law, with a citation and reason for each redaction and flags for the... |
| `/ob-rfp-evaluation` | Evaluates vendor proposals and bids to public-sector solicitations (RFP, RFQ, IFB, RFI, RFA, ITN) against the governing solicitation for state, federal, and local government procurement... |
| `/ob-token-simulator` | Clean-room customer-safe Vertex AI / Gemini token and cost simulator using public Google Cloud list pricing. Models tiered model routing (Simple/Everyday/Heavy), free implicit vs. paid... |

### UI & Standing Rules
- **UI Panel:** Skills-only pack (no UI sidecar).
- **Standing Rules:** None (each skill enforces public-sector guardrails including 2 CFR Part 200, FOIA segregability, sovereign-immunity contract checks, and clean-room list pricing).

## Quick Start Prompts

- `/ob-foia-request Triage a new public records request`
- `/ob-expense-auditor Audit expenditure line items against 2 CFR Part 200`
- `/ob-plain-language-notice Rewrite a public advisory into plain language`

## Cross-Platform & Prerequisites

Zero external dependencies; runs across macOS, Windows, and Linux.

## Attribution & Source

- **Repository:** `peterfishergcp/agy_orbit-kit` (Orbit Kit for Antigravity)
- **Maintainer / Origin:** Peter Fisher (`PF-ORBIT-KIT`)
- **Security Posture:** Zero external npm runtime dependencies, zero compiled binaries, pure safe DOM UI construction, and fail-closed SHA-256 verification.
