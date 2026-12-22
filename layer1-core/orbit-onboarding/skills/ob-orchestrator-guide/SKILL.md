---
name: ob-orchestrator-guide
description: Guides users on how to select, customize, and get peak speed and quota efficiency from Google Antigravity's Orchestrator mode powered by Gemini Helium (default Executor, up to 2x faster coding turns and >40% fewer output tokens) paired with a customizable frontier Planner (Gemini Neon, Gemini Carbon, Gemini Argon, or Claude Opus 5.5), plus standalone Gemini Helium parallel subagent and /swarm workflows (`https://antigravity.google/blog/gemini-helium-in-google-antigravity/` & `https://antigravity.google/docs/models#orchestrator`). Trigger on /ob-orchestrator-guide, "how to use orchestrator", "gemini helium", "orchestrator mode", "Orchestrator (Neon)", "Orchestrator (Carbon)", "Orchestrator (Argon)", "Gemini Helium executor", "Gemini 4 planner and Helium", or "when should I use Orchestrator vs standalone models".
---

# Mastering Orchestrator & Gemini Helium in Google Antigravity (`/ob-orchestrator-guide`)

Help users get maximum architectural quality, faster completion times, and far lower quota burn from **Orchestrator** (`https://antigravity.google/docs/models#orchestrator`) and **Gemini Helium** (`https://antigravity.google/blog/gemini-helium-in-google-antigravity/`) across the **Antigravity App**, **Antigravity CLI (`agy`)**, **Antigravity Mobile**, and **IDE Extensions**.

---

## 1. Why Gemini Helium Changes Orchestrator (Dec 2026 Upgrade)

**Gemini Helium** is Google's fast, high-efficiency model built specifically for focused execution, high-frequency coding loops, and parallel subagents — and it is now the **default Executor model for Orchestrator** whenever available on your plan, region (`global` and `us`), and client version (App `v2.41.1+` / CLI `v1.5.32+`, falling back cleanly to **Gemini Hydrogen** on earlier builds):

- **Efficiency-Class Leader:** Scores **55** on the Artificial Analysis Intelligence Index (v5.1) at `Extra High`, matching **Gemini Hydrogen's** top intelligence score at `High` while using **over 40% fewer output tokens**.
- **Up to 2x Faster Turns:** Completes coding turns up to **2x faster** at `Extra High` in internal coding tests while cutting repeat file reads by **54%** and flagging unverified assumptions before editing.
- **Built for Parallel Subagents & `/swarm`:** Reaches **18.9%** on SWE-sweep (up from Hydrogen's **13.5%**) using parallel subagents in Antigravity CLI, cleanly batching parallel file edits, tests, and browser checks.
- **Available on Every Plan:** Free, Google AI Plus, Pro, Ultra, Gemini Team, Workspace PayGo, and Gemini Enterprise (`Low`, `Medium`, `High` default, and `Extra` / `xhigh`; up to 512K context).

---

## 2. Customizable Planner + Executor Architecture (Not a Static Router)

Unlike a one-shot router that classifies a prompt upfront, **Orchestrator** coordinates **two models bidirectionally inside a single turn** — and now lets you customize **both** the **Orchestrator Model (Planner)** and **Executor Model** plus their thinking levels under **`Settings > Models` (`Models & Usage` in v2.42+) `> Orchestrator Settings`** (or via `/model` in CLI `v1.5.28+` / App `v2.40.0+`, including Gemini Enterprise, GCP PayGo/ADC, Gemini Team, and Workspace PayGo):

| Orchestrator Role | Responsibilities | Supported Models | Default |
| :--- | :--- | :--- | :--- |
| **Orchestrator Model (Planner)** | Read-only exploration, concrete plan with re-planning triggers, progress review & recovery | **`Gemini Neon`**, **`Gemini Carbon`**, **`Gemini Argon`** *(Enterprise/GCP)*, **`Claude Opus 5.5`** | **`Gemini Neon (High)`** |
| **Executor Model** | Fast search, file edits, code generation, builds, tests & verification | **`Gemini Helium`**, **`Gemini Hydrogen`** *(fallback)*, **`Gemini Neon`**, **`Claude Sonnet 5.5`** | **`Gemini Helium (High)`** |

### The 4-Stage Hand-Off Loop Inside Every Turn
1. **Stage 1 - Read-Only Planning (`Planner`):** Your prompt starts on the Planner in a read-only phase. It explores files, resolves ambiguities, and writes a concrete plan with explicit re-planning triggers. *(Pure questions, reviews, or explanations answer directly without invoking the Executor.)*
2. **Stage 2 - High-Speed Execution (`Gemini Helium` default):** Lightweight, disciplined **Gemini Helium** executes searches, file edits, builds, and tests rapidly — cutting output tokens by >40% and repeat file reads by 54% while stretching pooled quota further.
3. **Stage 3 - Automatic Escalation on Friction (`Executor -> Planner`):** If Helium hits an unexpected snag — such as **a verification step failing twice**, an API mismatch, or an unsettled design trade-off — it automatically hands control back to the Planner to inspect state, repair the plan, and resume execution.
4. **Stage 4 - Progress Check & Mid-Flight Steering (`Planner`):** On longer runs — and **whenever you send a follow-up message while Helium is working** — the Executor reports back to the Planner to review results, wrap up, or adjust the plan mid-flight without restarting.

---

## 3. How to Select & Configure Orchestrator + Gemini Helium

### A. Antigravity App & IDE Extensions
1. Click the **Model Selector** under the prompt box and select **`Orchestrator`** (hover over **`Orchestrator`** to override the Planner model and thinking level for the current conversation only).
2. To set your persistent default **Orchestrator Model (Planner)** and **Executor Model** (for example **`Gemini Neon (High)` + `Gemini Helium (High)`** or **`Gemini Carbon (High)` + `Gemini Helium (High)`**), open **`Settings > Models & Usage > Orchestrator Settings`**.
3. To run **Gemini Helium standalone** for rapid iteration or parallel subagents, pick **`Gemini Helium`** directly in the model selector (`Low`, `Medium`, `High` default, or `Extra`).

### B. Antigravity CLI (`agy`)
- **Check Live Account Catalog:**
  ```bash
  agy models
  ```
- **Interactive Picker:** Run **`/model`**, highlight the single **`Orchestrator`** row, and pick your **Planner**, **Executor** (`Gemini Helium`), and effort levels — or select standalone **`Gemini Helium`** directly.
- **Launch Flags:**
  ```bash
  agy --model gemini-helium-xhigh
  agy -p "Map all workflows in this repo and draft a cited handoff brief." --model gemini-helium-high
  ```
- **Enterprise Rollout Note:** Custom Planner + Executor selection works in local App `v2.40.0+` / CLI `v1.5.28+` across Gemini Enterprise, GCP PayGo/ADC, Gemini Team, and Workspace PayGo (`Gemini Helium` in `global` and `us` on App `v2.41.1+` / CLI `v1.5.32+`; earlier builds fall back to `Gemini Carbon (High)` + `Gemini Hydrogen (High)`). On hosted Remote Agents for business/enterprise, standard preset Orchestrator variants apply.

---

## 4. Decision Matrix: Orchestrator (Helium) vs. Standalone Helium vs. Frontier vs. Swarms

| Workload Pattern | Best Choice in Antigravity | Why |
| :--- | :--- | :--- |
| **Day-to-day feature work, bug fixes, `/ob-dashboard` builds, multi-file refactors & test repair** | **`Orchestrator` (`Neon` or `Carbon` Planner + `Gemini Helium` Executor)** *(Recommended Default)* | Frontier planning & recovery with Helium's 2x faster turns, >40% lower output token burn, and 54% fewer redundant reads (`/ob-token-usage`). |
| **High-frequency coding edits, well-scoped updates, docs, tests, or fast codebase exploration** | **Standalone `Gemini Helium`** (`High` default or `Extra` / `xhigh`) | Skips the read-only Planner phase for instant, disciplined single-model execution available on all plans. |
| **Parallel multi-file mapping, independent audits, or multi-worktree execution** (`/swarm`, `/ob-swarm-prep`) | **`/swarm` or parallel subagents on `Gemini Helium`** | Batches parallel tool calls cleanly across concurrent workers (for example, 4 Helium workers mapping workflows and drafting a cited brief simultaneously). |
| **Deep single-thread architecture, subtle concurrency bugs, or legal/security redlines where every step needs frontier depth** | **Standalone `Gemini Neon` / `Carbon` / `Argon` (`High`/`Extra`)** or **`Claude Opus 5.5 (`High`/`Max`)`** | Keeps every intermediate deduction on the frontier model with full manual `/effort` control. |

---

## 5. Five Rules for Prompting Orchestrator + Gemini Helium Like an Expert

Load `./references/orchestrator_prompt_patterns.md` for copy-paste starter prompts (including the **4-Worker Helium `/swarm` Repo Map** and **Neon/Carbon + Helium Executor** templates), and apply these 5 habits:

1. **Name an Explicit Verification Command:** Because the Executor escalates back to the Planner **when a verification check fails twice**, naming the exact test or build command upfront (*"run `npm test` and confirm zero lint/type errors"*) turns Stage 3 self-healing into an automatic safety net.
2. **Front-Load Constraints & Non-Goals in Message 1:** Give the Planner clean boundaries (*"leave database migrations untouched; edit only `src/intake/`"*) during its read-only pass so Helium executes cleanly on the first sweep.
3. **Use Standalone `Gemini Helium` for Parallel Workers & `/swarm`:** When splitting repo mapping, test suites, or multi-angle checks across 3-4 parallel workers, Helium delivers the best intelligence-per-token and wall-clock speed.
4. **Steer Mid-Flight Instead of Canceling:** Send a short message while Helium is editing — Orchestrator automatically folds your note and Helium's progress back to the Planner without discarding completed work.
5. **Pair with `/compact` & `/ob-token-usage` Between Milestones:** Keep context lean after each verified milestone so subsequent Planner passes stay fast and quota stays healthy.
