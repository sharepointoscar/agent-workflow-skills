# Tech Storyteller — Authoring & Publication Checklist

Use this 5-step checklist whenever you start a new newsletter, blog post, LinkedIn article, or technical brief in a content repository.

## 1. Lock the Brief, Scaffold & Ground
- [ ] Confirm **Audience**, **Format**, **Humor Dial** (`Level 1` Crisp & Warm, `Level 2` Conversational & Clever, `Level 3` Playful & Punchy), and **one-sentence takeaway**.
- [ ] Create `projects/<project-slug>/` with `assets/` and a titled `README.md` (see [sample-project-readme.md](./sample-project-readme.md)).
- [ ] Stage temporary research notes, fact-bases, or launch matrices in `docs/` so every technical claim has a verifiable primary source.

## 2. Shape the Story Spine
- [ ] Draft the 5-beat outline: **Hook → Mental Model → Concrete Proof → Honest Trade-offs → Landing**.
- [ ] Confirm the outline and hook with the author/stakeholder on long-form pieces before drafting.

## 3. Draft in Voice & Render Assets
- [ ] Write short, active paragraphs (2–4 sentences) following [../references/formats.md](../references/formats.md) and [../references/craft-and-humor.md](../references/craft-and-humor.md).
- [ ] Render SVG diagrams to 2x PNG and capture HTML preview screenshots using `tools/render-assets.py` (starter in [render-assets.py](./render-assets.py)).
- [ ] Export Word review drafts (`.docx`) using `tools/build-docx.py` (starter in [build-docx.py](./build-docx.py)) so `.svg` references automatically embed crisp `.png` files.

## 4. Review Loop & 6-Point Edit Pass
- [ ] Run the **6-Point Storyteller Edit Pass**: cut throat-clearing, jargon & rhythm check, kindness check, humor calibration, truth check, and skim-test takeaway.
- [ ] When reviewing a Word doc or PR: gather and summarize all comments, propose edits, apply accepted changes, re-render downstream `.html`/`.docx`/`.png`, and reply cleanly to every review thread.

## 5. Approve, Publish & Clean Up
- [ ] Confirm publication approval with the user.
- [ ] Verify `projects/<project-slug>/` is self-contained (working relative links to `assets/`, updated project `README.md`, and final deliverables).
- [ ] Remove temporary research/tracking files under `docs/` that are no longer needed post-approval, and scrub any dangling links in the root `README.md` or project `README.md`.
- [ ] Commit the clean, published state.
