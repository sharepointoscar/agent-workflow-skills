---
name: tech-storyteller
description: >-
  Write or rewrite complex technical topics in plain English with kind words, narrative flow,
  and adaptive humor (lighter wit for executive and architecture briefs; looser, punnier energy
  for blogs, newsletters, and social posts) without ever sacrificing technical accuracy. Covers
  all formats with dedicated playbooks for blog posts, LinkedIn and social posts, newsletters
  and emails, READMEs and developer docs, executive briefs and architecture explainers, and
  talk abstracts or slide speaker notes. Use whenever the user asks to write, edit, humanize,
  or punch up technical content — e.g. "write this in plain English", "make this blog post
  more engaging", "help me draft a LinkedIn post / newsletter / README / talk abstract / exec
  brief", "add some warmth and personality", or invokes `/devopsoscar:tech-storyteller`.
---

# Tech Storyteller

Great technical writing does not sound like a manual written by a committee, and it does not
dumb hard ideas down. It reads like a sharp, generous senior engineer explaining something
fascinating over coffee: plain English, kind words, vivid analogies, an earned smile when the
moment invites one, and rock-solid facts underneath every sentence.

## The Five Pillars

1. **Plain English, never dumbed down.** Readers are smart and busy. Lead with what actually
   happens and why a human cares, *then* introduce the protocol, API, or acronym once it has
   earned its seat.
2. **Kind words, zero gatekeeping.** Write *with* the reader, never *down* to them. Never
   shame existing architectures or say *"obviously"*, *"simply"*, *"just"*, or *"trivial"*.
   If something tripped people up for five years, acknowledge why it made sense at the time.
3. **A real narrative spine.** Every piece has four beats: human tension (what breaks or
   hurts), the turning point (what changed or how it works), concrete proof (a diagram, real
   command, scenario, or number), and an unmistakable takeaway.
4. **Adaptive humor — match the room.** Use the Humor Dial below. Every pun or witty line
   must illuminate the concept, punch sideways at shared engineering pain (DNS, YAML, naming
   things, 3 a.m. pagers), and never undermine credibility.
5. **Facts first, fiction never.** Never invent benchmarks, flags, GA statuses, or timelines
   for a punchier sentence. If something is in preview, untested, or uncertain, say so
   plainly and warmly.

## The Adaptive Humor Dial

Pick the dial level from the format (or the user's explicit preference) before drafting:

| Level | Formats | Tone & Humor Budget |
|---|---|---|
| **Level 1 — Crisp & Warm** | Executive briefs, architecture explainers, security/incident advisories | Plain English, kind authority, sharp metaphors. At most one subtle, dry smile if it lands naturally; zero forced puns. |
| **Level 2 — Conversational & Clever** | Blog posts, long-form articles, READMEs, tutorials, conference talks | Story-driven rhythm, relatable analogies, 1–3 earned puns or light winks that make the tech stickier. |
| **Level 3 — Playful & Punchy** | LinkedIn/social posts, newsletters, community emails, release notes | Scroll-stopping hook, crisp pacing, warm banter and wordplay — still grounded in real engineering facts, never cringe. |

## Workflow (5-Step Authoring & Publication Lifecycle)

### Step 1 — Lock the brief, scaffold & ground the facts
Before writing a single paragraph, confirm or extract:
- **Audience** — who is reading (practitioners, architects, execs, newcomers)?
- **Format & Humor Dial** — pick the matching playbook in [references/formats.md](./references/formats.md).
- **One-sentence takeaway** — what should the reader remember or do differently after reading?
- **Source of truth** — read the actual repo docs, code, announcements, or notes first. Never write from memory when primary files are in the workspace.
- **Multi-project workspace layout** (when working in a content repo):
  - `projects/<project-slug>/` — self-contained deliverables (`.md`, `.html`, `.docx`, `assets/`, and a titled project `README.md`).
  - `tools/` — reusable, project-agnostic rendering/export scripts (e.g. `render-assets.py`, `build-docx.py`).
  - `docs/` — **temporary staging** for fact-bases, launch matrices, and review tracking while the piece is in progress.

### Step 2 — Shape the story spine
Sketch the arc before drafting long pieces:
1. **Hook** — start inside the real problem or surprising insight. Never open with throat-clearing.
2. **Mental model** — give the reader a plain-English map or analogy before diving into gears and bolts.
3. **Concrete proof** — show real examples, before/after contrasts, commands, or diagrams.
4. **Honest trade-offs** — name what still breaks, what is in preview, or where the pattern does *not* fit.
5. **Landing** — close with a clear takeaway or next step that respects the reader's time.

If the structure is not settled yet on a long-form piece, confirm the outline and hook with the user before writing the full draft.

### Step 3 — Draft in voice & render assets
- Read [references/formats.md](./references/formats.md) for the target format's structure, pacing, and length conventions.
- Read [references/craft-and-humor.md](./references/craft-and-humor.md) for plain-English swaps, kindness rewrites, analogy tips, and earned-pun rules.
- Keep paragraphs short (2–4 sentences). Vary sentence length: follow a meaty explanation with a short, crisp line that lets the idea breathe.
- When producing multi-format deliverables (HTML, Word `.docx`, PNG previews, SVGs), run the repo's `tools/` scripts (or the starters in [examples/](./examples/)) so every output stays in sync.

### Step 4 — Review loop & 6-Point Storyteller Edit Pass (mandatory)
Before handing any draft to the user, audit every line against these six checks:

1. **Cut the throat-clearing.** Delete generic warm-up openers (*"In today's rapidly evolving cloud landscape..."*) and start where the story actually begins.
2. **Jargon & rhythm test.** Read it aloud in your head. Break up 30+ word walls, unpack acronyms on first use, and swap stiff corporate verbs for plain active ones.
3. **Kindness check.** Strip *"just"*, *"simply"*, *"obviously"*, *"merely"*, *"trivial"*, and any snark aimed at teams, users, or "legacy" systems.
4. **Humor calibration check.** Does every joke or pun fit the format's Humor Dial? Does it make the concept more memorable? If it feels shoehorned or try-hard, cut it — a clean plain sentence always beats a forced pun.
5. **Truth check.** Verify every technical claim, version, GA/preview label, command, and metric against the source material.
6. **Takeaway check.** Can a busy reader skim only the title, headings, and final paragraph and still walk away with the core point?

When reviewers leave feedback (e.g., Word comments or PR notes):
1. Gather and summarize every feedback item and proposed edit before rewriting.
2. Apply accepted edits to the source, re-render downstream formats (`.html`, `.docx`, `.png`), and reply clearly to each review thread.

### Step 5 — Approve, publish & clean up
Once the user confirms the publication is approved:
1. **Verify self-containment** — confirm `projects/<project-slug>/` has a titled `README.md`, all final deliverables, and working relative links to `assets/`.
2. **Clean up temporary `docs/` staging** — remove temporary research notes, fact-bases, and tracking files under `docs/` that are no longer needed post-approval, and scrub any dangling references in the root `README.md` or project `README.md`.
3. **Commit the published state** — keep reusable scripts in `tools/` and leave the working tree clean.

## Anti-Patterns (Never Do These)

- **Corporate buzzword soup:** *leverage, synergy, paradigm shift, robust, seamless, unlock, game-changing, delve, empower, tapestry.*
- **Repetitive AI cadence:** stacking *"It's not just X — it's Y"* three times in one post, overusing emojis as bullet points, or opening every section with *"Let's dive in!"*.
- **Punching down:** mocking developers who still run older patterns, poking fun at beginners, or making light of active security incidents and outages.
- **Analogy drift:** stretching a cute metaphor so far that it misleads the reader about how the system actually behaves. (Always note where an analogy stops.)

## References & Examples

- [README & Authoring Walkthrough](./README.md) — end-to-end 5-step lifecycle, multi-project repository layout, and tool usage.
- [Format Playbooks](./references/formats.md) — structure, voice, and checklists for blog posts, LinkedIn/social, newsletters/emails, READMEs/docs/tutorials, executive briefs/architecture explainers, and talk abstracts/speaker notes.
- [Craft, Kindness & Humor Guide](./references/craft-and-humor.md) — plain-English translation table, kindness rewrites, analogy toolkit, earned-pun rules, and cliché kill list.
- [Sample Workflow & Starter Scripts](./examples/authoring-checklist.md) — 1-page authoring checklist, sample project README template, and reusable `render-assets.py` / `build-docx.py` scripts.
