---
name: ob-theme
description: Creates, customizes, and installs Antigravity UI theme plugins (color palettes, Prism syntax highlighting, and animated SVG or Nano Banana 3 raster Home & Chat wallpapers) including a ready-to-install Matrix Digital Rain animated theme, Layer 3 Civic Agency Dark/Light pairs, and Aurora Fjord presets. Trigger on /ob-theme, "create a matrix theme", "install matrix rain theme", "customize my antigravity theme", "build an agency UI theme", or "add an animated wallpaper to antigravity". Don't use for styling standalone web dashboards (use /ob-dashboard) or modifying core orbit-* plugin folders.
---

# Antigravity Custom Theme & Animated Wallpaper Builder (`/ob-theme`)

Build and install locally owned **Antigravity UI theme plugins** (`~/.gemini/config/plugins/orbit-custom-themes/`) with WCAG AA color contrast, crisp Prism syntax tokens, and optional **animated SVG** or **Nano Banana 3 raster** wallpapers across **Home**, **Chat**, and the **Chat Reading Column**.

---

## Step 1 - Pick a Theme Direction (Or Start From Matrix Digital Rain)

Confirm the user's preferred starting point (if not already stated):
1. **Matrix Digital Rain (Signature Animated Dark Preset):** Deep obsidian green (`#020603`), emerald primary (`#0F8938`), phosphor-green animated falling code columns on Home & Chat (`assets/matrix-home.svg`, `assets/matrix-chat.svg`), and a translucent dark reading-column veil (`assets/matrix-chat-column.svg`) so prose and code stay effortlessly legible, with `@media (prefers-reduced-motion: reduce)` built in. Optionally personalize the subtle HUD banner (`SYS::ORBIT-NODE // 0x1999`) with the user's handle or team code.
2. **Agency Brand Dark + Light Pair:** Reads validated `#RRGGBB` colors from Layer 3 `agency-config.json` (defaulting to Civic Navy `#053254`, Civic Gold `#D5A245`, Civic Rust `#C1452C`) and generates a paired **Dark** + **Light** theme sharing one preset label (`references/civic-presets.json`).
3. **Aurora Fjord (Dark Preset):** Deep Nordic slate (`#091015`) with emerald (`#34D399`) and sky-blue (`#38BDF8`) accents (`references/civic-presets.json`).
4. **Fully Custom Theme + Optional Nano Banana 3 Wallpaper:** Let the user pick any mood, attach a screenshot/brand sheet, or pair with `/ob-nano-banana-3` to generate a custom `.png`/`.webp` Home/Chat wallpaper (`<= 4 MiB`; `.gif` is not supported by Antigravity themes).

---

## Step 2 - Enforce Antigravity Theme Schema & Safety Rules

Write themes strictly into a **user-owned plugin directory** such as `~/.gemini/config/plugins/orbit-custom-themes/` (never overwrite core `orbit-*` plugin bundles so `/ob-update` preserves custom themes cleanly):

```text
~/.gemini/config/plugins/orbit-custom-themes/
  plugin.json               # { "name": "orbit-custom-themes", "displayName": "Orbit Custom Themes", ... }
  themes/<id>.json          # JSONC, <= 64 KiB each; up to 32 themes per plugin
  assets/<wallpaper>.svg    # <= 512 KiB per .svg (or <= 4 MiB for .png/.webp/.jpg)
```

Verify every rule before writing:
1. **No Reserved Built-In Labels:** Never name `label` any built-in preset (`Default`, `Default Dark`, `Default Light`, `Legacy Dark`, `Legacy Light`, `Catppuccin`, `Dracula`, `Everforest`, `Gruvbox Material`, `Monokai`, `Nord`, `One Dark Pro`, `One Light`, `Solarized Dark`, `Solarized Light`, `Tokyo Night`, `Vesper`).
2. **Strict Hex Formats:**
   - Core `seeds` (`background`, `foreground`, `primary`, `primaryForeground`, `codeForeground`) MUST be opaque `#rrggbb` (6 hex digits — never `#rrggbbaa`).
   - Extra `seeds` (`sidebar`, `card`, `homeGlow`, `border`, `cardBorder`, `link`, `success`, `warning`, `error`, `*Strong`) accept `#rrggbb` or `#rrggbbaa` (translucent alpha for glows/hairlines).
3. **WCAG AA Contrast:** Ensure `foreground` over `background`/`card` and `primaryForeground` over `primary` meet **>= 4.5:1**, and accents/comments (`codeForeground`, `link`, `success`, `warning`, `error`, `syntax.comment`) meet **>= 3:1**.
4. **Safe Contained Wallpaper Assets:**
   - Every wallpaper `src` MUST be a relative path inside the plugin directory (for example `"assets/matrix-home.svg"` — never URLs, absolute paths, or external symlinks).
   - SVGs MUST have root `<svg xmlns="http://www.w3.org/2000/svg">`, zero `<script>` tags, zero external subresources, zero DTD subsets, and include `@media (prefers-reduced-motion: reduce)` for CSS `@keyframes` animations.
   - Always pair busy `chat` wallpapers with a subtle `chatColumn` veil (`preserveAspectRatio="none"`) so assistant prose, tool rows, and code blocks remain crisp at any window width.

---

## Step 3 - Install the Theme Plugin & Guide Activation

1. For **Matrix Digital Rain**, read the bundled template files in this skill:
   - `~/.gemini/config/plugins/orbit-design/skills/ob-theme/references/matrix-rain.json`
   - `~/.gemini/config/plugins/orbit-design/skills/ob-theme/assets/matrix-home.svg` (optionally replacing `SYS::ORBIT-NODE` with the user's requested label after XML-escaping)
   - `~/.gemini/config/plugins/orbit-design/skills/ob-theme/assets/matrix-chat.svg`
   - `~/.gemini/config/plugins/orbit-design/skills/ob-theme/assets/matrix-chat-column.svg`
2. Write `plugin.json`, `themes/<id>.json`, and the wallpaper asset files into `~/.gemini/config/plugins/orbit-custom-themes/`.
3. Because Antigravity refreshes plugin themes automatically but **never switches the active theme automatically**, always close with exact 2-step activation instructions:
   1. Link the plugin directory directly as `[Orbit Custom Themes](customization://orbit-custom-themes)` and instruct the user to click **Apply** on the theme card under **Themes** (then open **New chat** / Home and a conversation to see both wallpapers).
   2. Remind them they can switch presets or revert to **Default** anytime under **Settings > Appearance > Preset** (and toggle **Strong contrast** if they want a calmer 55% veil over chat wallpapers).
