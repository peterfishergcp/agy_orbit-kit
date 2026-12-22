---
name: ob-nano-banana-3
description: Guides users through generating production-grade transparent-background PNGs, brand-locked hero banners, onboarding cards, icons, badges, and multi-turn refined mockups with Nano Banana 3 in Google Antigravity (`https://antigravity.google/blog/nano-banana-3/`), pairing reference images, exact Layer 3 agency hex codes, and named typography with built-in image-generator subagent calls and visual verification. Trigger on /ob-nano-banana-3, "use nano banana 3", "generate a transparent PNG", "extract subject from image", "create brand-matched artwork", or "generate app icons and illustrations". Don't use for fabricating official government seals, generating deepfakes of real people, or outputting raw HTML dashboards (use /ob-dashboard).
---

# Nano Banana 3 Visual Asset Studio (`/ob-nano-banana-3`)

Produce high-precision visual assets directly inside your Google Antigravity workspace using **Nano Banana 3** (`https://antigravity.google/blog/nano-banana-3/`) through Antigravity's built-in `image-generator` subagent — with **transparent backgrounds**, **exact brand hex codes**, **named fonts**, and **multi-turn consistency**.

> **Availability Note:** Per Google's Dec 8, 2026 announcement, Nano Banana 3 rolled out first to personal Google Accounts in Antigravity with zero extra setup; enterprise tenants use their admin-enabled Antigravity image generator. If image generation is disabled by org policy, fall back cleanly to pure vector SVG or `/ob-avatar` / `/ob-doc-design` offline HTML templates.

---

## Step 1 - Ground Brand Tokens & Reference Images First

Before generating any image:
1. Check the user's Layer 3 `agency-config.json` (if present) for exact `#RRGGBB` palette tokens (`primaryHex`, `goldHex`, `rustHex`, `surfaceHex`) and display name; fall back cleanly to Civic Navy (`#053254`), Civic Gold (`#D5A245`), and Civic Rust (`#C1452C`) or the user's requested hex codes.
2. Check whether the user supplied a **workspace screenshot, logo, brand PDF, or existing image** to pass as a **reference image** so Nano Banana 3 anchors style, proportions, and layout without drifting.

---

## Step 2 - Choose One of 4 Nano Banana 3 Production Modes

Load `./references/prompt_recipes.md` for copy-paste prompt templates across all 4 workflows:

1. **Transparent-Background Assets (Zero Manual Cutout):**
   - Generate app icons, empty-state illustrations, badges, avatars, UI stickers, or 2D sprites on a **100% transparent PNG background** and drop them straight into the target project folder (`assets/`, `public/images/`, or plugin `assets/`).
   - **Subject Extraction:** Pass an existing workspace image as a reference and ask `image-generator` to isolate the main subject cleanly onto a transparent PNG background with crisp edges.
2. **Brand-Locked UI & Presentation Visuals (Reference + Hex + Font):**
   - Pass an existing app screenshot or brand sheet as a **reference image** alongside **exact hex codes** (`#053254`, `#D5A245`, `#C1452C`) and **named fonts** (for example `Inter Bold`, `Fira Sans`, or `Space Grotesk`) so hero banners, onboarding cards, slide illustrations, and public notices match the user's design system pixel-for-pixel.
3. **Multi-Turn Surgical Refinement (Zero Layout Drift):**
   - Never start from scratch when fixing a small detail. Pass the prior generated PNG back into `image-generator` as the reference image and specify **only** what changes (*"Keep the exact composition, lighting, and card geometry; change only the headline to 'Q3 Grant Portal' in Inter Bold #FFFFFF and shift the badge accent to #D5A245"*).
4. **Workspace Asset Integration (Fast Iteration with Gemini Helium / Hydrogen):**
   - After saving the verified PNG into the project folder, wire it cleanly into React/HTML/CSS/Slides/Themes with proper `alt` text, explicit `width`/`height` attributes, and responsive `object-fit` sizing (zero `innerHTML` or unverified remote URLs).

---

## Step 3 - Mandatory Visual Verification Gate

Always inspect every generated image via `read_file` before presenting it to the user:
1. **Text & Spelling Audit:** Confirm every rendered word, number, and label is spelled cleanly with zero garbled glyphs.
2. **Transparency & Crop Audit:** Confirm transparent-background assets have no stray checkerboard artifacts or clipped edges.
3. **Contrast & Brand Audit:** Confirm legible text contrast (WCAG AA >= 4.5:1 on body copy) and adherence to the requested hex palette.
4. **Public-Sector Safety Audit:** Confirm zero fabricated official government seals, zero unauthorized copyrighted marks, and zero constituent PII.
