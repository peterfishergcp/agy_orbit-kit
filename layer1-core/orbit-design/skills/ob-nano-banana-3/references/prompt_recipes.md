# Nano Banana 3 Prompt Recipes for Google Antigravity

Reference templates for `/ob-nano-banana-3` (`https://antigravity.google/blog/nano-banana-3/`). Always invoke Antigravity's built-in `image-generator` subagent and visually verify the returned PNG via `read_file`.

---

## Recipe 1 - Transparent-Background App Icon or Badge

```text
Create a crisp minimalist 3D vector-enamel app icon for [APP / SKILL NAME] on a 100% transparent PNG background.
- Composition: Centered single emblem with generous breathing margin so it crops cleanly at 512x512, 128x128, and 32x32.
- Exact Palette: Base #053254, Accent #D5A245, Highlight #2563EB.
- Finish: Matte studio lighting, subtle rim highlight, crisp edges, zero background box, zero tiny unreadable text.
```

## Recipe 2 - Subject Extraction onto Transparent Background

```text
Using [PATH_TO_SOURCE_IMAGE] as the reference image, extract only [TARGET SUBJECT] onto a clean 100% transparent PNG background.
- Preserve exact proportions, lighting, and edge detail of the subject.
- Remove all background clutter, shadows, and text outside the subject with zero halo artifacts.
```

## Recipe 3 - Brand-Locked Hero Banner or Onboarding Card (Hex + Named Font)

```text
Using [PATH_TO_APP_SCREENSHOT_OR_BRAND_REF] as a visual style reference, create a 16:9 widescreen hero banner illustration for [TITLE].
- Exact Brand Colors: Primary background #053254, Gold accent #D5A245, Rust highlight #C1452C, Clean white typography #FFFFFF.
- Typography: Render the exact headline "[EXACT HEADLINE]" in Inter Bold with crisp kerning; no additional random text.
- Layout: Leave the left 45% calm and high-contrast for headline readability; place clean isometric product illustration on the right 55%.
```

## Recipe 4 - Multi-Turn Surgical Edit (Zero Layout Drift)

```text
Start from [PATH_TO_PREVIOUS_GENERATION] as the exact reference image.
- Keep the exact camera angle, lighting, palette, and overall layout unchanged.
- Change ONLY: [EXACT SINGLE CHANGE, e.g., update the pill label to "LIVE READY" in Fira Sans SemiBold #FFFFFF and swap the accent stroke from #2563EB to #D5A245].
```

## Recipe 5 - Custom Antigravity Theme Wallpaper (Pair with `/ob-theme`)

```text
Create a calm, wide-aspect (16:9, <= 4 MiB PNG/WebP) dark ambient wallpaper for an Antigravity IDE Home screen.
- Exact Palette: Deep background #020603, subtle glow #0F8938, crisp highlight #48F0E2.
- Composition: Keep the center 50% dark and low-contrast so white UI text and the chat composer remain effortlessly legible; push visual detail and soft atmospheric glow toward the outer edges and top horizon.
- No text, no watermarks, no cluttered foreground icons.
```
