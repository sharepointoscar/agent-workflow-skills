# Theming and variants

The default is the **obsidian dark-studio** style (Linear/Vercel aesthetic matching this repo's intro walkthrough): `#09090b` canvas with soft ambient blue/emerald radial glows, glassmorphic `#121216` caption bar with hairline `rgba(255,255,255,0.11)` borders, circular step chips, refined focus glow (`4px` / `11px`), and `0.16` dim opacity so surrounding layout stays softly legible.

When authoring a new SVG from scratch for this theme, match the palette:
- **Canvas:** `#09090b` + subtle 48px geometric grid (`#ffffff` at `0.036` opacity) + soft blue (`#3b82f6`), emerald (`#10b981`), and violet (`#8b5cf6`) radial glows.
- **Cards:** neutral zinc surfaces (`#121216` shells, `#18181b` cards) with hairline `rgba(255,255,255,0.11)` borders and crisp 3–4px accent top/left bars + soft-tinted pill eyebrows (`0.15` fill opacity) instead of heavy neon outlines.
- **Accents:** Blue `#3b82f6`, Emerald `#10b981`, Violet `#8b5cf6`, Cyan `#06b6d4`, Amber `#f59e0b`, Rose `#f43f5e`.
- **Typography:** `-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', system-ui, sans-serif` for labels; `'SF Mono', 'JetBrains Mono', ui-monospace, Menlo, monospace` for pills, paths, and identifiers.

Everything adjustable is a CSS custom property. Themes are variable blocks
appended after `engine.css`, so a theme never has to restate the layout.

## Built-in themes

Run `python3 scripts/build.py --list-themes` to list all installed themes. Five curated themes ship out of the box (see [README.md](../README.md#built-in-theme-gallery) for live rendered previews):

| `--theme` | Palette & best use |
|---|---|
| `dark` *(default)* | Obsidian `#09090b` Linear/Vercel dark-studio style — GitHub dark mode, technical docs, engineering demos |
| `light` | Clean `#f8fafc` snow surface with crisp slate shadows — light slide decks, Notion/Confluence, print |
| `midnight` | Deep `#060c1f` sapphire stage with electric cyan/indigo spotlights — live talks and keynotes |
| `nord` | Arctic `#2e3440` Polar Night & `#3b4252` Frost — calm, low-glare architecture reviews |
| `paper` | Warm `#faf7f2` archival ivory with charcoal ink and amber accents — RFCs, essays, blog posts |
| `none` | Skip built-in theme overrides when supplying `--theme-file` |

```bash
python3 scripts/build.py --svg d.svg --steps s.json --out f.html --theme midnight --scrub
```

To make an SVG automatically adapt across both dark and light themes, reference `--bg`, `--panel`, `--card`, `--edge`, `--fg`, `--muted`, and `--grid` inside the SVG (see `examples/theme-showcase.svg`).

## The knobs

```css
:root{
  --bg:#0d1117;         /* page + stage background — match the SVG canvas */
  --panel:#161b22;      /* caption bar */
  --edge:#30363d;       /* borders */
  --fg:#e6edf3;         /* primary text */
  --muted:#8b949e;      /* caption body */
  --glow:#3b82f6;       /* overwritten per step by the engine — set the initial only */
  --dim-opacity:.10;    /* how far unfocused layers recede */
  --focus-blur-1:7px;   /* inner glow radius on focused layers */
  --focus-blur-2:16px;  /* outer glow radius */
}
```

`--dim-opacity` is the one worth tuning per diagram. 0.10 gives strong focus but
loses context on busy diagrams; 0.18–0.22 keeps the surrounding structure legible
and suits diagrams where the audience is still learning the layout. Above ~0.3
the focus stops reading.

`--focus-blur-*` at the defaults produces a noticeable halo on large panels. On
diagrams built from many small boxes, halve them — the glows otherwise merge into
one another.

## Custom palette

Write a variable block and pass it:

```bash
python scripts/build.py … --theme none --theme-file brand.css
```

```css
/* brand.css */
:root{
  --bg:#101418; --panel:#171d24; --edge:#2a333d;
  --fg:#f0f4f8; --muted:#93a1b0;
  --btn-primary:#7c3aed; --btn-primary-edge:#a855f7;
  --dim-opacity:.14;
}
```

Per-step `color` values live in the steps JSON, not the theme — they should track
the arrow colors already in the SVG.

## Variants

**No chrome** — `--no-chrome` hides the control row. For screen recording, an
embedded loop, or a kiosk display where nobody is clicking. Keyboard shortcuts
still work.

**Scrubber** — `--scrub` adds a timeline slider. Useful when presenting live and
you want to hold a specific moment mid-draw.

**Reduced motion** — `engine.css` already honours `prefers-reduced-motion`,
dropping the layer transitions and the ambient dash drift. Step navigation still
works; it just cuts rather than eases.

## Sizing

The SVG scales to the container width and the page maxes out at 1720 px. For a
diagram much wider than it is tall, that means a short stage and a lot of
whitespace — raise `.wrap { max-width }` in a theme file. For a tall diagram, no
change is needed; it will simply be tall.
