# Orchestrator & Gemini Helium Prompt Patterns

Companion reference for `/ob-orchestrator-guide` (`https://antigravity.google/blog/gemini-helium-in-google-antigravity/` & `https://antigravity.google/docs/models#orchestrator`). Every template below pairs crisp **Stage 1 Planner** scope with deterministic verification checks for **Gemini Helium** (default Executor) or parallel Helium `/swarm` workers.

---

## Pattern 1 - Multi-File Feature Build + Deterministic Test Gate (`Orchestrator: Neon + Gemini Helium`)

> **Why this works:** `Gemini Neon` maps interfaces and writes a tight plan once; `Gemini Helium` executes edits up to 2x faster with >40% fewer output tokens and escalates back automatically if verification fails twice.

```text
Implement [FEATURE DESCRIPTION] in [TARGET DIRECTORY / MODULE].

Constraints & Invariants:
- Preserve existing public API signatures in [FILE/INTERFACE].
- Do not add external dependencies or hardcode secrets/URLs.
- Follow existing error-handling and validation patterns in this repo.

Verification Gate:
- Add unit/integration tests covering happy path + invalid input edge cases.
- Run [TEST COMMAND, e.g., npm test / pytest / go test ./...] until 100% green before wrapping up.
```

---

## Pattern 2 - 4-Worker Parallel Repo Mapping & Cited Handoff Brief (`Gemini Helium` + `/swarm`)

> **Why this works:** Modeled on the official Gemini Helium Antigravity showcase — spawns 4 fast, disciplined `Gemini Helium` workers in parallel to map a repository without repeat file reads and synthesize a cited handoff brief.

```text
/swarm Use 4 parallel Gemini Helium workers to map this repository and produce a cited engineering handoff brief:
- Worker 1: Inventory entry points, CLI/HTTP routes, and runtime configs with exact file:line citations.
- Worker 2: Map data stores, auth/IAM boundaries, and external API/MCP dependencies.
- Worker 3: Audit build, test, and CI/CD workflows and flag flaky or missing coverage.
- Worker 4: Identify security risks, unverified assumptions, and top 5 onboarding gotchas.
Synthesize all 4 findings into one concise Markdown handoff doc with clickable citations.
```

---

## Pattern 3 - Legacy Module Refactoring with A/B Parity (`Orchestrator: Carbon or Argon + Gemini Helium`)

> **Why this works:** `Gemini Carbon` / `Argon` resolves tricky cross-module invariants upfront while `Gemini Helium` performs mechanical extraction and parity test loops rapidly with 54% fewer redundant file reads.

```text
Refactor [LEGACY FILE / SERVICE] into modular components under [TARGET PATH] without changing external behavior.

1. First inspect all callers, shared state, and edge cases, and establish baseline behavior.
2. Execute the extraction incrementally so the build stays green after each module move.
3. Verify A/B input-output parity by running [TEST / GOLDEN SCRIPT] and confirm zero regressions.
```

---

## Pattern 4 - Public Sector Executive Dashboard / Branded App (`Orchestrator: Neon + Gemini Helium`)

```text
/ob-dashboard Build an interactive Public Sector executive dashboard for [PROGRAM / INITIATIVE] using [DATA SOURCE / UPLOADED CSV].

Requirements:
- Include top-line KPI cards, regional/category breakdown charts, and an action-item register.
- Render as a 100% self-contained HTML artifact in the Side Pane and Preview panel (zero local TCP ports, zero external unpinned scripts, pure safe DOM APIs).
- Verify all JavaScript passes `node --check` and contains zero internal placeholders or broken links.
```

---

## Pattern 5 - Root-Cause Bug Triage & Fix (`Orchestrator: Carbon or Claude Opus 5.5 + Gemini Helium`)

```text
Diagnose and fix the root cause of this issue: [PASTE ERROR / SYMPTOM].

- During planning, trace the exact call path and confirm the root cause before editing code (do not apply speculative workarounds).
- Write a minimal regression test that fails before the fix and passes after the fix.
- Run the full affected test suite to verify no side effects.
```

---

## Pattern 6 - Mid-Flight Steering (While `Gemini Helium` Is Executing)

When Orchestrator is mid-implementation and you want to refine scope **without** canceling and losing progress, send a short steering message — Helium automatically reports progress to the Planner to update the plan cleanly:

```text
Keep the database layer changes you just finished, and also make sure empty date strings return a 400 validation error with a test case before wrapping up.
```
