---
name: ob-syllabus-accessibility
description: Audits college and university course syllabi, assignment sheets, and digital handouts for WCAG 2.1 Level AA and ADA Title II digital accessibility compliance, checking heading hierarchy, table headers, descriptive link text, color-only cues, alt-text placeholders, document metadata, and plain-language student clarity, then produces a clean remediated draft. Trigger on /ob-syllabus-accessibility, "check syllabus accessibility", "ADA Title II syllabus audit", "WCAG 2.1 AA handout review", or "make this syllabus accessible". Don't use for certifying scanned third-party PDF OCR quality without inspecting the file or issuing formal legal determinations.
---

# Syllabus & Course Handout Accessibility Audit (`/ob-syllabus-accessibility`)

Review course materials against WCAG 2.1 Level AA success criteria (the technical standard under the DOJ ADA Title II web and mobile accessibility rule) and deliver both a prioritized remediation report and an accessible restructured version.

## Audit Checklist (WCAG 2.1 Level AA)
Inspect the pasted text, Markdown, HTML, DOCX, or exported document for:
1. **Structure & Heading Hierarchy (1.3.1, 2.4.6):** Single H1 course title, sequential nested H2/H3 headings with zero skipped levels, and true bulleted/numbered lists instead of manual dashes or ASCII spacing.
2. **Tables (1.3.1):** Explicit header rows (`<th>` with `scope="col"`), concise caption, zero merged/split layout cells in course schedules, and no tables used solely for visual columns.
3. **Descriptive Links (2.4.4):** Replace bare URLs, `"click here"`, and `"read more"` with meaningful destinations (for example `"Campus Disability Services Accommodations Portal"`). For print versions, place short readable URLs in parentheses cleanly.
4. **Color & Sensory Independence (1.3.3, 1.4.1, 1.4.3):** Remove instructions relying solely on color or position (for example `"items in red are mandatory"` -> add explicit `[Required]` text labels) and flag low-contrast hex pairs (require `>= 4.5:1` for body text, `>= 3:1` for large text).
5. **Images, Charts & Equations (1.1.1):** Flag every embedded image, diagram, QR code, or screenshot missing concise alt text (and note LaTeX/MathML for equations instead of flattened equation screenshots).
6. **Multimedia & Third-Party Readings (1.2.2, 1.2.5):** Flag linked videos needing verified human-reviewed captions and scanned PDF readings needing OCR text layers and reading-order tags.
7. **Plain-Language & Syllabus Essentials:** Confirm clear grading rubric math totals 100%, office hours include timezone and modality, late-work/AI-use policies use unambiguous verbs, and the campus accommodation statement appears under a clear H2 heading.

## Required Deliverables
1. **Severity-Ranked Findings Table:** Columns for `Severity` (`High`, `Medium`, `Check Manually`), `WCAG 2.1 AA Criterion`, `Location`, `Issue`, and `Exact Fix`.
2. **Remediated Accessible Draft:** Clean Markdown or semantic HTML version preserving the instructor's exact academic policies and dates while fixing structure, tables, links, labels, and contrast notes.
3. **Manual Verification Reminder:** List items requiring visual/assistive-tech spot checks after export to Word, Google Docs, Canvas/Blackboard, or PDF/UA (reading order, screen-reader check, PDF tags).
