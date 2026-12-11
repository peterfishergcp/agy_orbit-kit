---
name: ob-token-simulator
description: Clean-room customer-safe Vertex AI / Gemini token and cost simulator using public Google Cloud list pricing. Models tiered model routing (Simple/Everyday/Heavy), free implicit vs. paid explicit context caching (1 copy per routed model), optional multi-tier L1 semantic cache (non-FSP), Provisioned Throughput (GSU min 1 per routed model + Hybrid PT/PayGo), Flexible Savings Plans (1-Yr 10% / 3-Yr 20%), >200K long-context tiering on Gemini 3.x/2.5 Pro vs. flat 1M on Gemini 4, and per-user monthly budgets, outputting a Markdown cost waterfall and a zero-server interactive Orbit Preview HTML simulator. Trigger on /ob-token-simulator, "simulate token costs", "estimate Gemini monthly spend", "model routing and caching savings", or "compare PayGo vs Provisioned Throughput".
---

# Public Vertex AI / Gemini Token & Cost Simulator (`/ob-token-simulator`)

> **Estimate only, not official Google Cloud pricing.** All calculations use public Google Cloud Vertex AI list pricing (`https://cloud.google.com/vertex-ai/generative-ai/pricing`) for architectural planning and budget sensitivity analysis. Always verify live regional rates and contract terms with Google Cloud Pricing Calculator or your Cloud Billing representative.

Model public-sector AI workload costs in plain language with **zero Python, zero `/tmp` writes, zero external CDN dependencies, and zero internal or proprietary pricing artifacts**.

---

## Step 1: Collect Plain-Language Inputs (or Run With Defaults)

Ask the user for any missing parameters (or use sensible defaults: `100` users, `20` asks/day, `mixed` task, `50-35-15` routing mix, `gen3`, `implicit` caching):

| Flag | Plain-Language Meaning | Default / Options |
| :--- | :--- | :--- |
| `--users <n>` | Number of active agency staff | `100` |
| `--asks-per-day <n>` | Average AI requests per user per workday (22 workdays/mo) | `20` |
| `--pages <n>` | Shared reference document size (`750` tokens/page) | Preset by `--task` |
| `--shared-tokens <n>` | Shared prompt/context tokens per ask (overrides `--pages`) | Preset by `--task` |
| `--mix <S-E-H>` | Tiered model routing split (`Simple-Everyday-Heavy`, sum = `100`) | `50-35-15` |
| `--task <type>` | Workload profile (`simple`, `rag`, `deep`, `mixed`) | `mixed` |
| `--hours <n>` | Active operating hours/day (used for explicit cache storage & QPS) | `10` |
| `--cache <mode>` | `none`, `implicit` (free), `explicit` (paid, 1 copy/model), `multitier` (L1 non-FSP + L2 explicit) | `implicit` |
| `--pt <no\|yes>` | Compare Provisioned Throughput (GSU, min 1 per routed model) & Hybrid PT+PayGo | `no` |
| `--fsp <none\|1yr\|3yr>` | Flexible Savings Plan commitment (`0%`, `10%`, `20%` on FSP-eligible spend) | `none` |
| `--gen <lineup>` | Public GA Gemini lineup (`gen3`, `gen4`, `gen25`) | `gen3` |
| `--budget <usd>` | Optional target monthly USD budget per user (computes headroom & max asks/day) | Unset |
| `--user-tokens <n>` | Override user prompt tokens per ask | Preset by `--task` |
| `--output-tokens <n>` | Override output + thinking tokens per ask | Preset by `--task` |
| `--json` | Emit structured JSON for downstream analysis | Off |
| `--html-out <path>` | Write self-contained, CSP-safe interactive HTML simulator | Unset |

---

## Step 2: Run the Pure-Node Simulator & Generate Orbit Preview HTML

Execute the bundled zero-dependency Node script and write the interactive HTML simulator directly to the conversation artifact directory (and mirror a copy to `~/.gemini/antigravity/plugin_data/orbit-kit/deliverables/token-simulator.html` so **Orbit Preview** indexes it automatically — never launch a local `127.0.0.1` server):

```bash
node <skill_dir>/scripts/simulate_tokens.mjs \
  --users 250 \
  --asks-per-day 20 \
  --pages 40 \
  --mix 50-35-15 \
  --task rag \
  --hours 10 \
  --cache implicit \
  --fsp 1yr \
  --pt yes \
  --gen gen3 \
  --budget 25 \
  --html-out "<appDataDir>/brain/<conversation-id>/token_simulator_preview.html"
```

---

## Step 3: Present the Cost Waterfall & Interactive Preview

1. Always lead with the bold disclaimer: **Estimate only, not official Google Cloud pricing.**
2. Share the **4-step Cost Optimization Waterfall** (Baseline 100% Heavy -> Tiered Routing -> Caching -> FSP) and the per-tier model table from stdout.
3. Highlight key architectural trade-offs surfaced by the run:
   - **Long-Context `>200K` Cliff vs. Flat 1M:** On `gen3` (`Gemini 3.1 Pro`) and `gen25` (`Gemini 2.5 Pro`), prompts exceeding `200,000` tokens trigger higher long-context tier rates; on `gen4` (`Gemini 4`), pricing stays flat up to `1M` context tokens.
   - **Explicit Cache Copies:** Paid explicit caching maintains **1 cache copy per active routed model** (zero storage fee for free implicit caching).
   - **L1 Multi-Tier Semantic Cache:** Deflects repeat queries before reaching the LLM, and its L1 cache infrastructure cost is tracked separately as **non-FSP-eligible**.
   - **Provisioned Throughput (GSU):** Reserves at least **1 GSU per active routed model** in Full PT mode; compare against **Hybrid PT + PayGo spillover** and **Pure PayGo** so low-QPS tiers do not pay for idle GSU capacity.
4. Register the generated HTML file as a `UserFacing: true` artifact and link to it cleanly for Side-Pane / **Orbit Preview** inspection.
