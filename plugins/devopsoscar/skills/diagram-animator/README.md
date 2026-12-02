# `diagram-animator` — Interactive Architecture Walkthroughs & Themes

Turn any static architecture, flow, sequence, or pipeline diagram into a **self-contained interactive HTML walkthrough** (plus optional GIF, MP4, MOV, and 2x PNG stills) where each numbered step draws its arrow, highlights the active components, dims everything else, and narrates the mechanism.

**Jump to:** [Quick Start](#quick-start) · [Built-In Theme Gallery](#built-in-theme-gallery) · [Making Theme-Adaptive SVGs](#making-theme-adaptive-svgs) · [Custom Brand Themes](#custom-brand-themes) · [Exports](#exports)

---

## Quick Start

Ask Claude Code or Google Antigravity (`"animate this diagram with the nord theme"` or `/devopsoscar:diagram-animator`), or run the builder directly from your terminal:

```bash
# List all available built-in themes
python3 plugins/devopsoscar/skills/diagram-animator/scripts/build.py --list-themes

# Build with the default obsidian dark-studio theme
python3 plugins/devopsoscar/skills/diagram-animator/scripts/build.py \
  --svg examples/theme-showcase.svg \
  --steps examples/theme-showcase-steps.json \
  --out /tmp/walkthrough.html \
  --scrub --strict

# Build with any built-in theme (dark | light | midnight | nord | paper)
python3 plugins/devopsoscar/skills/diagram-animator/scripts/build.py \
  --svg examples/theme-showcase.svg \
  --steps examples/theme-showcase-steps.json \
  --out /tmp/walkthrough-light.html \
  --theme light --scrub --strict
```

The output is a **single self-contained HTML file** — zero external requests, works offline, and hosts cleanly on GitHub Pages.

---

## Built-In Theme Gallery

Every theme below was built from the **exact same SVG** ([examples/theme-showcase.svg](examples/theme-showcase.svg)) using only `--theme <name>`.

### 1. `dark` *(default — Obsidian Dark Studio)*

Matches the repo's Linear/Vercel dark-studio aesthetic (`#09090b` canvas, ambient blue/emerald glows, `#121216` glass cards). Best for GitHub dark mode, technical docs, and engineering demos.

```bash
python3 scripts/build.py --svg diagram.svg --steps steps.json --out flow.html --theme dark --scrub
```

![dark theme preview](../../../../docs/media/diagram-themes/theme-dark.png)

---

### 2. `light` *(Clean Snow / Docs & Print)*

Crisp `#f8fafc` snow canvas with pure white cards and high-contrast slate typography. Best for light slide decks, Notion/Confluence pages, and printable PDFs.

```bash
python3 scripts/build.py --svg diagram.svg --steps steps.json --out flow.html --theme light --scrub
```

![light theme preview](../../../../docs/media/diagram-themes/theme-light.png)

---

### 3. `midnight` *(Deep Sapphire Keynote)*

Deep `#060c1f` midnight-indigo stage with electric cyan and royal-indigo spotlight glows. Best for conference talks, live screen-shares, and dark presentation decks.

```bash
python3 scripts/build.py --svg diagram.svg --steps steps.json --out flow.html --theme midnight --scrub
```

![midnight theme preview](../../../../docs/media/diagram-themes/theme-midnight.png)

---

### 4. `nord` *(Arctic Polar Night & Frost)*

Calm `#2e3440` Polar Night canvas with `#3b4252` Frost cards and icy cyan accents. Best for low-glare reading and internal architecture wikis.

```bash
python3 scripts/build.py --svg diagram.svg --steps steps.json --out flow.html --theme nord --scrub
```

![nord theme preview](../../../../docs/media/diagram-themes/theme-nord.png)

---

### 5. `paper` *(Warm Editorial Parchment)*

Warm `#faf7f2` archival ivory backdrop with charcoal ink and amber accents. Best for engineering blog posts, RFCs, essays, and architecture handbooks.

```bash
python3 scripts/build.py --svg diagram.svg --steps steps.json --out flow.html --theme paper --scrub
```

![paper theme preview](../../../../docs/media/diagram-themes/theme-paper.png)

---

## Making Theme-Adaptive SVGs

If your SVG uses `diagram-animator`'s CSS custom properties instead of hardcoded hex colors, switching `--theme` restyles **both the outer UI chrome and the diagram boxes** automatically:

| CSS Variable | Purpose |
|---|---|
| `var(--bg)` | Stage & SVG canvas fill |
| `var(--panel)` | Outer container / shell background |
| `var(--card)` | Component card fill |
| `var(--edge)` | Card borders and divider lines |
| `var(--fg)` | Primary headings and titles |
| `var(--muted)` | Secondary descriptions and captions |
| `var(--grid)` | Subtle background grid stroke |

See [examples/theme-showcase.svg](examples/theme-showcase.svg) for a complete working example.

---

## Custom Brand Themes

Pass any custom CSS file with `--theme-file` (or drop a `<name>.css` file into `references/themes/` to make it available permanently via `--theme <name>`):

```css
/* brand.css */
:root {
  --bg: #101418;
  --panel: #171d24;
  --card: #1d2530;
  --edge: rgba(255, 255, 255, 0.12);
  --fg: #f0f4f8;
  --muted: #93a1b0;
  --btn-primary: #7c3aed;
  --btn-primary-edge: #a855f7;
  --dim-opacity: 0.16;
}
```

```bash
python3 scripts/build.py --svg diagram.svg --steps steps.json --out flow.html \
  --theme none --theme-file brand.css --scrub
```

---

## Exports

Use `scripts/export_frames.js` (requires `playwright`, plus `ffmpeg` for GIF/video) to export deterministic frames from any built walkthrough:

```bash
node scripts/export_frames.js flow.html out/ --stills --scale 2          # per-step 2x PNGs
node scripts/export_frames.js flow.html out/ --gif --fps 15 --gif-width 1100   # looping README/Slack GIF
node scripts/export_frames.js flow.html out/ --mp4 --fps 30              # 30fps MP4 for decks
```

See [SKILL.md](SKILL.md) and [references/theming.md](references/theming.md) for the full authoring workflow, layer rules, and `steps.json` schema.
