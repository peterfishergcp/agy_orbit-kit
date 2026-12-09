# Orbit Design - Serverless Preview & Brand Rules

1. **Zero-Server Visual HTML Previews:** When building dashboards (`/ob-dashboard`), 16:9 decks (`/ob-slides`), or 1-page flyers (`/ob-doc-design`), output self-contained single-file HTML artifacts in the conversation artifact directory (`UserFacing: true`) AND mirror a copy to `~/.gemini/antigravity/plugin_data/orbit-kit/deliverables/<slug>.html` so **Orbit Preview** indexes and renders it automatically. Never spin up background static servers or link raw workspace `.html` source code as the primary preview.
2. **Layer 3 Agency Branding:** Read validated brand hex colors from the agency's Layer 3 `agency-config.json` when available; fall back cleanly to neutral Civic Navy (`#053254`), Civic Gold (`#D5A245`), and Civic Rust (`#C1452C`).
3. **Zero Unsafe DOM Sinks:** Construct dynamic HTML/SVG strictly with `createElement`, `createElementNS`, and `textContent` - never `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`.
4. **Spreadsheet Safety:** Neutralize untrusted leading formula trigger characters (`=`, `+`, `-`, `@`, `\t`, `\r`) when exporting text fields to `.csv` / `.tsv` during `/ob-sheets-pro`.
