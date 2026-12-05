# Agent Workflow Skills

Project-agnostic workflow skills, curated engineering agents, and a deterministic governance harness for **[Claude Code](https://code.claude.com)** and **Google Antigravity (`agy`)** — maintained in one repository so both tools stay in sync without hand-copied files drifting across machines.

[![Agent Workflow Skills intro walkthrough](docs/media/agent-workflow-skills-intro.gif)](https://sharepointoscar.github.io/agent-workflow-skills/video/intro.html)

> **52-second walkthrough:** [Open the live interactive walkthrough](https://sharepointoscar.github.io/agent-workflow-skills/video/intro.html) (`Space` to pause, `←`/`→` to jump scenes) or [download the 1080p MP4](docs/media/agent-workflow-skills-intro.mp4).

**Quick navigation:** [What's Inside](#whats-inside) · [Install (Claude Code)](#option-a-claude-code) · [Install (Antigravity)](#option-b-google-antigravity-agy) · [Run the Tests](#run-the-automated-test-suite) · [Documentation](#documentation) · [Vendored Collection](#vendored-community-collection-optional)

---

## What's Inside

Three first-party, vendor-safe plugins ship in the `claude-skills` marketplace:

| Plugin | What it provides | Docs |
|---|---|---|
| **`devopsoscar`** | 5 workflow skills: `ship` (idea → release), `lean-testing` (feature-aligned, zero-mock-bloat Unit/Integration/E2E QA), `design-mockup` (on-brand UI mockups before coding), `diagram-animator` (interactive animated architecture walkthroughs), and `tech-storyteller` (plain-English, kind, engaging technical writing across formats). | [Skills overview](#devopsoscar-skills) |
| **`core-agents`** | 12 lean, stack-agnostic engineering, security, QA (`test-engineer`, `api-tester`, `visual-qa-collector`), docs, read-only review, and `agy`-backed `advisor` agents with explicit tool boundaries. | [plugins/core-agents/README.md](plugins/core-agents/README.md) |
| **`harness`** | Deterministic hook-based governance for both Claude Code and Antigravity: receipts, approval gates, proof-of-done checks, task graphs, loop circuit breakers, prompt brief gates, and context budgets. | [plugins/harness/README.md](plugins/harness/README.md) |

### `devopsoscar` skills

| Skill | Trigger | What it does | Extra requirement |
|---|---|---|---|
| **ship** | `"ship this fix"` or `/devopsoscar:ship` | Drives scope → issue → branch → TDD → PR → merge → release → verify, pausing at 5 human approval gates. | None |
| **lean-testing** | `"design lean tests for this feature"` or `/devopsoscar:lean-testing` | Enforces feature-aligned naming (no issue-numbered test files), Unit tests for exported pure logic only, real-DB/real-API Integration tests (zero DB/API mocks), and anti-bloat QA audits. | None |
| **design-mockup** | `"mock up the settings screen"` or `/devopsoscar:design-mockup` | Reads your repo's real design tokens, generates mockups, inspects every screenshot, and presents a gallery before implementation. | [Stitch](https://stitch.withgoogle.com) MCP |
| **diagram-animator** | `"animate this diagram"` or `/devopsoscar:diagram-animator` | Turns SVG, Mermaid, Graphviz, or PNG diagrams into a self-contained step-through HTML walkthrough with 5 built-in themes (`dark`, `light`, `midnight`, `nord`, `paper`) + GIF/MP4/PNG export — see [theme gallery & guide](plugins/devopsoscar/skills/diagram-animator/README.md). | `ffmpeg` for video export |
| **tech-storyteller** | `"write this in plain English"` or `/devopsoscar:tech-storyteller` | Turns complex technical topics into plain-English, kind, engaging writing with adaptive humor across blogs, LinkedIn/social, newsletters, READMEs/docs, exec briefs, and talk notes. | None |

<details>
<summary>Preview: <code>diagram-animator</code> output</summary>

![diagram-animator demo](docs/media/diagram-animator-demo.gif)

</details>

---

## Install (Pick Your Tool — or Both)

**Prerequisites:** [Node.js 22+](https://nodejs.org/) and `git`, plus [Claude Code](https://code.claude.com) and/or **Google Antigravity (`agy`)**.

### Option A: Claude Code

Register the marketplace once, then install the plugins you want (`--scope user` makes them available in every project):

```bash
claude plugin marketplace add sharepointoscar/agent-workflow-skills
claude plugin install devopsoscar@claude-skills --scope user
claude plugin install core-agents@claude-skills --scope user
claude plugin install harness@claude-skills --scope user
```

**Verify, update, or remove:**

```bash
claude plugin list                                        # confirm enabled at user scope
claude plugin marketplace update claude-skills            # pull latest updates
claude plugin uninstall devopsoscar@claude-skills         # remove a plugin
```

> **Tip:** To try the harness locally without installing, run `claude --plugin-dir plugins/harness`. To lock the harness under `root` so an agent cannot disable it, see [Locking the harness](plugins/harness/REFERENCE.md#locking-the-harness).

### Option B: Google Antigravity (`agy`)

Clone the repo and run the zero-dependency sync script:

```bash
git clone https://github.com/sharepointoscar/agent-workflow-skills.git
cd agent-workflow-skills
node scripts/sync-antigravity.mjs
```

This configures Antigravity cleanly (without touching `~/.claude/`):
- **11 native subagents** + `/swarm` roster skill in `~/.gemini/config/plugins/core-agents/`
- **Governance harness** (`hooks.json`, 4 MCP servers, command skills) in `~/.gemini/config/plugins/harness/` *(pass `--skip-harness` to omit)*
- **Zero-copy skills link** in `~/.gemini/config/skills.json` pointing straight at `plugins/devopsoscar/skills`

Pass `--dry-run` to preview before writing. To update later: `git pull && node scripts/sync-antigravity.mjs`.

<details>
<summary>Optional: Set up Stitch MCP (only needed for <code>design-mockup</code>)</summary>

```bash
claude mcp add --transport http stitch https://stitch.googleapis.com/mcp \
  --header "X-Goog-Api-Key: YOUR_STITCH_API_KEY" --scope user
claude mcp list   # confirm stitch is connected
```

</details>

---

## Run the Automated Test Suite

No `npm install`, API keys, Docker, or live Claude/Antigravity session required — only **Node.js 22+** and **`git`**. Every test runs in isolated temporary sandboxes and never touches your real `~/.claude` or `~/.gemini` folders.

```bash
git clone https://github.com/sharepointoscar/agent-workflow-skills.git
cd agent-workflow-skills

node scripts/test-harness.mjs --tier fast                     # ~16s daily gate (harness layers, parity, wiring, core-agents)
node scripts/test-harness.mjs --tier fast --validate-claude   # ~18s fast gate + Claude plugin manifest check (requires claude CLI)
node scripts/test-harness.mjs --tier parity                   # ~5s Claude Code vs Antigravity contract suite
node scripts/test-harness.mjs --tier layer context            # ~1–10s single layer (prompt, context, loop, gates, graph, core-agents, ...)
node --test scripts/test-harness-runner.test.mjs              # ~6s test runner self-tests
node scripts/test-harness.mjs --tier full --concurrency 4     # ~2–4m full 123-suite regression
```

A passing `--tier fast` run ends with:

```text
Summary: 15/15 suites passed (65/65 test cases) in 16.5s.
```

Every PR and push to `main` runs the fast/parity gates and a 4-shard full regression matrix automatically in GitHub Actions (`.github/workflows/ci.yml`). See [docs/testing.md](docs/testing.md) for all layer targets, `--json` output, `--shard`, and how to add new parity tests.

---

## Documentation

| Guide | What it covers |
|---|---|
| [plugins/harness/README.md](plugins/harness/README.md) | Quick-start install, 2-minute hands-on demo project walkthrough, and everyday harness commands. |
| [plugins/harness/REFERENCE.md](plugins/harness/REFERENCE.md) | Complete harness technical specification: locking under `root`, receipts, approval gates, proof-of-done checks, task graphs, repair rounds, retries, lessons, and topic rules. |
| [plugins/core-agents/README.md](plugins/core-agents/README.md) | All 12 curated agents, read-only vs read/write tool boundaries, `agy`-backed `advisor` setup for Claude Code, and `/swarm` roster integration. |
| [plugins/devopsoscar/skills/diagram-animator/README.md](plugins/devopsoscar/skills/diagram-animator/README.md) | `diagram-animator` CLI guide, 5 built-in theme previews (`dark`, `light`, `midnight`, `nord`, `paper`), and custom theming. |
| [docs/testing.md](docs/testing.md) | Tiered test framework reference, layer filters, dual-harness parity contract guide, and CI sharding. |

---

## Vendored Community Collection (Optional)

Alongside the 3 first-party plugins, this marketplace includes **111 agents and 499 skills** vendored from [MK-ORGANIZATION-1/AGENTS-COLLECTION](https://github.com/MK-ORGANIZATION-1/AGENTS-COLLECTION), split into 20 category plugins (`agents-*` and `skills-*`) that install **disabled** so you only pay context cost for the categories you enable (enabling all 20 adds ~76,000 tokens per session).

<details>
<summary>View all 20 vendored plugins, install commands, and re-vendoring instructions</summary>

| Plugin | Holds | Always-on cost |
|---|---|---|
| `agents-engineering` | 25 agents — architects, AI/data, DevOps, mobile, security, single-purpose coding agents | ~4,592 |
| `agents-testing` | 14 agents — API testing, accessibility, benchmarking, test writing/fixing | ~4,616 |
| `agents-support-ops` | 15 agents — support, analytics, exec reporting, infra, compliance | ~3,865 |
| `agents-design` | 13 agents — brand, UI/UX, UX research, visual storytelling | ~3,721 |
| `agents-project-management` | 10 agents — experiment tracking, shepherding, studio ops, orchestrator | ~3,356 |
| `agents-marketing` | 18 agents — content, growth, ASO, channel specialists | ~2,439 |
| `agents-product` | 7 agents — sprint prioritization, feedback synthesis, trend research | ~2,172 |
| `agents-specialized` | 4 agents — agentic identity, cultural intelligence, devrel | ~521 |
| `agents-xr-spatial` | 5 agents — XR interfaces, visionOS, macOS Metal | ~240 |
| `skills-azure-m365` | 69 skills — Azure SDKs (.NET, Java, Python, TS, Rust) + M365 | ~10,629 |
| `skills-data-ai` | 72 skills — data engineering, databases, RAG, LLM evals, prompting | ~6,078 |
| `skills-devex` | 77 skills — git/PR workflows, TDD, debugging, refactoring, review | ~5,732 |
| `skills-integrations` | 57 skills — Slack, Jira, Notion, Salesforce, Stripe, Zapier | ~5,326 |
| `skills-cloud-infra` | 47 skills — AWS, GCP, Kubernetes, Terraform, Helm, Docker | ~4,521 |
| `skills-languages` | 43 skills — per-language depth skills and frameworks | ~4,231 |
| `skills-business` | 40 skills — SEO, pricing, launch, startup analysis, product | ~4,176 |
| `skills-security` | 38 skills — pentesting, web vulns, threat modeling, SAST, secrets | ~3,886 |
| `skills-web-frontend` | 33 skills — React, Next.js, Angular, design systems, a11y | ~3,415 |
| `skills-misc` | 11 skills — general utilities | ~1,111 |
| `skills-content-docs` | 12 skills — docs, wikis, tutorials, Mermaid, publishing | ~1,109 |

Install and enable only the groups you need:

```bash
claude plugin install agents-engineering@claude-skills --scope user
claude plugin enable agents-engineering@claude-skills
claude plugin disable agents-engineering@claude-skills   # disable anytime
```

To re-vendor upstream without touching `devopsoscar`, `core-agents`, or `harness`:

```bash
git clone --depth 1 https://github.com/MK-ORGANIZATION-1/AGENTS-COLLECTION.git /tmp/collection
node scripts/vendor-collection.mjs /tmp/collection
```

</details>

<details>
<summary>Upgrading from the old <code>agent-workflow-skills</code> marketplace layout</summary>

Earlier versions published separate `ship` and `design-mockup` plugins under marketplace `agent-workflow-skills`. Remove the old install before installing from `claude-skills`:

```bash
claude plugin uninstall ship@agent-workflow-skills
claude plugin uninstall design-mockup@agent-workflow-skills
claude plugin marketplace remove agent-workflow-skills
claude plugin marketplace add sharepointoscar/agent-workflow-skills
claude plugin install devopsoscar@claude-skills --scope user
```

</details>

---

## License

MIT for `devopsoscar`, `core-agents`, `harness`, and `scripts/`. Vendored `agents-*` and `skills-*` plugins remain under their upstream terms; see [NOTICE](NOTICE).
