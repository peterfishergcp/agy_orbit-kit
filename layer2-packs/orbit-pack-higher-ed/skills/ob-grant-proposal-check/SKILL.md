---
name: ob-grant-proposal-check
description: Runs a structured Higher Education sponsored research pre-submission review against federal solicitation checklists (NSF PAPPG, NIH SF424, or pasted sponsor NOFO), verifying required sections, page limits, deterministic budget justification math, indirect cost (F&A) base exclusions, and IRB/IACUC/FERPA compliance flags. Trigger on /ob-grant-proposal-check, "check this grant proposal", "NSF compliance checklist", "NIH SF424 review", or "audit grant budget justification". Don't use for submitting directly to Grants.gov/Research.gov, providing formal legal advice, or certifying official institutional sign-off without Sponsored Programs approval.
---

# Higher-Ed Grant Proposal Compliance Check (`/ob-grant-proposal-check`)

Prepare a clean, deterministic pre-submission readiness report for Principal Investigators (PIs) and Offices of Sponsored Programs (OSP).

## Inputs to Confirm
If missing, ask up to three concise questions (or suggest pairing with `/grill-me`):
1. Sponsor and solicitation identifier (for example NSF PAPPG, NIH R01/R21, or pasted NOFO rules).
2. Submission deadline and institutional internal routing deadline.
3. Draft components supplied (project summary/abstract, narrative, budget table, budget justification, biosketches, data management/sharing plan, facilities).

## 4-Part Readiness Audit
1. **Completeness & Formatting Matrix:** Table comparing every required document, page or word cap, margin/font rule, and naming convention against the draft (`PASS`, `GAP`, `MISSING`, `VERIFY_IN_PDF`). Mark missing sections clearly rather than assuming they exist.
2. **Deterministic Budget & F&A Math Check:**
   - Recompute line-item subtotals, annual totals, cumulative totals, fringe percentages, escalation rates, and Modified Total Direct Cost (MTDC) exclusions (equipment, tuition remission, participant support costs, subaward amounts above the sponsor threshold).
   - Cross-check every dollar figure, FTE/person-month, and named role in the budget table against the budget justification narrative; flag every discrepancy verbatim.
   - Verify 2 CFR Part 200 allowability red flags (unallowable entertainment, alcohol, general-purpose office supplies without justification).
3. **Research Integrity & Data Compliance Flags:** Flag whether the narrative triggers IRB (human subjects), IACUC (vertebrate animals), IBC (biosafety), FERPA (student education records), HIPAA (protected health information), export control, or Data Management and Sharing Plan (DMSP) review.
4. **Top Fixes Before OSP Routing:** Rank `Blocking (Will Return Without Review)` items first, followed by `High-Impact Reviewer Clarity` items and an explicit handoff note that final institutional certification rests with OSP.

## Guardrails
- Never fabricate citations, preliminary data, award numbers, or institutional indirect-cost rates; mark unknown rates as `VERIFY_WITH_OSP`.
- Redact SSNs, student IDs, and personal contact details from sample outputs.
