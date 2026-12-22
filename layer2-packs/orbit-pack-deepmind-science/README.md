# Orbit Pack - Deep Mind Science (`orbit-pack-deepmind-science`)

Optional Layer 2 vertical pack bundling 5 curated Google DeepMind Science Skills for Public Sector, Higher Ed, and Public Health research (arXiv, OpenAlex, PubMed, openFDA, and ClinicalTrials.gov) - hardened for Orbit Kit.

- **Orbit Kit Tier:** Layer 2 Vertical Pack (Curated Research & Public Health Science Skills)
- **Bundled Skills:** 5
- **License:** Apache-2.0 *(Not an officially supported Google product.)*

## What's Included

| Slash Command | Summary |
| :--- | :--- |
| `/ob-clinical-trials-database` | Query ClinicalTrials.gov via APIv2. Use when you want to search for trials by condition, drug, location, status, or phase; retrieve trial details by NCT ID; check eligibility/inclusion... |
| `/ob-literature-search-arxiv` | Search for scientific papers, preprints, and publications on arXiv. Extract metadata, abstracts, and download full-text PDFs or HTML versions of papers. Use when the user asks to find... |
| `/ob-literature-search-openalex` | Query the OpenAlex scholarly database for research papers, authors, institutions, topics, sources, publishers, funders, geo-locations, and keywords. Use when searching academic papers... |
| `/ob-openfda-database` | Query, search, and download data from the openFDA API for drugs, devices, foods, tobacco, cosmetics, animal and veterinary products, substances, and transparency data. Use for FDA adverse... |
| `/ob-pubmed-database` | Search PubMed for scientific literature, including published clinical trials. Fetch abstracts and full text. Link published research to biological databases (gene, protein, nucleotide... |

### UI & Standing Rules
- **UI Panel:** Skills-only pack (no UI sidecar).
- **Standing Rules:** None (upstream Apache-2.0 skills curated and hardened with auditable `uv` installation and owner-only `~/.env` credential guidance).

## Quick Start Prompts

- `/ob-literature-search-arxiv Find recent peer-reviewed AI and engineering papers on arXiv`
- `/ob-openfda-database Look up FDA drug, food, or device recalls and safety reports`
- `/ob-clinical-trials-database Search active clinical trials by condition, phase, or sponsor`

## Cross-Platform & Prerequisites

Cross-platform (macOS, Windows, Linux). Helper CLI scripts use `uv` (`brew install uv` / `winget install --id=astral-sh.uv -e`). All 5 databases work keyless; optional free API keys raise rate limits. Upstream attribution preserved in `NOTICE`, `LICENSE`, and `SKILL_LICENSES.md`.

## Attribution & Source

- **Repository:** `peterfishergcp/agy_orbit-kit` (Orbit Kit for Antigravity)
- **Maintainer / Origin:** Peter Fisher (`PF-ORBIT-KIT`)
- **Security Posture:** Zero external npm runtime dependencies, zero compiled binaries, pure safe DOM UI construction, and fail-closed SHA-256 verification.
