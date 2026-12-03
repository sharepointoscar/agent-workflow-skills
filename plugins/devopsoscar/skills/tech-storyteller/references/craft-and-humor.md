# Craft, Kindness & Humor Guide

Practical editing patterns for turning dense technical material into warm, plain-English
prose that engineers actually enjoy reading.

---

## 1. Plain-English Translation Table

Keep the exact technical precision; drop the stiffness.

| Instead of... | Write... |
|---|---|
| *"Utilize the credential broker to facilitate federated token acquisition."* | *"Let the credential broker fetch and refresh the external token for you."* |
| *"This architectural paradigm mitigates blast radius via granular least-privilege scoping."* | *"Each agent gets its own tight set of permissions, so one mistake stays small."* |
| *"Prior to deploying, ensure prerequisite dependencies are provisioned."* | *"Before you deploy, install these two tools first."* |
| *"The system exhibits non-deterministic latency degradation under concurrent load."* | *"When traffic spikes at once, response times get bumpy and unpredictable."* |
| *"Leverage observability primitives for end-to-end telemetry correlation."* | *"Stitch your logs together with one request ID so you can trace what happened from start to finish."* |

**Rule of thumb:** Prefer one-syllable and two-syllable verbs (*use, run, fetch, check, stop,
block, prove, build*) over Latinate abstractions (*utilize, execute, retrieve, validate,
terminate, mitigate, demonstrate, instantiate*).

---

## 2. Kindness & Respect Swaps

Technical readers remember how your writing made them *feel*. Kind writing builds trust
faster than flashy vocabulary ever will.

| Avoid (condescending or harsh) | Use instead (generous peer) |
|---|---|
| *"Simply run `terraform apply`."* | *"Run `terraform apply` to stand up the stack."* |
| *"Obviously, you shouldn't hardcode secrets."* | *"Keep secrets out of source control — here is the clean way to inject them."* |
| *"Just configure OIDC federation."* | *"Wire up OIDC federation (three small steps below)."* |
| *"Most teams make the naive mistake of sharing one IAM role."* | *"For years, sharing one IAM role across a service was completely normal — autonomous agents are what break that habit."* |
| *"This trivial fix resolves the legacy mess."* | *"A small change here takes the weight off an older pattern that has carried a lot of mileage."* |

**Why it matters:** If a reader hits a snag on a step you called *"simple"* or *"trivial"*,
they feel foolish — and they stop trusting the guide. Remove the word and show the exact step.

---

## 3. The Analogy Toolkit

A strong analogy gives the reader a mental coat rack to hang unfamiliar protocols on.

- **Map the mechanism, not just the vibe.**
  - *Good:* "A shared IAM role is like giving twelve contractors the same master keycard — the door log proves someone entered the server room, not who." (Maps directly to audit attribution and blast radius.)
  - *Weak:* "Kubernetes is like a symphony orchestra." (Cute, explains nothing about scheduling or identity.)
- **Name where the analogy stops.**
  - After a helpful metaphor, add one grounding sentence: *"Of course, unlike a plastic badge, a JWT-SVID expires automatically — unless a cache holds onto it for an hour."* That single line earns deep technical respect.
- **Pull from universal everyday life.** Keycards, passports, coat checks, restaurant kitchens, traffic lights, library cards, and postal tracking beat obscure pop-culture references that half your global readers won't recognize.

---

## 4. Earned Puns & Adaptive Wit

Good technical humor feels like a friendly grin across a whiteboard — never a stand-up routine
interrupting a deploy.

### What works
- **Punch sideways at shared engineering life:** DNS propagation, YAML indentation, naming things, expired certificates, cache invalidation, 3 a.m. pagers, "temporary" shell scripts from 2019.
- **Tie wordplay to the actual concept:**
  - *Good (Level 2–3):* "Short-lived credentials are great until a 60-minute cache turns your five-minute token into a very enthusiastic houseguest."
  - *Good (Level 2–3):* "Turns out *it's always DNS* now has a cousin: *it's always a cached token.*"
  - *Good (Level 2):* "If you've ever watched a YAML file fail because one space had strong opinions about indentation, you'll appreciate schema validation here."
- **Respect the budget:**
  - **Level 1:** 0 puns; crisp human phrasing and at most one dry understated observation.
  - **Level 2:** 1–3 light moments across a full article, tutorial, or talk.
  - **Level 3:** 1–2 punchy lines in a social post or newsletter section.

### What to cut immediately
- Forced puns that require explaining (*"(get it? because pods!)"*).
- Sarcasm aimed at readers, juniors, ops teams, security teams, or vendors.
- Jokes anywhere inside incident response steps, destructive-command warnings, or compliance/legal caveats.

---

## 5. Cliché & AI-ism Kill List

Scan every finished draft and replace these on sight:

- **Opener clichés:** *"In today's fast-paced digital world..."*, *"Let's dive in!"*, *"Have you ever wondered..."*
- **Buzzwords:** *delve, tapestry, unlock, unleash, empower, supercharge, revolutionize, game-changer, paradigm shift, seamless, robust, synergy, holistic, cutting-edge, next-gen, leverage (as a verb).*
- **Overused cadence:** *"It's not just X — it's Y"* (once in a long piece is fine; twice is a tell), *"Enter: [Product Name]"*, *"Buckle up!"*.
