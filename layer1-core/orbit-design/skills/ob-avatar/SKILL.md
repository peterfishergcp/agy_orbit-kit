---
name: ob-avatar
description: Designs and exports custom AI profile avatars, agency mascots, and Antigravity custom-agent or plugin icons (`assets/logo.svg` & transparent PNGs) using either an offline zero-server interactive Avatar Studio (with Civic, Matrix, Helium, and Orbit presets + 1-click 1024x1024 Transparent PNG, 512x512 Square PNG, and SVG downloads) or Nano Banana 3 transparent-background generation paired with fast Gemini 4 Hydrogen / Gemini Helium iteration. Trigger on /ob-avatar, "create an avatar", "build my AI avatar", "design an agent avatar", "make a profile avatar", "create a mascot avatar", or "generate a plugin logo". Don't use for fabricating official government seals or uploading unredacted constituent/employee PII photos to unauthorized services.
---

# AI & Agent Avatar Studio (`/ob-avatar`)

Create crisp, reusable **profile avatars** (Teams, Slack, Google Workspace, LinkedIn), **custom Antigravity agent / plugin icons** (`assets/logo.svg` or PNG), and **agency mascots** with zero local web servers and zero manual background cutouts.

---

## Step 1 - Pick the Avatar Mode & Identity Inputs

1. Check `~/.gemini/antigravity/plugin_data/orbit-kit/memory/profile/identity.md` and Layer 3 `agency-config.json` (if present) for the user's display name, role, organization, and validated brand hex colors (`primaryHex`, `goldHex`, `rustHex`).
2. Confirm two quick choices if the user did not specify them:
   - **Target Use:** Personal profile avatar (Teams/LinkedIn/Workspace), Custom Agent / Plugin Icon (`assets/logo.svg`), or Team/Agency Mascot.
   - **Creation Mode:**
     - **Mode A - Interactive Offline Avatar Studio (Default, Zero Dependencies):** Works 100% offline on locked-down corporate laptops via a self-contained HTML/SVG artifact rendered right inside Antigravity's Side Pane (`Orbit Preview`) with instant **1024x1024 Transparent PNG**, **512x512 Square PNG**, and **Vector SVG** downloads.
     - **Mode B - Nano Banana 3 Illustrated / 3D Transparent PNG + Fast Hydrogen/Helium Iteration:** When the host has `image-generator` (**Nano Banana 3**, `https://antigravity.google/blog/nano-banana-3/`) enabled and the user wants a 3D clay, editorial portrait, or mascot illustration directly on a transparent background, iterated rapidly with **Gemini 4 Hydrogen** (`https://antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity/`) or **Gemini Helium** (`https://antigravity.google/blog/gemini-helium-in-google-antigravity/`).

---

## Step 2A - Mode A: Render the Offline Interactive Avatar Studio

1. Read the bundled pure-DOM template via `read_file`:
   `~/.gemini/config/plugins/orbit-design/skills/ob-avatar/assets/avatar-studio-template.html`
2. **HTML/XML-escape** replacement strings (`&`, `<`, `>`, `"`, `'`) and substitute:
   - `{{AVATAR_NAME}}` -> user/agent display name (for example `Alex Rivera` or `Grants Assistant`)
   - `{{AVATAR_MONOGRAM}}` -> 1-3 uppercase initials (for example `AR` or `GA`)
   - `{{AVATAR_ROLE}}` -> short ring label or tagline (for example `PUBLIC SECTOR AI · ORBIT`)
   - `{{PRIMARY_HEX}}` -> validated `#RRGGBB` from Layer 3 `agency-config.json` (default `#053254`)
   - `{{ACCENT_HEX}}` -> validated `#RRGGBB` from Layer 3 `agency-config.json` (default `#D5A245`)
   - `{{HIGHLIGHT_HEX}}` -> validated `#RRGGBB` from Layer 3 `agency-config.json` (default `#2563EB`)
3. **Strict Safety Rules:** Never add external CDN scripts/fonts, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `localStorage`, or `sessionStorage`.
4. Save the rendered file with `write_file` directly into:
   - Conversation Artifact Directory: `<appDataDir>/brain/<conversation-id>/<slug>_avatar_studio.html` (`ArtifactMetadata: { UserFacing: true, RequestFeedback: false, Summary: "Interactive Avatar Studio for <Name> with 1-click Transparent PNG (1024x1024), Square PNG (512x512), and Vector SVG export." }`)
   - Mirror copy for Orbit Preview: `~/.gemini/antigravity/plugin_data/orbit-kit/deliverables/<slug>-avatar.html`
5. Embed inline (`<agent-embed src="file:///..."></agent-embed>`) and link ONLY to the rendered artifact preview. Highlight the live controls:
   - **5 Style Presets:** `Civic Executive`, `Matrix Cyber`, `Orbit Starlight`, `Helium Neon`, and `Agency Crest`
   - **5 Vector Motifs:** `Orbit Spark`, `Monogram Emblem`, `Agent Visor`, `Civic Shield`, and `Helium Atom`
   - **3D / Live Orbit Motion Toggle** (respects `prefers-reduced-motion`)
   - **1-Click Exports:** `Download Transparent PNG (1024x1024)`, `Download Square PNG (512x512)`, and `Download Vector SVG`

---

## Step 2B - Mode B: Nano Banana 3 Transparent Avatar + Fast Hydrogen / Helium Loop

When the user asks for an **AI-illustrated, 3D stylized, or mascot avatar** (and `image-generator` is available):

1. **Build a Brand-Locked Nano Banana 3 Prompt:**
   - Specify **transparent background** explicitly so there is zero manual cutout step.
   - Include exact `#RRGGBB` brand hex codes (from Layer 3 `agency-config.json` or the user's palette), silhouette framing (`centered bust/emblem with clean breathing margin inside a circular crop`), lighting style (`clean studio rim lighting, crisp vector/3D enamel finish`), and any reference screenshot or style image from the workspace.
   - Example prompt structure:
     > *"Minimalist 3D isometric AI assistant mascot emblem on a 100% transparent background, centered for a circular avatar crop. Palette strictly Civic Navy (#053254), Warm Gold (#D5A245), and Orbit Blue (#2563EB). Crisp studio lighting, soft matte glass texture, zero tiny unreadable text, clean edges suitable for 512x512 and 64x64 icons."*
2. **Fast Iterative Refinement (`Gemini 4 Hydrogen` / `Gemini Helium`):**
   - Inspect the generated PNG via `read_file` to verify clean transparency, balanced circular framing, and exact spelling of any short text.
   - If the user wants tweaks (color shift, accessory, expression, ring frame), pass the generated PNG back as a **reference image** so Nano Banana 3 preserves subject identity without layout drift.
3. **Optional Plugin / Custom Agent Wiring:**
   - For Antigravity plugins (`~/.gemini/config/plugins/<plugin-name>/`), save the verified icon to `assets/logo.png` (or exported `assets/logo.svg`) and set `"logo": "assets/logo.png"` in `plugin.json`.
   - For workspace/team tools (Teams, Slack, Google Workspace, LinkedIn), export a 1024x1024 PNG and remind the user to upload it directly in their profile settings.

---

## Guardrails

- **No Impersonation or Official Seal Fabrication:** Never replicate official state/federal seals, badges of law enforcement authority, or copyrighted characters.
- **Privacy & PII:** Never upload unredacted constituent photos or sensitive IDs. Use synthetic personas, abstract motifs, or user-provided headshots only when the user explicitly attaches them in an approved tenant.
