# Format Playbooks

Use the playbook that matches what you are writing. Every format follows the Five Pillars in
[SKILL.md](../SKILL.md); the differences below tune structure, pacing, and the Humor Dial.

---

## 1. Blog Posts & Long-Form Technical Articles
**Humor Dial:** Level 2 (Conversational & Clever)

- **Title:** Promise a clear outcome or tension, not a vague topic. Good titles pair a concrete subject with why it matters (*"Why Shared IAM Roles Break Autonomous Agents — and What Fixes Them"* beats *"Exploring Modern Agent Security"*).
- **Opening (3–5 sentences max):** Start with the real-world tension, state why it matters now, and include a crisp **"In this post..."** roadmap so the reader knows the exact payoff before scrolling.
- **Section rhythm:** Give every major section a descriptive heading that reads like a takeaway on its own. Alternate prose with visual breathers — a diagram, a short table, a callout box, or a minimal code/CLI snippet.
- **Humor placement:** Tuck 1–3 earned analogies or gentle puns into transitions, captions, or relatable pain points (e.g. credential rotation, YAML whitespace, 2 a.m. alerts). Keep security guarantees and trade-off boxes crystal clear.
- **Close:** End with a strong practical takeaway — what to adopt now, what to leave alone, and one concrete next step. Never trail off with *"In conclusion, we have seen that..."*.

---

## 2. LinkedIn & Social Posts
**Humor Dial:** Level 2–3 (Playful & Punchy)

- **Above the fold (first 2 lines):** LinkedIn truncates after ~2–3 lines. Lead with a sharp human observation, a surprising contrast, or a friendly one-liner that makes a practitioner click *"...see more"*. Never open with *"I'm excited to share..."*.
- **Scannable body:** Short paragraphs (1–2 lines) with breathing room. Use 3–5 concrete bullets where each bullet pairs a **bold anchor** with one sharp insight.
- **Tone & humor:** Warm, generous, and slightly playful. A quick pun or relatable nod to shared developer life works great here — skip cheesy engagement-bait (*"Agree? Comment YES below!"*).
- **Closing:** End with one genuine question practitioners actually have an opinion on, plus a clean pointer to the full post or repo.
- **Formatting hygiene:** Keep hashtags minimal (3–5 relevant tags at the very bottom, or none if the platform/user prefers). Avoid emoji clutter.

---

## 3. Newsletters & Emails
**Humor Dial:** Level 2–3 (Playful & Punchy)

- **Subject line + preheader:** Treat them as a two-part conversation. Subject sparks curiosity in plain English (under ~55 characters); preheader delivers the concrete promise without repeating the subject.
- **Voice:** Write to *one* smart friend, not "Dear Valued Readers." Open warmly and get to the good stuff fast.
- **Scannable blocks:** Structure each item around **What happened → Why it actually matters → One thing to try or watch**. Busy readers skim on phones between meetings — reward skimmers and deep readers alike.
- **Humor placement:** Great spot for a cheeky aside, a witty section title, or a warm sign-off line. Keep links clear and descriptive (never *"click here"*).
- **Single clear CTA:** Make the main link or action unmistakable.

---

## 4. READMEs, Developer Docs & Tutorials
**Humor Dial:** Level 2 (Conversational & Clever — clarity always wins)

- **Top of the README:** Answer three questions in the first screen:
  1. What does this do (in one plain sentence)?
  2. Why would I care?
  3. How do I run it in under 60 seconds?
- **Progressive depth:** Put the happy-path quickstart first; move deep architecture theory, edge-case flags, and internals below or into linked docs.
- **Kindness in troubleshooting:** Never blame the reader when a step fails. Write: *"If you see `ECONNREFUSED`, the local broker probably isn't running yet — start it with `...`."*
- **Tutorials & walkthroughs:** Tell the reader what they are about to build, verify every step with an expected output ("You should see..."), and celebrate milestones briefly without being corny.
- **Humor placement:** Light touches belong in sample data, witty variable names (only when still self-explanatory), or a friendly sidebar note — never inside error-prone command flags or critical security warnings.

---

## 5. Executive Briefs & Architecture Explainers
**Humor Dial:** Level 1 (Crisp & Warm)

- **BLUF (Bottom Line Up Front):** Put the recommendation, decision needed, or key shift in the very first paragraph. Executives and Principal Architects read top-down.
- **Translate mechanism into impact:** Pair every technical mechanism with its business or operational consequence (blast radius, operational toil, vendor lock-in, audit readiness, migration risk).
- **Scannable structure:** Use crisp comparison tables (*What shifts / What stays / Trade-off*), clear headings, and short bullets. Keep prose tight — every paragraph should help someone make a decision.
- **Kindness & credibility:** Respect the investments the organization already made. Frame changes as deliberate layering or evolution, not "throwing out your old stack."
- **Humor placement:** Restrained. A crisp metaphor (*"handing every contractor the same master keycard"*) lands far better here than a pun.

---

## 6. Talk Abstracts & Slide Speaker Notes
**Humor Dial:** Level 2–3 (Playful & Punchy — written for ears, not eyes)

- **CFP / Talk Abstract (3 tight beats):**
  1. **The hook / pain:** What every engineer in the room secretly struggles with.
  2. **The turn:** What you are going to unpack, demo, or compare live.
  3. **The takeaway:** 2–3 concrete things attendees will be able to do on Monday morning.
- **Slide text vs. speaker notes:** Keep slides sparse (one visual or headline per slide). Put the story in the speaker notes.
- **Written for the ear:** Use contractions (*don't, here's, you'll*), short sentences, and natural pauses (`[pause 2s]`, `[click to reveal]`). Never write tongue-twisting nested clauses that look fine on paper and trip a speaker on stage.
- **Humor & demo safety:** Build in natural chuckle moments around relatable engineering moments — and always include a lighthearted one-liner ready if the live demo Wi-Fi decides to take a coffee break.
