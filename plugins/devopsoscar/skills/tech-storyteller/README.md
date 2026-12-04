# `tech-storyteller` — End-to-End Technical Authoring & Publication Workflow

Turn complex technical topics into plain-English, kind, engaging writing with adaptive humor — and take every piece cleanly from initial research in `docs/` through multi-format rendering, reviewer feedback, and post-approval cleanup.

**Jump to:** [Quick Start](#quick-start) · [The 5-Step Authoring Lifecycle](#the-5-step-authoring-lifecycle) · [Multi-Project Repo Layout](#multi-project-repo-layout) · [Sample Code & Checklist](#sample-code--checklist)

---

## Quick Start

Ask Claude Code or Google Antigravity:

- `"Write this in plain English using tech-storyteller"`
- `"Run the tech-storyteller review loop on this Word doc"`
- `"Publication is approved — run Step 5 cleanup"`
- Or invoke `/devopsoscar:tech-storyteller` directly.

---

## The 5-Step Authoring Lifecycle

| Step | Focus | Key Output |
|---|---|---|
| **1. Lock the brief, scaffold & ground** | Confirm audience, Humor Dial (Level 1–3), one-sentence takeaway, and stage primary facts in `docs/`. | Grounded brief + `projects/<slug>/` scaffold |
| **2. Shape the story spine** | Outline Hook → Mental Model → Concrete Proof → Honest Trade-offs → Landing. | Approved outline |
| **3. Draft in voice & render assets** | Write short, active paragraphs per [formats.md](./references/formats.md); render SVGs/PNGs/Word `.docx` with `tools/`. | `.md`, `.html`, `.docx`, `assets/` |
| **4. Review loop & 6-point edit pass** | Run the 6-Point Storyteller Edit Pass, gather reviewer feedback, summarize changes, apply edits, and re-render. | Review-ready deliverables |
| **5. Approve, publish & clean up** | Verify `projects/<slug>/` is self-contained, remove temporary staging files in `docs/`, scrub dangling links, and commit. | Clean, published repo state |

---

## Start-to-Finish Walkthrough

### 1. Scaffold & Stage Research (`Step 1`)
Create a self-contained folder for your new piece and copy the starter tools into `tools/` if your repo doesn't have them yet:

```bash
mkdir -p projects/my-topic/assets docs tools
cp plugins/devopsoscar/skills/tech-storyteller/examples/render-assets.py tools/
cp plugins/devopsoscar/skills/tech-storyteller/examples/build-docx.py tools/
cp plugins/devopsoscar/skills/tech-storyteller/examples/sample-project-readme.md projects/my-topic/README.md
```

Drop raw launch notes, benchmarks, or fact-bases into `docs/` so the draft stays grounded in primary sources.

### 2. Shape the Story Spine (`Step 2`)
Ask the agent to lock the **Humor Dial** (`Level 1` Crisp & Warm, `Level 2` Conversational & Clever, `Level 3` Playful & Punchy) and propose a 5-beat outline (**Hook → Mental Model → Concrete Proof → Honest Trade-offs → Landing**) before writing prose.

### 3. Draft & Render Multi-Format Assets (`Step 3`)
Author your Markdown/HTML in `projects/my-topic/`, then render crisp PNGs and Word review copies:

```bash
# Convert any SVG diagrams to 2x PNGs
python3 tools/render-assets.py svg projects/my-topic/assets --width 1280

# Capture a full-page HTML preview screenshot
python3 tools/render-assets.py preview projects/my-topic/article.html projects/my-topic/assets/preview.png

# Export a Word (.docx) review draft with embedded PNGs
python3 tools/build-docx.py projects/my-topic/article.md projects/my-topic/article.docx
```

### 4. Run the Edit Pass & Reviewer Feedback Loop (`Step 4`)
- Run the **6-Point Storyteller Edit Pass** (throat-clearing, jargon/rhythm, kindness, humor calibration, truth check, skim-test takeaway).
- If stakeholders leave comments in Word (`.docx`) or a PR, ask `tech-storyteller` to **gather and summarize feedback**, propose edits per comment, apply accepted changes, re-render `.html`/`.docx`/`.png`, and reply cleanly to each thread.

### 5. Approve, Publish & Clean Up (`Step 5`)
Once you approve the publication:
1. Confirm `projects/my-topic/` is self-contained (all relative links and `assets/` work without pointing into `docs/`).
2. Remove temporary staging files under `docs/` that are no longer needed post-approval, and remove any links to them from the root `README.md` or `projects/my-topic/README.md`.
3. Commit the clean, published repository state.

---

## Multi-Project Repo Layout

When maintaining multiple newsletters, blog series, or whitepapers in one repository, keep each project self-contained and separate reusable tooling from temporary research:

```text
.
├── projects/
│   ├── <project-1-slug>/
│   │   ├── README.md        # Titled project index + deliverable links
│   │   ├── *.md / *.html    # Source & web/email editions
│   │   ├── *.docx           # Optional Word review/distribution copy
│   │   └── assets/          # SVGs, 2x PNGs, and preview screenshots
│   └── <project-2-slug>/
│       └── ...
├── tools/                   # Reusable project-agnostic renderers & exporters
│   ├── render-assets.py     # SVG -> 2x PNG (rsvg-convert) & HTML -> PNG (Chrome)
│   └── build-docx.py        # Markdown -> Word .docx (pandoc) with PNG embedding
├── docs/                    # Temporary staging (fact-bases, launch matrices, tracking)
│                            # Removed in Step 5 once publication is approved
└── README.md                # High-level repository index
```

---

## Sample Code & Checklist

Ready-to-copy starters live in [`examples/`](./examples/):

- [`examples/authoring-checklist.md`](./examples/authoring-checklist.md) — 1-page printable checklist for Steps 1–5
- [`examples/sample-project-readme.md`](./examples/sample-project-readme.md) — Template for `projects/<slug>/README.md`
- [`examples/render-assets.py`](./examples/render-assets.py) — Reusable SVG → 2x PNG & HTML → full-page PNG preview renderer
- [`examples/build-docx.py`](./examples/build-docx.py) — Reusable Markdown → Word (`.docx`) builder with automatic `.svg` → `.png` replacement
