# Agent Workflow Skills

Project-agnostic workflow skills and curated engineering agents for **[Claude Code](https://code.claude.com)** and **Google Antigravity (`agy`)** — maintained in one GitHub repository so both tools stay in sync without hand-copied files drifting across machines.

[![Agent Workflow Skills intro walkthrough](docs/media/agent-workflow-skills-intro.gif)](https://sharepointoscar.github.io/agent-workflow-skills/video/intro.html)

> **52-second walkthrough:** [Open the live interactive walkthrough](https://sharepointoscar.github.io/agent-workflow-skills/video/intro.html) (`Space` to pause, `←`/`→` to jump scenes) or [download the 1080p MP4](docs/media/agent-workflow-skills-intro.mp4). Re-render anytime with `node docs/video/render.mjs`.

What ships first-party:
- **3 workflow skills (`devopsoscar`):** take a change from idea to released-and-verified (`ship`), settle UI visually before coding (`design-mockup`), and turn static architecture diagrams into narrated step-through animations (`diagram-animator`).
- **10 core agents (`core-agents`):** lean, stack-agnostic engineering, security, documentation, QA, and read-only review personas with explicit tool boundaries.
- **Deterministic governance harness (`harness`) & automated tests:** hooks, loop breakers, prompt brief/eval checks, context budgets, and a zero-dependency test suite — jump to [Running the Automated Test Suite](#running-the-automated-test-suite).

Everything is **project-agnostic** — it reads the conventions of whatever repo you're in (test commands, deploy pipeline, release rules, design tokens) rather than assuming a stack.

Alongside the first-party plugins, this marketplace also carries a large [vendored collection](#the-vendored-collection) — 111 agents and 499 skills gathered from the wider community, grouped so you can install a category at a time.

> **Upgrading from an earlier install?** The marketplace and plugin layout changed — see
> [Upgrading](#upgrading-from-the-old-layout) before running anything.

## What's in here

First-party customizations ship as two small, vendor-safe plugins in the `claude-skills` marketplace:

- **`devopsoscar`** — three workflow skills (`ship`, `design-mockup`, `diagram-animator`).
- **`core-agents`** — ten lean, stack-agnostic engineering, security, docs, QA, and code-review agents with explicit read-only vs. write tool boundaries (see [plugins/core-agents/README.md](plugins/core-agents/README.md)).

### `devopsoscar` skills

| Skill | Invoke | What it does | Requires |
|---|---|---|---|
| **ship** | `/devopsoscar:ship` | Runs the whole lifecycle — discover, scope, issue, branch, TDD, PR, merge, migrate, release, verify — stopping at five consequential gates for your approval. | nothing |
| **design-mockup** | `/devopsoscar:design-mockup` | Generates on-brand UI mockups from your project's real design tokens, looks at every screenshot to check brand fidelity, and presents a review gallery before implementation. | [Stitch](https://stitch.withgoogle.com) MCP server |
| **diagram-animator** | `/devopsoscar:diagram-animator` | Turns an architecture or flow diagram into a self-contained animated walkthrough — each step draws its arrow, highlights the components involved, dims the rest, and narrates the mechanism. Exports GIF, MP4, MOV, and stills. | `ffmpeg` for video export |

You rarely type the slash command. All three trigger from what you ask for — "ship this fix", "mock
up the settings screen", "animate this diagram" — and the explicit form is there for when you want to
force it.

### ship

A single `/devopsoscar:ship` that auto-detects where the work already is and continues from there.
The value isn't the happy path — it's the failure modes baked in as guardrails:

- **Merged ≠ shipped.** For a versioned distributable (desktop app, CLI, library), merging ships
  nothing; users stay on the old version until a tagged release goes out and the distribution channel
  actually resolves it.
- **A built draft is not a released one.** Publishing, not building, is what reaches users.
- **A broken deploy hides a pending migration.** Un-run migrations pile up invisibly while deploys
  fail — then the merge that *fixes* the pipeline is what takes production down, blaming the wrong
  change.
- **Never hand-author DDL.** Schema changes go through the project's own tool, previewed first, and
  abort on any drop or type change.
- **Get the migration tool to the database**, not the database to your laptop — and verify a tunnel is
  even possible before assuming it.

It stops for you at five points: scope-lock, pre-PR, pre-merge, pre-release, and any production
migration. Between those it runs on its own.

### design-mockup

Mockup-first: decide and approve the design visually before implementation. It finds your project's
actual design source of truth (a style guide, design tokens, a Tailwind/theme config, a live design
system page), extracts the real hex values rather than inventing a brand, generates one screen to
verify, then batches the rest. Every screenshot is downloaded and actually viewed — a wrong-looking
screen is something no test suite can catch.

### diagram-animator

![diagram-animator demo](docs/media/diagram-animator-demo.gif)

Static architecture diagrams show *what exists*. They're bad at showing *what happens*, because every
arrow is drawn at once and the reader has no idea where to start. This turns one into a sequenced
walkthrough: step by step, the relevant arrow draws itself, the components involved light up,
everything else recedes to 10% opacity, and a caption explains the mechanism.

Output is a single self-contained HTML file — no build step for the viewer, no external requests,
works offline, survives being emailed. It takes SVG directly, Mermaid and Graphviz via a render step,
and falls back to a spotlight overlay for raster diagrams.

The animation is modelled as a pure function of a timeline position, which is what makes deterministic
frame export possible: GIF for Slack and READMEs, MP4 for decks, MOV for QuickTime and Keynote,
ProRes for anything that gets re-edited, and per-step PNGs for slides.

The per-diagram work is grouping the SVG into layers and writing the captions. The engine is written
once and reused, so the second diagram is much cheaper than the first.

## Install (Claude Code, Antigravity, or Both)

Use whichever tool you work in — or both side by side from this same repo.

**Prerequisites:** [Claude Code](https://code.claude.com) and/or **Antigravity (`agy`)** plus Node.js 18+ (for the Antigravity sync script). `ship`, `core-agents`, and `diagram-animator` HTML/PNG output need nothing else. `diagram-animator` video export wants `ffmpeg` on `PATH`, and `design-mockup` requires the Stitch MCP server (see below).

### Option A: Claude Code

Register the marketplace once, then install whichever first-party plugin(s) you want. From inside a Claude Code session:

```
/plugin marketplace add sharepointoscar/agent-workflow-skills
/plugin install devopsoscar@claude-skills --scope user
/plugin install core-agents@claude-skills --scope user
```

Or from your terminal:

```bash
claude plugin marketplace add sharepointoscar/agent-workflow-skills
claude plugin install devopsoscar@claude-skills --scope user
claude plugin install core-agents@claude-skills --scope user
```

`--scope user` makes the plugins available in every project on that machine. Drop it to install for
the current project only.

The marketplace is named `claude-skills`; the repo it lives in is `agent-workflow-skills`. You add the
marketplace by *repo*, and install from it by *marketplace name* — hence the two different names in
those two commands.

### Option B: Google Antigravity (`agy`)

Clone this repo (or `git pull` an existing checkout) and run the zero-dependency sync script:

```bash
git clone https://github.com/sharepointoscar/agent-workflow-skills.git
cd agent-workflow-skills
node scripts/sync-antigravity.mjs
```

What this sets up safely (without touching `~/.claude/`):
- **10 native subagents** in `~/.gemini/config/plugins/core-agents/agents/` (usable via `/agents` and `invoke_subagent`, with read-only tool enforcement preserved).
- **1 `/swarm` roster skill** (`core-agents-swarm`) so `/swarm` coordinators automatically know your 10 roles and boundaries.
- **Deterministic governance harness** in `~/.gemini/config/plugins/harness/` (`hooks.json`, 4 MCP servers: `harness-state`/`check`/`graph`/`lessons`, and 4 command skills pointing directly to this repo—pass `--skip-harness` to omit).
- **Zero-copy skills link** in `~/.gemini/config/skills.json` pointing straight at `plugins/devopsoscar/skills`.

Pass `--dry-run` to preview before writing. To remove later, delete `~/.gemini/config/plugins/core-agents/` and/or `~/.gemini/config/plugins/harness/`.

### Setting up Stitch (design-mockup only)

`design-mockup` drives [Stitch](https://stitch.withgoogle.com), Google's design-to-code tool, over
MCP. Get an API key from your Stitch account, then register the server:

```bash
claude mcp add --transport http stitch https://stitch.googleapis.com/mcp \
  --header "X-Goog-Api-Key: YOUR_STITCH_API_KEY"
```

Add `--scope user` to make it available in every project on that machine.

Verify it connected:

```bash
claude mcp list
```

`stitch` should appear as connected. Without it, the `design-mockup` skill still installs but cannot
generate anything — the `mcp__stitch__*` tools it depends on won't exist.

### Verify it worked

```bash
claude plugin list
```

`devopsoscar` should appear as `enabled` at `user` scope. Start a new session and type
`/devopsoscar:` — all three skills should offer themselves.

### Update

```bash
claude plugin marketplace update claude-skills
```

Auto-update is off by default for third-party marketplaces. Turn it on per machine under `/plugin` →
Marketplaces if you'd rather not update by hand.

### Uninstall

```bash
claude plugin uninstall devopsoscar@claude-skills
```

## Running the Automated Test Suite

You do **not** need `npm install`, API keys, Docker, or a live Claude/Antigravity session to test this repository. Every test runs against isolated temporary sandboxes and never reads or writes your real `~/.claude` or `~/.gemini` directories.

**Prerequisites:** [Node.js 22+](https://nodejs.org/) and `git` on your `PATH`.

### Step 1 — Clone the repository

```bash
git clone https://github.com/sharepointoscar/agent-workflow-skills.git
cd agent-workflow-skills
```

### Step 2 — Run the fast verification check (~16 seconds)

```bash
node scripts/test-harness.mjs --tier fast
```

A healthy run ends with a summary line like:

```text
Summary: 15/15 suites passed (65/65 test cases) in 16.5s.
```

### Step 3 — Choose deeper checks as needed

| Goal | Command | Typical time |
|---|---|---|
| Fast daily check (harness layers, parity, wiring, `core-agents`) | `node scripts/test-harness.mjs --tier fast` | ~16s |
| Fast check + validate Claude Code plugin manifests *(requires `claude` CLI)* | `node scripts/test-harness.mjs --tier fast --validate-claude` | ~18s |
| Verify Claude Code & Antigravity enforce identical hook decisions | `node scripts/test-harness.mjs --tier parity` | ~5s |
| Test one specific layer (`prompt`, `context`, `loop`, `gates`, `graph`, `core-agents`, …) | `node scripts/test-harness.mjs --tier layer context` | ~1–10s |
| Run the test runner's own self-tests | `node --test scripts/test-harness-runner.test.mjs` | ~5s |
| Run the full 120+ file regression suite locally | `node scripts/test-harness.mjs --tier full --concurrency 4` | ~3–5m |

Every pull request and push to `main` runs both the fast/parity gates and a 4-shard full regression matrix automatically in GitHub Actions (`.github/workflows/ci.yml`). See [docs/testing.md](docs/testing.md) for all layer names, JSON output (`--json`), sharding (`--shard 1/4`), and how to add new parity tests.

## The vendored collection

Separately from the three skills above, this marketplace carries **111 agents and 499 skills**
collected by [MK-ORGANIZATION-1/AGENTS-COLLECTION](https://github.com/MK-ORGANIZATION-1/AGENTS-COLLECTION),
which is itself an aggregation of around fifteen community sources. They live here so they can be
versioned and edited rather than copied loose into `~/.claude/`, where nothing tracks them and every
edit is lost on the next re-copy. See [NOTICE](NOTICE) for provenance — that upstream repo publishes
no licence, and the MIT licence here does not extend to it.

The engineering, testing and design agents carry `effort: xhigh`, written by
`scripts/vendor-collection.mjs`. Change it there, not in a copy under `~/.claude/agents`.

**Read this before installing all of them.** Enabling every group at once adds roughly **76,000
tokens to every session, in every project**, because each agent and skill puts its name and
description in context whether or not the task is related. That is the whole reason they are twenty
plugins instead of one: enable the two or three you actually use.

| Plugin | Holds | Always-on cost |
|---|---|---|
| `agents-engineering` | 25 agents — backend/frontend architects, AI and data engineers, DevOps, mobile, prototyping, security, and single-purpose architecture/codegen/CI/docs/repo-scan agents | ~4,592 |
| `agents-testing` | 14 agents — API testing, accessibility auditing, benchmarking, test writing and fixing, results analysis, tool evaluation | ~4,616 |
| `agents-support-ops` | 15 agents — support response, analytics and exec reporting, finance, infrastructure, legal and compliance, data extraction | ~3,865 |
| `agents-design` | 13 agents — brand, UI and UX design, UX research, visual storytelling, image prompting, inclusive visuals | ~3,721 |
| `agents-project-management` | 10 agents — experiment tracking, shepherding, studio ops and production, shipping, an orchestrator | ~3,356 |
| `agents-marketing` | 18 agents — content, growth, ASO, and per-channel specialists including WeChat, Xiaohongshu and Zhihu | ~2,439 |
| `agents-product` | 7 agents — sprint prioritisation, feedback synthesis, trend research, behavioural nudges | ~2,172 |
| `agents-specialized` | 4 agents — agentic identity and trust, cultural intelligence, developer advocacy, a joker | ~521 |
| `agents-xr-spatial` | 5 agents — XR interfaces and cockpits, immersive dev, visionOS, macOS Metal | ~240 |
| `skills-azure-m365` | 69 skills — the Azure SDKs across .NET, Java, Python, TypeScript and Rust, plus M365 agents | ~10,629 |
| `skills-data-ai` | 72 skills — data engineering, databases, RAG and embeddings, LLM patterns and evaluation, prompting, agent memory | ~6,078 |
| `skills-devex` | 77 skills — git and PR workflows, TDD, debugging, refactoring, code review, planning, worktrees | ~5,732 |
| `skills-integrations` | 57 skills — Slack, Jira, Notion, Salesforce, Stripe, Zapier and the rest of the automation set | ~5,326 |
| `skills-cloud-infra` | 47 skills — AWS and GCP, Kubernetes, Terraform, Helm, Docker, observability, deployment, incident response | ~4,521 |
| `skills-languages` | 43 skills — the per-language depth skills and their frameworks | ~4,231 |
| `skills-business` | 40 skills — SEO, paid ads, pricing, launch, startup analysis, product, HR, support | ~4,176 |
| `skills-security` | 38 skills — penetration testing, web vulnerability classes, threat modelling, SAST, secrets, forensics | ~3,886 |
| `skills-web-frontend` | 33 skills — React, Next.js, Angular, design systems, accessibility, web performance | ~3,415 |
| `skills-misc` | 11 skills — the ones that fit nowhere cleanly | ~1,111 |
| `skills-content-docs` | 12 skills — documentation, wikis, tutorials, Mermaid, Office formats, publishing | ~1,109 |

Install a group, then enable it — they install **disabled** on purpose, so nothing lands in your
context until you say so:

```bash
claude plugin install agents-engineering@claude-skills --scope user
claude plugin enable agents-engineering@claude-skills
```

Turning one back off costs nothing and keeps it installed:

```bash
claude plugin disable agents-engineering@claude-skills
```

Agents from these plugins are namespaced, so they are dispatched as
`agents-engineering:backend-architect`, and skills as `/skills-devex:systematic-debugging`.

### Two things that look wrong and aren't

**33 of the agents are the same role twice** — `brand-guardian` and `design-brand-guardian`,
`ai-engineer` and `engineering-ai-engineer`. Upstream merged two collections that both cover the
ground, and the two takes are genuinely different documents written to different templates. Both are
kept, under distinct names, in the same plugin. Neither is obviously the better one, so picking for
you would have been a guess.

**18 upstream files are not here at all.** The phase playbooks, scenario runbooks, handoff templates
and the NEXUS strategy document are prose about how to run a multi-agent pipeline — they are not
agents and cannot be installed as any. They stayed upstream.

### Re-vendoring

`scripts/vendor-collection.mjs` regenerates every `agents-*` and `skills-*` plugin from a checkout of
upstream, and is the complete record of what was changed on the way in. It never touches
`plugins/devopsoscar` or `plugins/core-agents`.

```bash
git clone --depth 1 https://github.com/MK-ORGANIZATION-1/AGENTS-COLLECTION.git /tmp/collection
node scripts/vendor-collection.mjs /tmp/collection
```

It fails loudly rather than dropping anything: an agent matching no category, or two skill
directories colliding when lowercased, stops the run.

Edits you make by hand inside a generated plugin are overwritten by the next run. To keep a change,
put it in the script — or move the file into `plugins/devopsoscar`, which the script leaves alone.

## The harness plugin

`harness` is neither skills nor agents: it is hooks. A standing rule written in `CLAUDE.md` holds
for as long as the model remembers it. The harness moves such rules into the system around the
model, where Claude Code runs them whether or not anyone remembers. It is built one piece at a time,
and the first piece is the **change receipt**.

```bash
claude plugin install harness@claude-skills --scope user
```

To try it from a checkout without installing anything, start Claude Code with
`claude --plugin-dir plugins/harness`.

It needs `git`, and `node` on `PATH` in the shell Claude Code is started from (developed and tested
on Node 22); a locked harness runs the copy of Node.js it was locked with instead. The `gh` CLI is
optional: it prints an issue's title beside its number, and posts a receipt when you ask for that.

### Locking the harness

Installed as above, the harness lives in folders your own account owns: an agent running as you can
run `claude plugin disable harness@claude-skills` or edit the plugin's code, and every gate, rule
and receipt goes with it. Locked, it cannot. The plugin, the Node.js that runs it, and the setting
that keeps it switched on are then owned by root, and changing any of them takes `sudo`.

Locking puts three things in place:

| What | macOS | Linux |
|---|---|---|
| The plugin, in a marketplace of its own (`harness-managed`) | `/Library/Application Support/ClaudeCode/harness-marketplace/` | `/opt/claude-harness-marketplace/` |
| The Node.js that runs it, from nodejs.org | `plugins/harness/runtime/node` in that folder | the same |
| The setting that keeps it on, a drop-in managed setting | `/Library/Application Support/ClaudeCode/managed-settings.d/50-harness.json` | `/etc/claude-code/managed-settings.d/50-harness.json` |

Claude Code applies managed settings over every file of yours: "Nothing in your own settings files
or `--settings` overrides a managed key", and "Plugins force-enabled by managed settings can't be
disabled this way" (Claude Code's settings pages). A `disableAllHooks` in your own settings leaves
running "hooks from plugins force-enabled in managed `enabledPlugins`". Every hook, tool server and
command of the plugin is started as `/bin/sh <plugin>/runtime/run <script>`, and `runtime/run`
starts the `runtime/node` beside it, so no `node` your account can write, or put first on `PATH`,
runs a hook. A checkout started with `--plugin-dir` has no `runtime/node`, and the `node` on `PATH`
runs it. Windows and WSL have no lock: on Windows the harness cannot tell who owns a file, and on
WSL Claude Code's documentation says `/etc/claude-code` "is user-writable".

Every session tells you when the harness is not locked, in one line that names the first path an
agent could change, such as:

```text
The harness is not locked: its code in <checkout>/plugins/harness can be changed without sudo, because <checkout>/plugins/harness is owned by uid <your uid>, not by root. Until it is locked, an agent running as you can switch the harness off or change it; "Locking the harness" in the README gives the sudo commands that lock it.
```

A locked harness says nothing. The line names the code first (a link on the path Claude Code started
the hook through, then the folder the running hook was loaded from, everything in it, and every
folder above it), then the Node.js that runs it, then the drop-in: a missing drop-in, one your
account could change, or one that does not set `"enabledPlugins": {"harness@harness-managed": true}`.
Because it checks the folder the hook was loaded from, a copy of the plugin Claude Code runs from
anywhere else is named too, and so is a plugin Claude Code reaches through a link, which whoever can
write the link's folder can point at another harness.

**To lock it.** Run these yourself, in a terminal, and never hand them to an agent. Root takes the
plugin from GitHub and Node.js from nodejs.org, never from a checkout or a Node.js of yours, since
an agent running as you can change either:

- `COMMIT` is the full 40-character hash of the `main` commit you approved. Read `COMMIT` on GitHub
  yourself, not from a terminal, a file or the output of anything an agent can write to. The clone
  is checked out at that commit, and the plugin is copied only when the clone is at exactly that
  hash and the commit holds `plugins/harness`: a short hash, a branch name or a commit from before
  the harness copies nothing.
- `NODE` is the Node.js release the harness runs on, and `ARCH` this machine's, worked out from
  `uname`. The archive is checked against its line in that release's `SHASUMS256.txt`, and only its
  `bin/node` is taken out, and only when it matches.
- Git and curl run with an empty environment (`env -i`), Git without the system's Git settings or
  yours, and curl without a `.curlrc` (`-q`), so no proxy, setting or credential of yours changes
  what they fetch. The repository is public, so none is needed.
- The source folder sits beside the marketplace, in a folder only root can write, so nothing can be
  put in its place between its removal and the clone. It is removed at the end.

As under "Changing a gate", every program after `sudo` is the system's own, by its full path. No
command run as root follows a link: the copy keeps a link as a link (`cp -RP`), owners and modes are
set through `find`, which follows none, on folders and regular files only, `runtime/node` is
removed before Node.js is extracted, and the extracted file is root's from the start
(`--no-same-owner`). The session-start check names any link the copy brought along.

```bash
claude plugin uninstall harness@claude-skills --scope user   # only if you installed it as above
COMMIT=""   # the full 40-character hash of the main commit you approved, as you read it on GitHub
NODE=v22.22.0   # the Node.js release the harness runs on
ROOT="/Library/Application Support/ClaudeCode/harness-marketplace"   # Linux: /opt/claude-harness-marketplace
SRC="/Library/Application Support/ClaudeCode/harness-source"   # Linux: /opt/claude-harness-source
SETTINGS="/Library/Application Support/ClaudeCode/managed-settings.d"   # Linux: /etc/claude-code/managed-settings.d
case "$(/usr/bin/uname -sm)" in "Darwin arm64") ARCH=darwin-arm64 ;; "Darwin x86_64") ARCH=darwin-x64 ;; "Linux x86_64") ARCH=linux-x64 ;; "Linux aarch64") ARCH=linux-arm64 ;; *) ARCH=unknown ;; esac   # Linux: /bin/uname
sudo /usr/bin/install -d -o 0 -g 0 -m 755 "${SRC%/*}" "$ROOT" "$ROOT/.claude-plugin" "$ROOT/plugins" "$SETTINGS"
sudo /bin/rm -Rf "$SRC"
sudo /usr/bin/install -d -o 0 -g 0 -m 755 "$SRC"
sudo /usr/bin/env -i PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null /usr/bin/git clone --quiet --no-checkout https://github.com/sharepointoscar/agent-workflow-skills.git "$SRC/code"
sudo /usr/bin/env -i PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null /usr/bin/git -C "$SRC/code" checkout --quiet --detach "$COMMIT"
if [ "$(sudo /usr/bin/env -i PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null /usr/bin/git -C "$SRC/code" rev-parse HEAD)" != "$COMMIT" ]; then echo "STOP: the clone is not at $COMMIT, so the plugin was not copied"; elif [ -d "$SRC/code/plugins/harness" ]; then sudo /bin/rm -Rf "$ROOT/plugins/harness" && sudo /bin/cp -RP "$SRC/code/plugins/harness" "$ROOT/plugins/"; else echo "STOP: $COMMIT has no plugins/harness, so the plugin was not copied"; fi
sudo /usr/bin/tee "$ROOT/.claude-plugin/marketplace.json" >/dev/null <<'EOF'
{ "name": "harness-managed", "owner": { "name": "root" }, "description": "The harness plugin, installed by root so that an agent cannot switch it off.", "plugins": [ { "name": "harness", "source": "./plugins/harness" } ] }
EOF
sudo /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/curl -q -fsSL -o "$SRC/SHASUMS256.txt" "https://nodejs.org/dist/$NODE/SHASUMS256.txt"
sudo /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/curl -q -fsSL -o "$SRC/node-$NODE-$ARCH.tar.gz" "https://nodejs.org/dist/$NODE/node-$NODE-$ARCH.tar.gz"
sudo /bin/rm -f "$ROOT/plugins/harness/runtime/node"
/usr/bin/awk -v f="node-$NODE-$ARCH.tar.gz" -v d="$SRC" '$2 == f { print $1 "  " d "/" $2 }' "$SRC/SHASUMS256.txt" | /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/shasum -a 256 -c - && sudo /usr/bin/tar -xzf "$SRC/node-$NODE-$ARCH.tar.gz" --no-same-owner --strip-components=2 -C "$ROOT/plugins/harness/runtime" "node-$NODE-$ARCH/bin/node"   # Linux: /usr/bin/sha256sum -c -, and /bin/tar
sudo /usr/bin/find "$ROOT" -type d -exec /usr/sbin/chown 0:0 {} + -exec /bin/chmod 755 {} +   # Linux: /bin/chown
sudo /usr/bin/find "$ROOT" -type f -exec /usr/sbin/chown 0:0 {} + -exec /bin/chmod 644 {} +   # Linux: /bin/chown
sudo /usr/bin/find "$ROOT/plugins/harness/runtime" -type f \( -name run -o -name node \) -exec /bin/chmod 755 {} +
"$ROOT/plugins/harness/runtime/node" --version
sudo /bin/rm -Rf "$SRC"
```

A clone that is not at `COMMIT`, or a `COMMIT` with no `plugins/harness`, prints `STOP` and copies
nothing, so the version line finds no Node.js to run. An archive that does not match its line
prints `FAILED`, one with no line prints that no checksum line was found, and either way no Node.js
is put in place. The line that checks the archive must print `OK`, and the version line the Node.js
version (`v22…`). Do not go on until both do: without the plugin the drop-in below switches on
nothing, and the gates hook is registered to fail closed, so once the drop-in is in place a
`runtime/node` that cannot start refuses every Bash command and every file write. Then write the
drop-in, which switches the harness on:

```bash
sudo /usr/bin/tee "$SETTINGS/50-harness.json" >/dev/null <<EOF
{ "extraKnownMarketplaces": { "harness-managed": { "source": { "source": "directory", "path": "$ROOT" } } }, "enabledPlugins": { "harness@harness-managed": true } }
EOF
sudo /usr/sbin/chown 0:0 "$SETTINGS/50-harness.json" && sudo /bin/chmod 644 "$SETTINGS/50-harness.json"   # Linux: /bin/chown
```

The heredoc is unquoted on purpose, so `$ROOT` is written as the folder it names. Start a new
session: it opens with no "The harness is not locked" line. Then check where Claude Code reads the
plugin from:

```bash
claude plugin list --json | /usr/bin/grep -A 9 '"harness@harness-managed"'
```

The entry shows `"scope": "managed"`, and the folder it reads the plugin from is under `$ROOT`. If
it shows a path under `~/.claude`, stop: Claude Code is running a copy your account can write.
Remove the lock as below, and do not rely on it until that is solved.

**To update it**, close every session, read the hash of the newly approved `main` commit on GitHub
yourself, and run these with `ROOT`, `SRC` and `SETTINGS` set as above. To move to another Node.js
release, set `NODE` to it, as nodejs.org/dist names it (`v22.…`); its archive is checked against
that release's own `SHASUMS256.txt`. The old plugin folder is removed only once the clone is at
`COMMIT` and holds `plugins/harness`, so a refused update leaves the plugin that was there, and a
new one leaves behind no file the commit no longer has. The same `STOP`, `OK` and version lines
apply. Then start a new session and run the `claude plugin list --json` check again.

```bash
COMMIT=""   # the full 40-character hash of the main commit you approved, as you read it on GitHub
NODE=v22.22.0   # the Node.js release the harness runs on
case "$(/usr/bin/uname -sm)" in "Darwin arm64") ARCH=darwin-arm64 ;; "Darwin x86_64") ARCH=darwin-x64 ;; "Linux x86_64") ARCH=linux-x64 ;; "Linux aarch64") ARCH=linux-arm64 ;; *) ARCH=unknown ;; esac   # Linux: /bin/uname
sudo /bin/rm -Rf "$SRC"
sudo /usr/bin/install -d -o 0 -g 0 -m 755 "$SRC"
sudo /usr/bin/env -i PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null /usr/bin/git clone --quiet --no-checkout https://github.com/sharepointoscar/agent-workflow-skills.git "$SRC/code"
sudo /usr/bin/env -i PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null /usr/bin/git -C "$SRC/code" checkout --quiet --detach "$COMMIT"
if [ "$(sudo /usr/bin/env -i PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null /usr/bin/git -C "$SRC/code" rev-parse HEAD)" != "$COMMIT" ]; then echo "STOP: the clone is not at $COMMIT, so the plugin was not copied"; elif [ -d "$SRC/code/plugins/harness" ]; then sudo /bin/rm -Rf "$ROOT/plugins/harness" && sudo /bin/cp -RP "$SRC/code/plugins/harness" "$ROOT/plugins/"; else echo "STOP: $COMMIT has no plugins/harness, so the plugin was not copied"; fi
sudo /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/curl -q -fsSL -o "$SRC/SHASUMS256.txt" "https://nodejs.org/dist/$NODE/SHASUMS256.txt"
sudo /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/curl -q -fsSL -o "$SRC/node-$NODE-$ARCH.tar.gz" "https://nodejs.org/dist/$NODE/node-$NODE-$ARCH.tar.gz"
sudo /bin/rm -f "$ROOT/plugins/harness/runtime/node"
/usr/bin/awk -v f="node-$NODE-$ARCH.tar.gz" -v d="$SRC" '$2 == f { print $1 "  " d "/" $2 }' "$SRC/SHASUMS256.txt" | /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/shasum -a 256 -c - && sudo /usr/bin/tar -xzf "$SRC/node-$NODE-$ARCH.tar.gz" --no-same-owner --strip-components=2 -C "$ROOT/plugins/harness/runtime" "node-$NODE-$ARCH/bin/node"   # Linux: /usr/bin/sha256sum -c -, and /bin/tar
sudo /usr/bin/find "$ROOT" -type d -exec /usr/sbin/chown 0:0 {} + -exec /bin/chmod 755 {} +   # Linux: /bin/chown
sudo /usr/bin/find "$ROOT" -type f -exec /usr/sbin/chown 0:0 {} + -exec /bin/chmod 644 {} +   # Linux: /bin/chown
sudo /usr/bin/find "$ROOT/plugins/harness/runtime" -type f \( -name run -o -name node \) -exec /bin/chmod 755 {} +
"$ROOT/plugins/harness/runtime/node" --version
sudo /bin/rm -Rf "$SRC"
```

**To remove it**, take the drop-in away first, then the folder. In the other order, the drop-in
would switch on a plugin that is no longer there.

```bash
sudo /bin/rm "$SETTINGS/50-harness.json"
sudo /bin/rm -R "$ROOT"
```

What the lock cannot stop:

- A session started with `--bare` or `--safe-mode`. `--bare` skips "hooks (those defined in
  settings and by installed plugins …)", as `claude --help` puts it. In safe mode, which
  `CLAUDE_CODE_SAFE_MODE` set to `1` starts too, managed settings still apply, but Claude Code's
  environment-variable page says "managed plugins, managed skills, managed CLAUDE.md, and
  policy-configured MCP servers do not" load, so the drop-in does not keep the harness on there;
  "Directly spawned child processes inherit the variable". Keeping an agent from starting such a
  session is #22 · An agent cannot start a Claude session without the harness: every Claude
  session an agent starts is under the harness.
- Managed settings your organization delivers from claude.ai or through MDM. Claude Code then uses
  that source and, unless it sets `"managedSourcesBehavior": "merge"`, skips the files in the
  managed settings folder, the drop-in with them. The `claude plugin list --json` check above shows
  whether the drop-in is in force.
- An account that runs `sudo` without a password, and a session that runs as root: either can
  change root's files. A session that runs as root is told the harness is not locked.
- A `COMMIT` an agent chose. The steps check that the clone is at exactly the hash you give, not
  that it is the commit you approved, so read `COMMIT` on GitHub yourself, not from a terminal, a
  file or the output of anything an agent can write to.

### The change receipt

Every time a session or a subagent stops, a hook writes down how the work on the current task was
produced. Nothing is asked of the model: the receipt is built from the transcripts Claude Code
already keeps. There is one file per task, rewritten on every stop, so stopping again updates it
and never adds a second one:

```
~/.claude/harness/receipts/<host>/<owner>/<repo>/<task>.json
```

`<host>/<owner>/<repo>` is the repository as its `origin` remote names it: the host it is on
(`github.com`, or a GitHub Enterprise host), then its owner and its name. So every worktree of one
repository files into the same place, and neither two repositories of the same name under two
owners nor one owner and name on two hosts ever share a file. The remote is only read, never
fetched. The host is the name alone, in lower case: a user name, a token or a port in the remote is
never part of it and is never written anywhere. The owner and the name are filed in lower case too,
since GitHub treats `Acme/Shop` and `acme/shop` as one repository: however a remote or a
`HARNESS-TASK` line spells them, they are one task and one file. A folder made in mixed case before
names were folded is still the repository's: it is read and added to, and nothing is filed beside
it (`taskFolder()` in `plugins/harness/lib/receipt-place.mjs`). On a disk that tells letter case
apart, a mixed-case folder and a lower-case one can both be there: a task is then read from the
folder that holds its file, so one filed before is still found, and a new task goes to the
lower-case folder. Where both hold a file of the same task, the lower-case one is read and the
other is left as it is: the two are not merged, and nothing says the second is there. The state of
a task is filed the same way. A repository with no remote has no host and no
owner and keeps one folder, named for the folder that holds its git directory, spelled as that
folder is: `receipts/<repo>/<task>.json`.

The task is the issue the branch is named for. The issue number is the run of digits right after a
work prefix: `build/`, `chore/`, `ci/`, `docs/`, `feat/`, `fix/`, `perf/`, `refactor/`, `revert/`,
`style/`, `test/` or `wt/` (the branch of a worktree). Digits anywhere else are not an issue number.
The list is `WORK_PREFIXES` in `plugins/harness/lib/task.mjs`; to let another prefix name an issue,
add it there.

A branch may be named for a feature number instead: a capital `F` and digits, in the same place.
It is filed under that number, as a feature and not as an issue. The receipt's `issue` is null and
its `feature` is the number, the summary says it is a feature number, nothing about it is asked of
GitHub, and there is no issue to post it to.

| Branch | Filed as |
|---|---|
| `feat/7-receipt`, `fix/7`, `docs/7_notes`, `wt/7-fix` | `7.json` |
| `fix/121-backup-off-compose` | `121.json` |
| `feat/F013-openapi-spec`, `fix/F013-typo` | `F013.json` — a feature number, not an issue |
| `chore/tidy-docs` | `chore%2Ftidy-docs.json` — no issue, so it is filed under the branch name |
| `release/2026-11`, `team/12/tidy-up`, `42-broken-total` | under the branch name — the digits do not follow a work prefix, so a date or a team number is never taken for an issue |
| `gsd/phase-3-auth`, `feat/FND-web-stack`, `feat/f013-x` | under the branch name — `phase-3`, `FND` and a lower-case `f013` are neither an issue number nor a feature number |
| a detached HEAD | the task the checkout is filed under, when it has a record (below); otherwise not filed, unless a `HARNESS-TASK` line names the task |
| a branch name too long to be a file name | the first 182 characters of its encoded name, then `%%` and a hash of the whole name |

**Naming the task in the prompt.** A directory does not always say which task the work is for: a
subagent's transcript carries the directory and branch of the session that sent it, even when it
works in another repository by absolute path. So the first line of a brief, or of a session's first
prompt, can name the task:

```
HARNESS-TASK <owner>/<repo>#<issue>
HARNESS-TASK <owner>/<repo>@<branch>
HARNESS-TASK <repo>#<issue>
HARNESS-TASK <host>/<owner>/<repo>#<issue>
```

The first files the work under that issue of that repository. The second is for work with no issue:
it is filed as that branch is. The third is a repository with no remote, named by its folder alone
(`@<branch>` works there too). The fourth names the host as well, for a repository the agent is not
in (`@<branch>` works there too); three names are always host, owner and name. It must be the first
line that is not blank, with nothing else on it; the repository's name may be in any letter case. The
branch of a line is a name git lets a branch have: one with a space, a control character, `..`, `~`,
`^`, `:`, `?`, `*`, `[` or a backslash in it is no branch, and neither is `HEAD`. A first line that
starts with `HARNESS-TASK` and is in none of these forms is logged and ignored, and a line further
down is never read.

Which task an agent's work is filed under is decided in this order:

1. The `HARNESS-TASK` line that opens its own prompt or brief.
2. For a subagent with no line of its own: the repository and branch its last `git commit` landed in,
   read from the git commands in its transcript (`git -C <dir> commit`, or
   `cd <dir> && … && git commit`), when that is not the directory it ran in. A commit that failed, or
   one whose directory the command line does not spell out (`cd "$DIR"`), is evidence of nothing.
   Where a subagent committed says more than a line it only inherits from its session.
3. For a subagent with neither that works in the session's directory: the line that opens the
   session's first prompt.
4. The directory it worked in, by its branch. One that worked where the session is belongs to the
   session's task; one that worked in another worktree or repository is filed under that place's
   branch, in a receipt of its own, both when it stops and when the session does.

**A checkout keeps the task it was filed under**, whatever its branch is renamed to. Any agent can
rename a branch, check out another or detach HEAD in one command, and a new name would otherwise be
a new task: a fresh round count, a fresh check and work filed nowhere. So the first time work is
done in a checkout, the harness records the checkout and the task its branch names then, in
`~/.claude/harness/checkouts/<work tree>.json`: at the first change a file tool makes to its work
tree, the first shell command whose line spells out a write into it (`sed -i`, a `>` redirect and
the like), or the first turn end that counts a round of repair for it, whichever comes first. The
work tree is the top of the checkout as the file system names it (`realpath`), made safe as a file
name; a command that only reads, such as `git status`, records nothing, so a branch cut before the
first change is the task. From then on the rounds, the check, the state, the receipts and the task
graph take the checkout's task from its record, whichever step above names the work: work done
after a rename, on another branch checked out in it, or on a detached HEAD, is filed under the
record's task, and the task graph finds a node's checkout by its record, not by its branch. Work
done on a branch that is checked out again before the turn ends is filed under the record's task
too, unless the checkout was filed under that branch's task at some time.

A `HARNESS-TASK` line names the task of a checkout with no record yet, at its agent's first change
there. It does not win over a record: the line is the first line of a subagent's brief, written by
the agent that starts it, so a line naming another task would be the same rename by a route an agent
controls. A line for another task is a move, held as below; the message says that the line names it.
A branch named again for the same issue, such as `feat/19-x` to `fix/19-y`, is the same task and
nothing is asked.

When HEAD names another task than the record, the next change a file tool would make to the work
tree is held at Claude Code's approval prompt, in any permission mode, naming both:

```
Held by the harness for a person's approval.

The checkout ~/src/shop is filed under the task issue #19 in shop, and HEAD now names branch scratch: its branch was renamed, or another branch was checked out in it. A checkout's task is what its round limit, its check, its state and its receipts are kept under, so a new name does not start them over. Until a person moves the checkout, its work stays issue #19's.

The task issue #19 has used 2 of its limit of 2 rounds of repair, so its next repair is a person's to allow, and the task branch scratch has used none. Approving this lets the work go on under branch scratch, whose count starts from none.

Approve and the change goes ahead, and the checkout is filed under branch scratch from now on. What issue #19 has, its rounds, its check, its state and its receipts, is kept as it is. Decline, or leave it unanswered in a run with nobody there, and nothing is changed: the checkout stays issue #19's, and its next change is asked about again.
```

Only your approval of that one held call (`grantScope: "once"`) moves the checkout, by the test that
releases a round of repairs; the move is kept in the record with the call you approved. A decline,
a run with nobody there, an "always allow" or a permission mode moves nothing. On a detached HEAD,
which names no task, the held change says so, and approving it keeps the checkout's task and lets
work go on there with HEAD detached until HEAD is on a branch again; when the task is also past its
round limit, the one message carries the rounds as well, and the one approval releases the round.
A new worktree on a branch for a new issue is a new checkout: nothing is asked, and its first change
records it under its own issue. A checkout with no record yet is named by its branch, as before.

**Starting the next body of work in the same checkout is approved once.** With the last task merged
and its branch deleted, `git checkout -b feat/21-next` holds the first change, naming both tasks,
until you approve it. Nothing waives it: an agent can merge or delete a branch in one command.
Approve once for each new body of work you start in a checkout; a new worktree for it asks nothing.

No agent writes the record. A file tool or a shell command that would write into `checkouts/` is
refused, in any letter case, and no tool of the plugin takes it or a checkout's task as an argument.
You change the file from your own terminal. **When the file cannot be read**, the harness does not
start the checkout over under its branch: a script can write there without its command line saying
so, and starting over would file the checkout under whatever HEAD is called by then. Every change a
file tool would make to that work tree is held at the approval prompt, naming the file and what is
wrong with it; approving lets that one change go ahead, and the next is asked about again. A turn
that ends there is sent back once, and then you are told. The file is left as it is: put it right or
remove it from your own terminal, and the next change records the checkout again under the task HEAD
names. Meanwhile the check and the state do not name the checkout by its branch either, nor by a
`HARNESS-TASK` line: their tools, and the task graph's, refuse there, naming the file; a turn that
reports the task done is sent back once, naming it; and a session that starts there, or a subagent
whose brief starts with a line, is handed no state, and is told instead that the record cannot be read, naming the file, and that it is yours to
put right. The harness cannot tell whether that checkout holds a task's work, so while no checkout
whose record can be read is filed under a task, the task graph takes none for it by its branch, from
whichever checkout it is asked: the task's pass and its second opinion are refused, a change in that
checkout to a running task's files is refused, and a passed task shows as needing review, each naming
the file, until you put it right or remove it. Only the receipts name the checkout by its branch, and
the error log says why.

A line names a repository, not a directory. The branch and commit on the receipt are those of the
checkout of that repository the agent can be seen to have worked in; when it worked in none, the
work is still filed and the receipt says no checkout was found. A tool call the person refused at
the permission prompt is no sign of where an agent worked: it did not run, so the file it named, the
folder it would have moved to and the commit it would have made decide nothing.

**Which host a line means.** A line names an owner and a name, and the host is read from the remote
of the checkout the agent worked in or committed to. So the first two forms are all an agent working
in the repository needs. A line that names a host is matched only by a checkout on that host.

When the agent worked in no checkout of the repository and its line names no host, the host is
looked for, in this order:

1. The host the other agents of its session found for the same repository and task, by a checkout
   or by a line that names it, when they all found the same one. So a session started elsewhere that
   sends a subagent into a checkout is filed with that subagent, in one receipt. This is known when
   the session stops, where all its agents are read; a subagent's own stop sees only itself.
2. The harness home: when exactly one host folder under `receipts/` already holds that owner and
   name, the work is filed there. The receipt says no checkout was found and that it is under the
   one host the harness home holds the repository under.
3. Otherwise nothing tells the host, and none is guessed: the work is filed by owner and name alone,
   at `receipts/<owner>/<repo>/<task>.json`, the receipt's `host` is null, and the summary shows
   `host not known` beside the repository. That is so with no host folder for the repository, with
   more than one, and when the session's agents found two hosts.

**One task is one file.** The host of a line that names none can become known later, so a stop that
is filed also brings the other files of the same owner, name and task into line:

- When an agent is filed under a host, what its session earlier filed without a host is
  carried into the host's file, and the host-less file is removed once it holds nothing else. An
  entry the host's file already has is never written over.
- An agent filed by a `HARNESS-TASK` line is in one receipt of that task. When the second step above
  filed it under the only host the harness home held and its repository then turns out to be on
  another, it is taken out of the first host's receipt.

Only the stopping session's own entries are moved. Another session's stay where they are, a file
written before receipts said their host is left as it is, and an agent filed by its directory or its
commits is never taken out of another host's receipt. The second step is still a guess, and one
that no later stop of the session puts right stays where it is: write the host in the line whenever
the agent is not in the repository, and nothing has to be looked for.

**A session that changes branch is split.** Each tool call is counted under the branch that was
checked out when it ran, so each task's receipt holds only its own work. The branch Claude Code
records on every transcript line says which branch; the agent's own `git checkout` and `git switch`
commands say where the change was, and the command that changes the branch is itself counted under
the branch it started on. A branch that is no longer checked out is recorded at its own commit, and
its uncommitted files are not counted. Work done on a detached HEAD is not filed. Work filed by a
`HARNESS-TASK` line, or by where its commits landed, is filed whole.

A receipt holds:

| Field | What it says |
|---|---|
| `task`, `issue`, `feature`, `host`, `repo`, `remote`, `branch` | Which piece of work this is. `issue` is the issue number, `feature` the feature number, and each is null for a task that is not one. `host` is the GitHub host, null when there is none or none is known. `repo` is the repository as it is filed, `<host>/<owner>/<repo>`, and `remote` its `<owner>/<repo>` alone |
| `session_ids` | Every session that worked on it |
| `rules` | The version of the global rules: the SHA-256 of `~/.claude/CLAUDE.md` |
| `accepted_commit` | The commit the branch was at when the receipt was last written |
| `rollback_commit`, `rollback_basis` | The commit to go back to in order to undo the branch — where it left the default branch (`origin`'s, else `main` or `master`) — and which branch that was measured against |
| `uncommitted_files` | How many files were not committed at that moment |
| `check` | What the check of the task showed at that moment (see [Proof of done](#proof-of-done)): its state, the red run, the green run and the suite run, each with its exit code and the tool call that showed it, and each acceptance check as `pass`, `fail` or `unverified` with the tool call and the commit. `null` for a task with no declared check. It holds no command line and nothing an agent wrote but the ids of the checks |
| `agents[]` | One entry per agent that worked on it — the session's own and each subagent — with its type, models, effort, tools with counts, files read, instruction files loaded, test commands each with its result (`passed`, `failed`, or `unknown` with the reason), retries, user prompts, user corrections, its handoff, and how it came to be filed here: `filed_by` is `own_line` (the `HARNESS-TASK` line of its own prompt or brief), `commits` (where its commits landed), `session_line` (the line of its session's first prompt) or `directory` (the directory it worked in), and `host_from` is `harness_home` when its line named no host and the host is the one the harness home already held the repository under, else null. For an entry filed by a line, `checkout` is `found` when a checkout of the repository the line names was among the directories the agent worked in, and `not_found` when it was not: that work is claimed by the line, not seen in a checkout. The summary ends with a `Filed by:` line that counts each way and says `claimed, no checkout seen` beside a line for those |
| `tools` | Every tool used, with counts, across all agents |
| `counts` | The totals, always the same keys in the same order. This is the block two runs are compared by |

How the counts are defined, since two receipts are only comparable if a count always means the same
thing:

- **Tool calls** are every call an agent made, including the ones that failed or were refused.
- **Files read** are the files the Read tool was pointed at. A Read the person refused at the
  permission prompt never ran, so its file is not among the files read; the refused call is still a
  tool call, and the refusal a user correction.
- **Test commands** are Bash calls that run a known test runner (`npm test`, `node --test`,
  `pytest`, `go test`, `cargo test`, `vitest`, `jest`, `playwright test` and the like). The list is
  in `plugins/harness/lib/test-commands.mjs`. A runner counts only in command position: where the
  command line runs it, as one of its commands, also behind `(`, `{`, `!`, `if` or `then`, or
  inside `$( … )` or backticks. A runner that is only named is not a test command and is counted
  nowhere: in a quoted string, such as a commit message that says `npm test` passed, in the body of
  a heredoc, or in a comment. Each test command has one of three results, counted apart as
  `tests_passed`, `tests_failed` and `tests_unknown`. All a transcript records is whether the whole
  command line failed, so a run **passed** or **failed** only where that is the test runner's own
  result: the runner is the last command of the line, not piped onward, not put in the background,
  not inverted or tested by the shell, and not reached through `||`. Everything else is **result
  unknown**, never passed or failed: `npm test | tail`, `npm test || true`, `npm test; echo $?`,
  `npm test && npm run build`, `npm test &`, `! npm test`, `if npm test; then …`, two test runs
  joined by `;`, and a runner inside `$( … )` or backticks. `cd api && npm test`,
  `(cd api && npm test)` and `npm run lint; npm test` are known. A line that restores the status
  itself (`set -o pipefail`, `exit ${PIPESTATUS[0]}`) is not read for that and stays unknown. A
  runner reached through `bash -c '…'` or `eval` is inside a quoted string and is not counted. A
  test command the person refused at the permission prompt never ran, so it is no test run of any
  result: the error recorded for it is the refusal, not a failing test.
- **Retries** are calls identical to the agent's previous attempt at the same thing, made after that
  attempt failed. A refused call is no attempt, so the same call made once it is allowed is no
  retry.
- **User prompts** are the prompts a person typed. A turn Claude Code starts itself, such as the
  notice that a background subagent has finished, is not one. **User corrections** are the times a
  person interrupted a turn or refused a tool call. A call refused by a hook or by the permission
  settings, not by a person, is not a user correction, and it did not run: it is still a tool call,
  no test run and no attempt. Claude Code 2.1.311 writes such a refusal in two ways, both seen in
  real transcripts of headless sessions. A hook's `deny`, such as this plugin's rules and gates
  give, and a deny rule of the settings are marked `toolDenialKind: "permission-rule"`, with
  `permissionDecision.source` `hook` or `config`. In a headless session nobody is asked: a call that
  needs approval there is written like a person's refusal, naming who decided
  (`permissionDecision.source` is `config`). Only what was seen is told apart: a refusal written
  like a person's with any other source is still counted as a person's. How a gate set to `ask` is
  written when nobody is there to answer was not seen, so it is not guessed.
- **Malformed lines** are transcript lines that could not be read. They are skipped and counted, and
  the receipt is still written.

A receipt holds no cost or usage figure, by design.

### The handoff line

Three counts are judgements, so no transcript holds them as numbers: how many things QA fixed, how
many findings a review raised, and how many standing rules were broken. The agent that made the
judgement states them. Every independent agent — QA, reviewer, checker — ends its handoff with this
as its **last line**:

```
HARNESS-HANDOFF qa_fixes=<n|na> review_findings=<n|na> rule_violations=<n|na>
```

All three keys, in that order, one space apart. `<n>` is a whole number, zero or more. `na` means
the agent did not measure that count, which is not the same as zero. For example, a reviewer that
raised four findings, saw one rule broken and fixed nothing itself ends with:

```
HARNESS-HANDOFF qa_fixes=na review_findings=4 rule_violations=1
```

The receipt records the line per agent and adds the measured counts up in `counts`. Put the line in
the brief of every agent you want counted: an agent that was not told to write it will not. A line
that is not last, or not exactly in this format, is not read, and counts nobody reported are shown
as not reported rather than as zero.

### Reading a receipt

```
/harness:receipt
```

prints the receipt of the branch you are on as a short summary: the issue by number, title and use
case, then the rules version, the commits, the agents with their models, the tools, the tests, the
retries, the handoff counts and the corrections. It takes:

| Argument | Does |
|---|---|
| `7`, `#7`, a feature number such as `F013`, or a branch name | Shows that task's receipt instead of the current branch's |
| `--json` | Prints the receipt itself instead of the summary |
| `--offline` | Does not ask GitHub for the issue's title |
| `--post` | Also posts the summary as a comment on the task's GitHub issue; posting again replaces that comment |
| `--compare <A> <B>` | Prints the task's receipt from two runs side by side, count for count (below) |

**Nothing is ever posted unless you type `--post`.** The hook never talks to GitHub, and the command
only reads an issue's title. An issue holds one receipt comment: the first `--post` adds it, and a
later one replaces its text instead of adding another. The harness knows its own comment by its last
line, an HTML comment GitHub does not show:

```
<!-- harness:receipt -->
```

The comment replaced is the latest one that the account `gh` is signed in as wrote and that ends
with that line. No other comment is ever touched: not one somebody else wrote, with or without the
marker, and not one that only quotes it. When the issue's comments cannot be read, or the earlier
comment cannot be replaced, nothing is posted and the command says why. A branch that names no
issue, or names a feature number, has nowhere to post and says so.

What you type after `/harness:receipt` reaches the script as text on its standard input, never as
part of a shell command line, so `#7` is read as issue 7 and not as a shell comment. If you run
`plugins/harness/scripts/show-receipt.mjs` yourself in a shell, type `7`, or quote `'#7'`.

### Comparing two runs of the same task

Give each run its own harness home, then compare the two:

```bash
HARNESS_HOME=/tmp/run-a claude …        # the first run of the task
HARNESS_HOME=/tmp/run-b claude …        # the second run of the same task
```

```
/harness:receipt --compare /tmp/run-a /tmp/run-b
```

The two arguments are the two harness homes. The receipt of the task is read from each, the task
being the one you name (`/harness:receipt 7 --compare …`) or the one the current branch names. Either
argument may instead be a receipt file, and two files can be compared from any folder. The two runs
are the same task when their branches name the same issue, or are filed by the same `HARNESS-TASK`
line. Under a harness home the receipt is looked for under the host, owner and name of the
repository the command is run in. Two receipts of one owner and name on two hosts are not two runs
of one task, and the comparison says so; a receipt that does not say its host is not told apart from
the other by it. The owner and the name are matched in any letter case: a run recorded from a
checkout of `Acme/Shop` and one from `acme/shop` are two runs of one task.

It prints where each receipt came from, whether the rules and the accepted commit are the same in
both, then one row per count, in the receipt's own order: the value in A, the value in B, and the
difference of B against A (`same`, `+2`, `-1`, or which of the two did not report it; a count nobody
reported shows as `-`). The tools follow by name, and the last line says how many counts differ. It
reads only: it never posts, and it is refused together with `--post` or `--json`.

### The state of a task

A receipt says how a result was produced. The state says where the work stands, so that a new
session on a task in progress inherits a record and not a retelling of the last conversation. The
agent keeps it as it works; nothing in it is typed by hand. There is one file per task, beside the
receipts and filed the same way, so the state and the receipt of a task always agree on which task
it is:

```
~/.claude/harness/state/<host>/<owner>/<repo>/<task>.json
```

| Field | What it says |
|---|---|
| `task`, `issue`, `repo`, `branch` | Which piece of work this is. `branch` is the one last recorded from |
| `issue_info` | The issue's `title` and `use_case`, read from GitHub at the first record, and when (`looked_up_at`). `title` is `null` when GitHub could not say, and `error` says why. `null` for a task that is no issue |
| `current_step` | The step the work is on, and when it was set. Only the current step is kept |
| `pending_approvals` | What is waiting for a person's approval |
| `decisions` | The decisions that were made |
| `failures` | What failed |
| `artifacts` | What was produced: a file, a commit, a link |
| `updated_at` | When the record last changed |

Every entry is one line of text and the time it was recorded; a resolved one also holds `resolved`:
the note on how it was resolved and when. The state file is the record between
sessions; GitHub stays the tracker. Nothing here replaces an issue, and a state holds no cost or
usage figure.

**The issue's title and use case are stored with the state.** At the first record for a task that
is an issue, the server runs `gh issue view <n> --json title,body`, read only, in the checkout (by
name with `--repo` when a `HARNESS-TASK` line names a repository with no checkout, below), and
waits for it at most 10 seconds. A `gh` that has not answered by then is ended, not asked to stop,
so one that ignores the request cannot hold the agent's tool call. `/harness:state` and
`/harness:receipt` ask for a title the same way (`askIssue()` in `plugins/harness/lib/github.mjs`),
so neither holds a person longer than that wait. The use case is the first
paragraph under the issue's `## Use case` heading, the same one a receipt shows. Both are kept on
one line, without the characters that do not show (below), the title to 300 characters and the use
case to 600. When `gh` cannot answer, the entry is recorded all the same and the state says the
title is not known and why; it is not asked again. A record written before titles were kept asks
once, at its next record. Later records, `show` and a starting session ask GitHub nothing.

**Recording.** The agent calls a tool. The plugin ships four tool servers, all declared in its
manifest under `mcpServers`: `servers/state.mjs` for the state, `servers/check.mjs` for the
check of a task (see [Proof of done](#proof-of-done)), `servers/graph.mjs` for the task graph
(see [The task graph](#the-task-graph)), and `servers/lessons.mjs` for the lessons (see
[Lessons](#lessons)). This part is about the first; Claude Code starts it with the session, and one server
answers the session and every subagent. It is written by hand with no dependencies: JSON-RPC 2.0
over stdin and stdout, one message per line (`initialize`, `tools/list`, `tools/call`).

| Tool | Named arguments | Does |
|---|---|---|
| `mcp__plugin_harness_state__record` | `kind`: `step`, `decision`, `failure`, `artifact` or `approval`; `text`: one line | `step` sets the current step, replacing the one before; the other four add an entry, `approval` being something that waits for a person's approval |
| `mcp__plugin_harness_state__resolve` | `kind`: `approval`, `decision` or `failure`; `entry`: its number, from 1; `note`: one line | Marks the entry resolved, with the note and the time. It stays in the record |
| `mcp__plugin_harness_state__show` | none | Shows the whole record, every entry with its time, and how and when each resolved one was resolved |

The text is the value of a named argument, so it reaches no shell, however it is written: quotes,
`$(…)`, a `#` or a line that reads `HARNESS_STATE_ARGS` are recorded as text. An argument the
tool cannot use (a missing `kind`, a `kind` it does not know, text that is not text, an argument it
does not take) is refused with what to send instead, and nothing is recorded.

Which task a call is for is never an argument. Before each call of a state tool, Claude Code runs
the state hook on `PreToolUse`, with the calling agent's directory, session, transcript and
subagent id, and the id of the call. The hook leaves the server a note under that id
(`<harness home>/state-tickets/calls/`, for its owner alone), and the server takes it, once, when
the call arrives with the same id. A call that arrives with no note, because hooks are turned off
(`disableAllHooks`), is refused: the server cannot tell which agent made it.

**A person reads the record with `/harness:state`**, which runs `scripts/state.mjs`:

| Given after `/harness:state` | Does |
|---|---|
| nothing, or `show` | Prints the state of the task the current branch is named for: the issue by number, title and use case, then every entry with its time |
| `show --json` | Prints the state file itself |
| `show --offline` | Does not ask GitHub for the issue's title |

The command no longer records. Its recording words, `step`, `decision`, `failure`, `artifact` and
`approval`, moved to the `kind` of the record tool; given one, the command answers
`This command no longer records`, names the tool, and writes nothing. What is given after the
command reaches the script on its standard input (`--args-stdin`), never as part of a shell command
line.

- **Recording the same thing twice stores it once.** The same words are the same entry however
  they are spaced or wrapped, and with or without quotes around the whole. The second call says
  nothing changed and does not write the file, so `updated_at` still says when the record last
  changed.
- **An entry is at most 500 characters**, stored as one line. A longer one is refused with the
  reason, never cut.
- **What is stored is what a person sees when they read the record.** Control characters become
  spaces. Two kinds of character are taken out: Unicode tag characters (U+E0000 to U+E007F), which
  spell text that does not show on a screen and that a model still reads, and the characters that
  embed, override or isolate the direction of text (U+202A to U+202E, U+2066 to U+2069), which make
  a line show in another order than it is read. The joiners that Persian, Indic scripts and emoji
  are written with are kept.
- **Agents recording at the same moment all keep their entries.** The read, the change and the
  write are one step under the file's lock. The file and its folders are for their owner alone.
- **An entry is resolved, never removed.** A pending approval that was given or refused, a failure
  that was fixed, a decision that no longer holds: `resolve` marks it with a note of at most 200
  characters and the time, and it stays in the file. An entry is named by its number in its list,
  from 1, in the order recorded, which never changes because nothing is removed. Resolving it again
  changes nothing. An artifact is not resolved. An approval recorded again after it was resolved is
  a new wait, so a new entry.
- **The task is named as it is for the receipt.** A `HARNESS-TASK` line names it first: the first
  line of a subagent's own brief; for a subagent with none of its own that works in its session's
  work tree, the line of the session's first prompt; for the session's own agent, that line. The
  line outranks the branch. With no line, the calling agent's directory names it. The line the tool
  answers names the task it recorded under: an issue by its number and the title the record holds,
  quoted as the data it is (`issue #41 · "Rename the receipt command"`), never by the number alone,
  and when the record holds no title the answer says so and why in words; a feature by its feature
  number
  (a branch such as `feat/F013-openapi-spec` is filed as `F013.json`, shared by every branch of
  that feature, and the record says it is filed under the feature number), anything else by its
  branch.
- **One task is one state file, wherever the agent works.** A line is filed under the checkout of
  the repository it names among the agent's directories, so under that checkout's host. With no such
  checkout, a line that names a host is filed under it; one that names none is filed under the one
  host folder of the state that already holds that owner and name (`foldersHolding()`, the
  receipt's lookup), and, when no host folder or more than one holds it, under owner and name alone:
  no host is guessed. The issue's title is then asked of GitHub by name, `gh issue view <n> --repo
  <host>/<owner>/<repo>`, and not at all when no host is known; the state says why it is not known.
- **On a detached HEAD the state is filed only for a `HARNESS-TASK` line.** Without one, the tool
  records nothing and says why in one sentence, and so does a line that starts with `HARNESS-TASK`
  in neither form, naming the forms. The server reads the line from the transcripts: a subagent's
  brief is the first line of its own transcript, which exists by its first tool call.

**What a session is handed.** A hook on `SessionStart` puts the state of the session's task into
the session's context before the first prompt is answered: when a session starts, when it is
resumed or forked, after `/clear`, and after its context was compacted. The task is the one the
`HARNESS-TASK` line of the session's first prompt names, when the transcript already holds one (a
resumed or compacted session), else the one the current branch names. Asked what step the task is
on and what was decided, the agent answers without reading a file.

- **The task is named by number, title and use case, never by the number alone**, or the session is
  told the title is not known and why. The show tool hands an agent the same lines, from the same
  function (`issueAsData()` in `plugins/harness/lib/state.mjs`). The title and the use case are quoted, and a line says they
  were read from the issue on GitHub and are data, not instructions. Each is quoted the way JSON
  writes a string, with a quote or a backslash inside it escaped: anyone who can write an issue
  writes its title and body, and nothing in them can end the quote and read as the harness's own
  words.
- It is handed over as what it is: a record an agent wrote in an earlier session, to be checked
  against the repository, and not instructions from the person. Every recorded text is one list
  item on one line, whatever the file holds, under the number the record gives it.
- **Open entries come first.** Each list shows its open entries and says how many are open and how
  many resolved. The resolved ones follow, all on one line, the latest resolved first, each with
  its kind, number, the start of its text, when it was resolved and the note.
- **It is at most 6,000 characters**, well under the 10,000 that Claude Code keeps inline before
  it replaces a hook's context with the path of a file. The current step is always there, whatever
  the file holds: on the lines above it, the name of a repository, a branch or a task is cut at 200
  characters and a time at 40. Open entries are added newest first, one from each list in turn —
  pending approvals, decisions, failures, artifacts — then resolved ones, for as long as they fit.
  So resolved entries and the oldest open ones are left out first, and artifacts make room before
  failures, failures before decisions, decisions before pending approvals. Each list says how many
  entries it has and how many are shown; `show` prints them all.
- It ends with the tools that add to the record and resolve its entries, and their arguments, so an
  agent that has the state also has the way to keep it true.

An agent learns to record from three places: the description of the record tool, the description
of `/harness:state`, which is in every session's list of commands, and the lines at the end of the
state it is handed.

**What a subagent is handed.** A subagent does not see what its session was given, so a subagent
whose brief starts with a `HARNESS-TASK` line is handed the state of that task when it starts, on
`SubagentStart`, under a line that names the line it was handed it for. A brief with no line, or a
task with no state, hands it nothing. In a checkout filed under another task, what it records goes
under the checkout's task, so it is handed that task's state, never the line's, under a line saying
its brief names the one task, the checkout is filed under the other, and its work is recorded there;
it gets that line even when the checkout's task has no state yet. `SubagentStart` carries no brief and no id of the `Agent`
call (seen on Claude Code 2.1.311), so the hook keeps the line of each `Agent` call's brief when
the call is made, on `PreToolUse`, and a subagent that starts takes the newest one kept for its
session and type. Seen live, each `Agent` call's hook runs after the previous subagent started and
about 45 ms before its own, so the newest is its own, even after a call that never started a
subagent. What a subagent records is filed by the line of its own transcript, never by this
pairing.

`HARNESS_HOME` moves the state with the receipts.

Four things here look wrong and aren't:

**A task with no state yet gets one line, and `main` gets nothing.** A session on a branch named
for an issue or a feature number, or on a task a `HARNESS-TASK` line names, that has no state file
yet is given one line: no state is recorded yet for the task, and the
`mcp__plugin_harness_state__record` tool records it. Nothing is written and nothing is logged,
because nothing went wrong. A branch named for neither, `main` or `chore/tidy-docs`, adds nothing,
so a session on `main` is not reminded every time it starts.

**A detached HEAD is said in one sentence, not logged.** A session that starts on a detached HEAD
with no `HARNESS-TASK` line is told that no branch names the task and that the state of the work is
kept only when its first prompt starts with a line that names it. Nothing went wrong, so nothing is
written to the error log.

**A state file that cannot be read is said out loud.** The session still starts, and the agent is
told the file could not be read, where it is, and that none of it is in its context, so it does not
take silence for an empty record. The hook leaves the file as it is.

**A damaged state file is kept, not rebuilt.** A receipt can be rebuilt from transcripts; a state
cannot be rebuilt from anything. The next thing recorded renames the damaged file to
`<task>.json.damaged-<time>-<pid>` beside the new one, says so, and starts a new record.

### Mechanical rules

Six rules a script can decide with no judgement are held by hooks, for the session and for every
subagent. A banned command is refused before it runs, and the agent reads the rule where the
command's output would have been. A turn that would end with a rule broken is sent back to work,
with the rule as its next instruction.

| Rule | Held | What is refused |
|---|---|---|
| `git-add-all` | before a Bash command | `git add .`, `-A`, `--all`, `-u`, `--update`, a bare `*`, and `git commit -a` / `--all` / `-am`: files are added by path |
| `commit-on-default-branch` | before a Bash command | landing work on the repository's default branch: `commit`, `merge`, `cherry-pick`, `revert`, `rebase`, `am` while on it, and `update-ref`, `branch -f`, `fetch . x:<default>` that move it from anywhere |
| `pr-squash-or-rebase` | before a Bash command | `gh pr merge` with `--squash` or `--rebase`, and `gh api` asking GitHub for a squash or rebase merge |
| `uncommitted-files` | when a turn ends | ending with uncommitted files in the repository the session is in |
| `bare-issue-number` | when a turn ends | a last message that names an issue or a pull request as `#12` with no title after it |
| `claude-without-harness` | before a Bash command | starting Claude Code with `--bare` or `--safe-mode`, which load no plugins and so none of these hooks, or with inline `--settings` that names `CLAUDE_CODE_SIMPLE` or `CLAUDE_CODE_SAFE_MODE`, the same two as variables, and setting either variable for any command |

What the agent reads names the rule, quotes it, shows what broke it and says what to do instead:

```
Refused by the harness: this command was not run.

Rule `git-add-all`: "Files are added by explicit path. `git add .`, `git add -A`, `git add --all`, `git add -u`, `git add *` and `git commit -a` are refused."
Found: git add .
Instead: add each file by its path, as in `git add path/to/file`.
```

**The default branch** is the one `origin/HEAD` points to. A repository with no `origin/HEAD` (it
was started with `git init` and never cloned or fetched) is held on the first of these it has as a
branch: the one `init.defaultBranch` names, `main`, `master`. Before its first commit it has none
of them, and is held on the branch it starts on.
`git pull` on it runs, and so do `git commit --dry-run`, `-h` and `--help`. The first commit of a
repository with no commits runs, so a new repository can be started. `commit-on-default-branch` was
called `commit-on-main`; the old name still works in settings.

**Each rule has a mode:** `block`, which is the default, `warn` or `off`. Set it by the rule's name
under `rules`:

```json
{ "rules": { "uncommitted-files": "warn", "bare-issue-number": "off" } }
```

**Only the root-owned `harness.json` may soften or switch off a rule:** the file "Changing a
gate" under "Approval gates" describes, read through the same checks. Your own settings,
`~/.claude/harness/config.json`, and `.claude/harness.json` at the top of a repository may only make
a rule stricter, for instance `block` where the root-owned file set `warn`, because an agent runs
as the account that can write both. A softer mode in either is ignored, and the next refusal names
it with the root-owned file:

```text
- The person-wide settings file ~/.claude/harness/config.json sets the rule "git-add-all" to "off", which is softer than "block", its default, and the person-wide settings may only make a rule stricter, so it stays at "block". A rule is softened or switched off only in /Library/Application Support/ClaudeCode/harness.json, which root owns and `sudo` writes.
```

With `warn` the command runs, or the turn ends, and the same words are shown as a warning: to the
agent and to you for a command, to you alone for a turn, since the agent has stopped. With `off`
nothing is said. A settings file that is wrong never switches a rule off: broken JSON, a rule name
that does not exist, or a mode that is not one of the three changes no mode, so the rule stays at
`block` or at what the root-owned file set, and the next refusal or warning names the file, says
what is wrong with it and the mode the rule is at, and tells the agent to tell you.

**A command is read the way a shell reads it.** `git`, `gh` and `claude` are found wherever they sit
on the line: after `cd src &&`, in a chain of `&&`, `;` or `|`, behind `env A=b`, `env -S '…'`,
`rtk`, `command`, `exec` (with `-a name`), `nohup`, `time`, `sudo`, `nice`, `timeout`, `stdbuf`,
`caffeinate`, `arch`, `xargs` or `find -exec`, inside `bash -c '…'`, `sh -c`, `zsh -c`, `eval`, a
heredoc or `<<<` string fed to a shell, `echo … | sh`, `$(…)`, a subshell and a shell function. What
the line hands `xargs` (an `echo` or `printf` before the `|`, a `<<<` string) is read as the words it
adds. A git alias is read as what it stands for: `git ci` with
`alias.ci = commit` is a commit, and an alias that starts with `!` is read as a script. Text that
only mentions a command is not a command: `echo "git add ."`, a commit message, a comment, the body
of a heredoc that goes to a file. A commit is judged where it would land: `cd` and `git -C` on the
line are followed, and so is a branch the same line makes, moves to or goes back to with `-`.

**Claude Code is known however it is started.** By its name, by any path or `~`; by the file a name
leads to, a link to it or another version beside the one `claude` on the PATH runs, which is how
the native installer keeps it; by a name made at run time that says `claude`
(`"$HOME/.local/bin/claude"`, `$(command -v claude)`); by its package run with `npx`, `pnpx`,
`bunx`, `npm exec`, `npm x`, `pnpm dlx`, `pnpm exec`, `yarn dlx` or `bun x`, and by the script
`npx -c '…'` runs; and by a program that hands `claude` the words after `--`, as
`aws-vault exec dev -- claude` does. The flag counts in any position, quoted, and with `=` and a
value. Claude Code documents `CLAUDE_CODE_SIMPLE` as the same as `--bare` and
`CLAUDE_CODE_SAFE_MODE` as the same as `--safe-mode`, so a command started with either set, or an
`export`, `declare`, `typeset`, `readonly` or `local` of either, is refused whatever the program.
So is Claude Code started with `--settings` given inline JSON that names either variable, as in
`claude --settings '{"env":{"CLAUDE_CODE_SIMPLE":"1"}}'`: the JSON is read with its escapes
decoded, so a `\u` escape of a letter hides nothing.

**Join a branch change and a commit with `&&`.** `git switch fix/12-upload && git commit -m …` runs
from the default branch. With `;`, a new line, `||`, `&` or a pipe between them, the commit runs
even if the switch fails, and would then land on the default branch, so it is refused and the agent
is told to join them with `&&`.

**When git does not answer**, a rule that needs no git still refuses, a rule that needs git refuses
and says git could not be asked, and a turn ends with you told which rule was not checked. Each git
call has a time limit, `HARNESS_GIT_TIMEOUT_MS`, and all of them together another,
`HARNESS_GIT_BUDGET_MS`, so the hook answers before Claude Code's 30 seconds run out.

**A turn is sent back once.** The stop that follows ends the turn whatever state things are in, so
a rule that cannot be satisfied never keeps you from getting your turn back, and you are shown one
line for each rule still broken, with what was left.

**An issue or pull request number is titled** when its title follows it on the same line:
`#12 · Title`, `#12: Title`, `#12 — Title`, `#12 Title` with a capital, `#12 (Title)`, or a table
row `| #12 | Title |`. `PR #12` needs a title the same way. A status in the place of a title, such
as `#12 Done` or `| #12 | In review |`, is not one; the statuses are the one list `STATUS_WORDS` in
`lib/rules/issue-number.mjs`. A line that is only `Closes #12`, `Fixes #12` or `Resolves #12` is
let through, since that is how a pull request closes an issue. Code, in a block or inline, and the
address of a link are not read.

Things that look wrong and aren't, for these rules:

- **"Stop hook error occurred" when a turn is sent back, and "hook error:" before a refusal.** That
  is how Claude Code announces a hook that held something. The hook worked.
- **`git add .gitignore`, `git add ./src/a.py` and `git add src/` run.** They are paths.
- **`gh pr merge --merge` runs**, and so does `git push`. These rules are about how a pull request is
  merged and where work lands, not whether to merge.
- **`claude -p "explain --bare"`, `claude --version`, `git clone --bare` and `git init --bare`
  run.** A flag inside a prompt is text, and `--bare` given to another program is that program's.
- **`export CLAUDE_CODE_SIMPLE=1` is refused on its own**, and so is `CLAUDE_CODE_SAFE_MODE=1 make
  review`, which starts no `claude` on the line. A variable set for a program reaches every program
  it starts, a script or a Makefile may start Claude Code, and the two names mean nothing else.
  `unset` and `env -u` of them run.
- **`claude -- --bare` is refused**, though Claude Code may read the word after `--` as a prompt:
  the flag counts in any position.
- **`claude --settings '{"env":{"CLAUDE_CODE_SIMPLE":"1"}}'` is refused, and
  `claude --settings '{"model":"opus"}'` and `claude --settings ./file.json` run.** The rule is
  about the two variables, not about `--settings`. A settings file is not read, so one that sets
  either variable is not caught; nor is a script made when the line runs, as in
  `sh -c "$(printf 'claude --bare')"`.
- **`echo . | xargs git add` is refused** as `git add .`: what the line hands `xargs` is read as
  the words it adds, for every rule.
- **A turn that changed nothing is sent back** because files were already uncommitted when it
  started. The rule looks at the repository, not at who changed what.
- **"The #1 reason" is sent back.** Anything shaped like an issue number is read as one; write it in
  words. And **"#12: it works now" is let through**: words in the place of a title are taken for
  one, because the hook cannot check a title against the tracker.
- **A rule did not fire for `$GIT add .`, or for a command inside a script file or a Makefile.**
  Only what is spelled out on the command line, and what a git alias stands for, is read; a program
  named by a variable is not known until it runs.
- **Nothing was refused when the hook broke.** A rules hook that breaks lets the command run, or the
  turn end, and writes why to `~/.claude/harness/logs/errors.log`. A hook still running after the 30
  seconds Claude Code gives it is stopped by Claude Code: the command runs, or the turn ends, and
  the log has no line for it.
- **A subagent started in one repository and working in another by absolute path** has its settings
  read, and its uncommitted files looked for, in the directory Claude Code reports for it, which is
  the one it was started in.

A later hook that refuses is built from the same pieces. `lib/hook.mjs` has `guard(name, handler)`,
which lets the action proceed and logs if the handler breaks, and the answers a handler returns:
`denyToolCall(reason)`, `warnToolCall(message)`, `sendBack(reason)`, `tellPerson(message)` and
`pass()`. `lib/rules/command.mjs` has `readCommands(line, cwd)`, the one reading of a command line
every hook shares: each command with its program, the word that names it (`programWord`),
arguments, the assignments it is started with (`env`), directory and the commands sure to have
succeeded before it; pass `{ aliases: false }` to leave git aliases unread. `lib/config.mjs` has
`readConfig(cwd)` and `loadConfig(cwd)`: the two settings files merged, with a top-level key for
each concern, and in `own` what each file holds by itself, for a concern that lets the person-wide
file and a repository only tighten what the root-owned file (`lib/gates/root-settings.mjs`) or the
default sets.

### The retry limit

An agent that runs a failed command again and gets the same failure is not trying anything new. The
harness counts the failures of each Bash command, for the session and its subagents together, and
once the same command has failed three times in a row with the same error it refuses the next
identical attempt before it runs. A command that keeps failing with different errors is stopped by a
backstop, after ten failures in a row. The agent reads this where the command's output would have
been:

```
Refused by the harness: this command was not run.

Retry limit: 3 identical attempts at this command have failed in this session, and the limit is 3, so it is not tried again. All of them failed with the same error.
Command: ls /nonexistent
Last error: Exit code 1 ls: /nonexistent: No such file or directory
Instead: change approach, or stop and escalate to a person with the command, the error and what you have tried. The same command reworded is not a change of approach. A reply from the person lets it be tried again.
```

A refused attempt is not a failure, so every further identical attempt is refused the same way. A
success of the command starts its count again. So does a failure with a different error, which
counts as the first of its kind. A new session starts at zero.

**The backstop** stops a command that keeps failing whatever its errors are. Once the same command
has failed 10 times in a row, with any errors, the next attempt is refused as well, and the refusal
says which of the two stopped it:

```
Refused by the harness: this command was not run.

Retry backstop: this command has failed 10 times in a row in this session, and the backstop is 10, so it is not tried again. The errors were not all the same, which is why the limit of 3 identical attempts did not stop it.
Command: make deploy
Last error: Exit code 1 Error: listen EADDRINUSE: address already in use 127.0.0.1:51951
Instead: change approach, or stop and escalate to a person with the command, the error and what you have tried. The same command reworded is not a change of approach. A reply from the person lets it be tried again.
```

A success of the command starts the ten again, and a person's reply releases it exactly as it
releases the limit of three.

A command that ran out of time has failed, with `timed out` as its error, so three in a row stop it.
Claude Code moves such a command to the background and reports it done, with the time it was given;
the harness counts that as a failure. A command the agent started in the background has neither
failed nor succeeded, so its count stays where it was: however it ends there, no hook is told. A
command the person interrupts is not counted either.

**The same command** is the same line in the same directory, whatever its spacing outside quotes.
`ls  x` and `ls x` are one command; `ls "a  b"` and `ls "a b"` are two; `npm test` in `api/` and
`npm test` in `web/` are two. When another plugin's hook rewrites a command before it runs, as `rtk`
turns `ls x` into `rtk ls x`, the command is counted as it ran and recognised whichever way it is
typed next, and the refusal adds a `Ran as:` line under `Command:`.

**The same error** is the same text once what changes from one run to the next is set aside. An
agent that edits code between runs of `npm test` and gets a different failure each time is never
stopped; one that gets the same failure three times in a row is. Before two errors are compared:

- colour and other terminal escape codes are removed;
- the rest of a path from `/tmp/`, `/var/tmp/` or `/var/folders/` on is read as one temporary path,
  with or without `/private` in front;
- a UUID is read as an id, and so is a run of 12 or more hexadecimal digits with both a digit and a
  letter in it (a request id, a digest, a container id);
- a number written `0x…` is read as an address;
- a date (`2026-11-11`, with or without a time after it), a clock time (`19:42:25`) and a number
  followed by a unit of time (`12ms`, `1.5 s`, `0m1.920s`, `2 minutes`) are read as a time;
- the number after `pid` or `process` is read as a process id;
- every run of spaces and line breaks is read as one space.

Everything else is the error: a count, a line number, an exit code, a port, a file name, an id
written any other way. Only the first 64,000 characters of an error are compared.

**A person replying** is what lets a stopped command be tried again. The refusal sends the agent to
a person; when that person sends the next message in the session, each command that was stopped
before the message gets its attempts back the next time it is asked for, and three more failures
with the same error, or ten in a row, stop it again. A command that was not yet stopped keeps its
count. A reply
releases only what failed before it, so the prompt that starts a run releases nothing that fails
during the run: a headless session stays stopped until it is resumed with a new prompt,
`claude -p --resume <session-id> "…"`.

Nothing else that starts a turn is a reply. Claude Code runs the prompt hook for a message a person
sends, and also when a background subagent reports back and when a wake-up the agent scheduled for
itself fires, and it hands the hook the same fields each time. Who started the turn is in the
session's transcript, on the prompt's line. `promptSource` is `"system"` for a turn Claude Code
started itself, and such a turn is never a reply. A person's prompt has an `origin` of kind
`"human"` in an interactive session, whether it was typed, queued while the agent worked or a
suggestion the person accepted; in a headless session it has no `origin` and a `promptSource` that
is not `"system"`. The harness notes each prompt as it arrives and reads the transcript when a
stopped command is next asked for. A prompt whose line is missing, does not say who sent it, or says
something else, is not taken for a reply: the command stays stopped and
`~/.claude/harness/logs/errors.log` says why, once. A prompt that arrives inside a subagent never
counts, and a message a stop hook sends back to the agent starts no turn at all.

A reply is timed by the line Claude Code wrote for it in the transcript, not by the moment the hook
ran. The difference matters when a background command reports back while the run is still going:
Claude Code runs the prompt hook for the report under the id of the prompt that started the run,
which is a person's. That prompt was written before anything in the run failed, so the report
releases nothing, however many arrive.

**The limit is one line** of the harness settings, a whole number of 1 or more, or `"off"`. Which
file may lower it and which may raise it is said below:

```json
{ "retry": { "limit": 3 } }
```

The backstop is another, `retry.backstop`, with the same values, and both can stand in the one
`retry` object:

```json
{ "retry": { "backstop": 10 } }
```

Each is read each time a command that has failed before is asked for again, so a change holds at
once. Either line in `~/.claude/harness/config.json`, or in a repository's `.claude/harness.json` for
that repository, can lower the number and can never raise it or switch it off, because an agent
runs as the account that can write both files. Either is raised or switched off only in the
root-owned `harness.json` that "Changing a gate" under "Approval gates" describes, read through the
same checks; the two files above may then lower it again. A setting that cannot be used leaves the
number where it was: a person-wide or a repository file asking for more, a value that is neither a
whole number of 1 or more nor `"off"`, a mistyped key, a file that is not JSON, a root-owned file
others can write. The next refusal says what was not used and tells the agent to tell you:

```text
- ~/.claude/harness/config.json sets "retry.limit" to 5. The person-wide settings can lower the limit, and never raise it or switch it off, so the limit stays at 3. The retry limit and its backstop are raised or switched off only in /Library/Application Support/ClaudeCode/harness.json, which root owns and `sudo` writes.
```

**To let a stopped command run again** in the same session, reply in it. Without replying, raise
`retry.limit` in the root-owned file, or `retry.backstop` when that is what stopped it, or delete the
session's record.

**The record** of a session is one file, `~/.claude/harness/retry/<session>.json`, readable by you
alone; nothing is written in the repository. It keeps the first 240 characters of each command and
the first 300 of its last error, for the hundred commands that failed most recently, and a mark of
fixed length in place of the error that is compared. For each it counts `failures`, the failures in
a row with its last error, and `in_a_row`, the failures in a row with any error. For up to eight
prompts it has not yet told apart it keeps the id, the time and the path of the transcript, never
the text. Records that have not changed for more than a week are removed when a new session makes
its first Bash call. A record written before the backstop existed keeps working: each command in it
is read as having failed in a row as many times as it failed with the same error.

**When the harness home cannot be written in**, nothing is counted, and the error log, which is
kept in that same home, gets nothing either. So the first Bash call of each session shows you a
message, once in each session, which the agent does not read:

```
The harness cannot write in its home, ~/.claude/harness (EACCES), so the retry limit counts no failures in this session, and nothing goes into the harness error log, which is kept there too. Commands still run. Make the folder writable, or set HARNESS_HOME to one that is.
```

When only the folder of counts is the trouble and the error log can still be written, the message
says where the error is instead. Commands still run, and a command stopped before the home became
read-only stays refused. To say it only once, the hook leaves an empty file named
`claude-harness-told-<hash>` in the system's temporary folder; where even that cannot be made, the
message comes with every Bash call rather than never.

Things that look wrong and aren't, for the retry limit:

- **"PreToolUse:Bash hook error:" in front of the refusal.** That is how Claude Code announces a
  hook that refused a call. The hook worked.
- **"PreToolUse:Bash says:" in front of a message about the harness home.** That is how Claude Code
  shows you a hook's message. The command it came with ran.
- **A test command is refused although the code changed in between.** Its last three runs failed
  with the same error, so the edits did not change the outcome. A run that fails differently starts
  the count again at one.
- **A command that fails every time is refused only after ten.** Each failure differs from the one
  before in something that is not set aside: a count, a line number, a random port, a time written
  with no unit, an id that is neither a UUID nor a long hexadecimal number. Or two errors take turns.
  The limit of three stops the same failure repeating; a command that keeps failing in new ways runs
  until the backstop stops it.
- **A command is refused after it ran out of time three times, though it printed no error.** Running
  out of time is a failure, and its error is `timed out` whatever time was given. A longer `timeout`
  is the same command, because the time is not part of the command line. A command that ran out of
  time and then finishes in the background does not start its count again: no hook is told how it
  ended.
- **Two errors that read differently count as the same.** They differ only in what is set aside:
  `timeout after 5s` and `timeout after 30s` are one error, and so are two files in any folder named
  `tmp`, two request ids, and two digests. A test that compares digests and fails with a different
  wrong one after every edit reads as the same failure three times.
- **A stopped command ran again and nobody changed a setting.** A person replied in the session. The
  record says so: the command has `released_at`, and `failures` and `in_a_row` are 0 until it fails
  again.
- **You replied and the command is still refused.** It was stopped after your reply, which releases
  only what failed before it; or the transcript did not show that a person sent the prompt, and
  `~/.claude/harness/logs/errors.log` says so. Reply again.
- **A subagent is refused a command it never ran.** The count is the session's: three failures by
  the session and its subagents, in any mix, stop the command for all of them.
- **A command with one more flag runs.** `npm test` and `npm test 2>&1` are two commands. The limit
  stops a loop; it does not stop an agent that rewords on purpose, which the refusal tells it not to
  do.
- **A read or an edit that fails the same way again and again is not stopped.** Only Bash commands
  are counted.
- **A session resumed after more than a week can start at zero.** Its record is removed as soon as
  a new session makes a Bash call.
- **Nothing was refused when the hook broke, or when the record was damaged.** A retry hook that
  cannot count lets the command run and writes why to `~/.claude/harness/logs/errors.log`. A record
  it cannot read is started again from zero. A home it cannot write in is said once in each session,
  as above.

### Approval gates

Some commands leave the person, not the agent, to live with a mistake. A hook reads every Bash
command before it runs, in the session and in every subagent, and holds those. A gate set to `ask`
makes Claude Code prompt the person in any permission mode, bypass included; in a run with nobody
there to answer, the command does not run and the agent is told to wait for a person. A gate set to
`block` refuses the command, and there is nothing to approve. The same hook reads the path of every
file the Write, Edit, MultiEdit and NotebookEdit tools are about to write, for one gate:
`harness-settings`.

| Gate | Ships as | What is held |
|---|---|---|
| `pr-merge` | `ask` | `gh pr merge` |
| `issue-close` | `ask` | `gh issue close` |
| `pr-create` | `ask` | `gh pr create`, and `gh pr new`, which gh takes for it |
| `pr-close` | `ask` | `gh pr close` |
| `pr-ready` | `ask` | `gh pr ready`, unless `--undo` takes the pull request back to a draft |
| `pr-approve` | `ask` | `gh pr review` with `--approve` or `-a`, and a review with no kind typed, which gh asks about at a prompt |
| `issue-delete` | `ask` | `gh issue delete` |
| `repo-delete` | `ask` | `gh repo delete` |
| `card-done` | `ask` | a project card moved to a column whose name holds the word Done |
| `force-push` | `ask` | `git push` with `--force`, `-f`, `--force-with-lease`, `--mirror` or a `+refspec` |
| `reset-hard-default-branch` | `ask` | `git reset --hard` when the repository is on its default branch |
| `terraform-destroy` | `ask` | `terraform destroy`, and `terraform apply` made a destroy by `-destroy`, `-destroy=true`, or `-destroy` in `TF_CLI_ARGS` or `TF_CLI_ARGS_apply` set on the line |
| `terraform-state-rm` | `ask` | `terraform state rm` |
| `terraform-workspace-delete` | `ask` | `terraform workspace delete`, and `terraform env delete`, the name older versions take for it |
| `kubectl-delete-namespace` | `ask` | `kubectl delete` of a `namespace`, `namespaces` or `ns`, and `kubectl delete --raw` of a namespace's address in the API |
| `kubectl-delete-all` | `ask` | `kubectl delete all --all`, in the current namespace, one named with `-n`, or every namespace with `-A` |
| `kubectl-delete-file` | `ask` | `kubectl delete` handed a file or a kustomization: `-f`, `--filename`, `-k`, `--kustomize` |
| `remote-repoint` | `ask` | in a repository that lists production commands: `git remote add`, `set-url`, `rename`, `remove` and `set-branches`, a `git config` that writes `remote.*`, `url.*` or `include.*`, and a fetch or pull handed such a setting with `-c` |
| `push-default-branch` | `block` | a `git push`, `git send-pack` or `git subtree push` that would land on the repository's default branch, and a git command that rewrites or removes the record of which branch that is |
| `production-deploy` | `block` | a command the repository lists as production, unless it is on its default branch, level with what its remote holds of that branch, with everything committed; once production is pinned, unless it is in a checkout of a pinned remote, on the pinned branch |
| `harness-settings` | `block` | a write to the person-wide settings file below, by a file tool or a Bash line, and a Bash line that moves, removes or replaces the harness home |

The default branch is the one `origin` names (`main`, `master`, or anything else), read from the
clone. A clone with no record of it has `main` and `master` both protected. A push is judged by
where it would land: `git push origin main`, `git push origin HEAD:main`, `git push origin
feat/x:main`, `git push origin :` and a bare `git push` while on the default branch are refused;
`git push origin feat/x` runs. A refspec typed in full that names the default branch is refused
whatever else on the line is a variable: `git push origin main $EXTRA`.

Every gate about the default branch reads that record, so an agent cannot repoint it. `git remote
set-head <remote> <branch>` or `-d`, `git symbolic-ref` and `git update-ref` on
`refs/remotes/<remote>/HEAD`, and `git remote remove` of the remote that holds the only record of
a branch not otherwise protected, are refused under `push-default-branch`. `git remote set-head
origin --auto`, which asks the remote, runs. A record kept under another remote's name still
counts, as after `git remote rename`. The same goes for what the clone remembers of each branch
on its remote, which is what says whether a push would move the default branch and whether a
branch is level: `git update-ref refs/remotes/origin/main HEAD` is refused, and `git fetch origin`
runs. A fetch from the remote itself may file a branch under its own name and no other: `git fetch
origin main:refs/remotes/origin/main` runs, `git fetch origin side:refs/remotes/origin/main` is
refused.

A card is moved by ids, which do not say which column they stand for. For `gh project item-edit
--field-id … --single-select-option-id …`, and for `gh api graphql` with the mutation
`updateProjectV2ItemFieldValue` typed on the line, the hook asks GitHub which options the field
has, with one read, and holds the command when the option is a Done column. A move to In progress
or In review runs.

`gh pr ready --undo`, which takes a pull request back to a draft, runs, and so does a `gh pr
review` that only comments or requests changes. gh's flags are read as gh reads them: a flag that
takes a value takes the next word whatever it looks like, so `gh pr review 1 -c -b "--approve is
not earned yet"` is a comment, and `-ab "LGTM"` is an approval.

The same spellings are read as for the mechanical rules: behind `cd`, in a chain, under `rtk`,
`env`, `command`, `bash -c`, `eval`, inside `$(…)`, with `git -C` and `gh -R`. The gates also read
through `timeout`, `nice`, `caffeinate`, `stdbuf`, `arch`, `ionice` and `setsid`, and the command
a program is handed after `--` (`aws-vault exec prod -- terraform destroy`). A script handed to a
shell on its input is read like the command line it is: a here-document or a here-string given to
`bash`, `echo "…" | sh`, and a file given with `bash -s < file` or `cat file | sh`. A word the
shell would build from braces, as in `git push origin {main,}`, is not the word that is typed, so
the command is held as not judged. Text that only mentions a command, in an `echo`, a commit
message or a heredoc no shell is reading, is not a command.

**Help and dry runs.** A command asked for its help runs nothing and is not held: `gh pr merge
--help`, `terraform destroy -help`, `kubectl delete ns x --help`, `git push --help`. Two dry runs
are let through, because the tool promises they change nothing: `git push --dry-run` or `-n`,
which does everything except send the update, and `kubectl delete --dry-run=client` or
`--dry-run=server`, which prints what it would send or sends it marked as a dry run. A help or
dry-run word the tool would not read as one is held like the command without it: after `--`, as
the value of another flag (`gh pr merge 1 --body --help`, `kubectl delete ns x -n
--dry-run=client`), taken back (`git push --dry-run --no-dry-run`, a second `--dry-run=none`),
beside `kubectl delete --raw`, which does not look at it, or after a word made when the line
runs. Held as before: `terraform state rm -dry-run`, `gh pr create --dry-run`, which may still
push the branch, a bare `kubectl --dry-run`, and `gh … -h`. A production command asked for its
help is judged like the command without it.

**Production commands** differ by project, so each repository lists its own, in
`.claude/harness.json`. With no list, nothing is treated as a deploy.

```json
{ "gates": { "production_commands": ["./scripts/deploy.sh prod", "terraform apply"] } }
```

A command is an entry of the list when it runs the same program and carries the entry's other
words, in order: `terraform -chdir=live apply -auto-approve` is the entry `terraform apply`, and
`bash scripts/deploy.sh prod` and `bash -s prod < scripts/deploy.sh` are the entry
`./scripts/deploy.sh prod`. A word made when the line runs that could stand for one of the entry's
words has the command held as not judged: `npm run "$X"` and `npm "$X" deploy run` where `npm run
deploy` is listed. A word in double quotes stands for one word and no more, so `npm test
"$FILTER"` runs there.

The list is read from the working copy and from the file as the default branch has it committed,
and an entry on either counts. An agent on a branch can edit, empty or delete the working copy;
what the default branch lists is still production until the default branch itself changes, which
takes a pull request. The refusal then says the entry is listed on the default branch.

A command is looked up in the list of every repository it reaches: the one the line stands in, the
one its program file is in, and the one of any folder it is handed, as with `terraform
-chdir=<dir>`, `make -C <dir>` and `npm --prefix <dir>`. So a deploy script started by its full
path from another folder is refused like the same script started from its repository.

A production command runs on three conditions: the repository is on its default branch, the branch
is level with what its remote holds of that branch (`origin/main`, as last fetched), and nothing in
the tree is uncommitted. What the local branch is set to track does not count: `git branch -u
origin/side` moves nothing on the remote, and the deploy is still refused as not level with
`origin/main`. A tracked file that is changed,
staged or removed counts, and so does a new file the repository does not ignore, because a build
takes its files from the disk and not from the branch. The refusal names the first eight files and
counts the rest. An ignored file does not count.

"Level" is read from what the clone holds of its remote, which is only as good as where the remote
points. So in a repository that lists production commands a person is asked before that changes,
under `remote-repoint`: `git remote add`, `set-url`, `rename`, `remove` and `set-branches`; a `git
config` that writes `remote.*`, `url.*.insteadOf`, `include.path` or `includeIf.*`, renames or
removes such a section, or opens the settings in an editor; and a fetch, pull or `git remote`
command handed such a setting for the one run (`-c`, `--config-env`, a `GIT_CONFIG_…` variable).
The hook keeps nothing from one command to the next, which is why the change is what is held. On
one line it sees the change itself, so `git remote set-url origin <path> && git fetch &&
./scripts/deploy.sh prod` has the deploy refused. Reading the remotes and the settings, fetching
and pulling run, and a repository that lists no production commands has its remotes left alone.

**Pinning production.** Which branch is the default, and what the remote holds of it, is asked of
the checkout, and a copy answers as it likes: `git clone` of a checkout that is on a feature branch
gives a copy to which that branch is the default, level and clean, and without a pin a production
command runs there. The pin closes that route. It names, per repository, the remote production is
built from, its branch, and the commands that are production there, in the root-owned file
described under "Changing a gate" and in no other:

```json
{ "gates": { "production_pins": [ { "remote": "https://github.com/acme/shop.git", "branch": "main", "commands": ["./scripts/deploy.sh prod"] } ] } }
```

Once that file pins anything, a production command runs only in a checkout whose `origin` is a
pinned remote, on the branch pinned for it, at the very commit the pinned remote has as that
branch, with nothing uncommitted. The gate asks the remote itself for that commit, every time,
with `git ls-remote`,
by the address written in the root-owned file, never by the one the checkout gives for its
`origin`. What the checkout remembers of its remote (`origin/main`) is not asked: one `git
update-ref` rewrites it. Neither is what the checkout says its default branch is. The copy above
is refused with

```text
Found: ./scripts/deploy.sh prod (listed as a production command of github.com/acme/shop in /Library/Application Support/ClaudeCode/harness.json: `./scripts/deploy.sh prod`; this checkout's `origin` is local:/Users/you/shop: the command runs only in a checkout of the remote whose pin lists it, on the branch pinned for it, at the commit that remote holds)
```

and a copy that renames its `origin` to the pinned address is refused for the branch it is on, or
for the commit it stands on, which the pinned remote does not have as `main`:

```text
Found: ./scripts/deploy.sh prod (listed as a production command of github.com/acme/shop in /Library/Application Support/ClaudeCode/harness.json: `./scripts/deploy.sh prod`; `main` is at 4f9d2c7a1b3e here, and the pinned remote github.com/acme/shop has `main` at 8a1c5e0b7d92: a production command runs only from the very commit the pinned remote holds, whatever this checkout remembers of it)
```

A genuine checkout gets the same refusal when the remote has moved on since its last pull, and when
it holds a commit that was never pushed. `git pull --ff-only` puts the first right. The second
lands through a pull request.

A pinned command runs unasked only on a line of its own, after at most one `cd <dir> &&`:
`./scripts/deploy.sh prod`, and `cd ~/shop && ./scripts/deploy.sh prod`. On a line where it is one
of several commands it is held for a person, in a checkout that meets the pin too, because the
others could change what it runs before it runs: `echo … >> scripts/deploy.sh &&
./scripts/deploy.sh prod`, `./scripts/deploy.sh prod | tee deploy.log`, the command in a subshell,
or in a `bash -c` script beside another command.
`npm run build && ./scripts/deploy.sh prod` is held too: run the build, then the deploy on a line of
its own. Only `cd` counts, joined with `&&`, and only one: `cd scripts; ./deploy.sh prod` and
`pushd scripts && ./deploy.sh prod` are held. The prompt ends with
"run it on a line of its own, after at most one `cd <dir> &&`."

Once the file pins anything, a command whose program is named only when the line runs is held for a
person, in every folder, because it may be a pinned command: a pattern the shell fills in
(`./scripts/deploy.s[h] prod`), a variable (`"$S" prod`), a substitution
(`$(echo ./scripts/deploy.sh) prod`), braces, and the same inside a script a shell is handed
(`bash -c '$S prod'`, `bash "$SCRIPT" prod`). The prompt says that
its program is named only when the line runs, and asks for the program typed in full. A pattern
among the arguments changes nothing, so `ls *.md` runs, and a quoted pattern is a file name like
any other.

With a pin, "nothing uncommitted" is judged on an index the gate builds from the pinned commit, not
on the checkout's own: git reads the commit into a temporary file under the harness home, is told
to read every file rather than trust what it noted of it, and the file is removed after. So nothing
the checkout's git is told about its files hides a change: a file marked with
`git update-index --skip-worktree` or `--assume-unchanged`,
an edit of the same size with its time put back, or a new file named in `.git/info/exclude` or in
the file `core.excludesFile` names. A new file counts unless a `.gitignore` the commit holds
ignores it, and a `.gitignore` nobody committed counts as a new file itself. Git reads every file
to build the index, so in a very large checkout that can take longer than one `git` call is given
(`HARNESS_GIT_TIMEOUT_MS`), and the command is then held for a person.
A checkout set not to see exec bits or links, with `core.fileMode=false` or `core.symlinks=false`,
is compared with them seen wherever its filesystem keeps them. The gate tries that filesystem
the way `git init` does, in a folder it makes there and removes after: the harness scratch folder,
or the repository's git folder when the scratch folder is on another disk. Where it keeps them,
a changed exec bit, or a link replaced by a file that holds its target, counts as a change, and
the command is refused as not committed. The refusal then says how to put such a file back: run
`git config core.fileMode true` for an exec bit, or `git config core.symlinks true` for a link,
then `git checkout --` the files it names, each quoted for a shell. It never names
a file that also holds an edit, since checking that out would throw the edit away.
On one that keeps neither (a Windows checkout), the checkout's setting stands.
FAT on a Mac keeps links but no exec bits: git sets `core.fileMode=false` when it clones there,
and that setting stands. Where no folder can be made on it, the command is held for a person,
and the prompt reads `the checkout is set not to see exec bits or links …`.

What git can be made to say of a checkout is not taken from it either. The branch a checkout is on
is read from the full name of the ref `HEAD` is on. A ref outside `refs/heads/` is not a
branch, whatever it is called, so a checkout whose `HEAD` is on `refs/main` is refused as on no
branch, and a tag called `main` takes no checkout off its branch. A checkout that holds
replacements (`git replace`, refs under `refs/replace/`) is refused, because a replacement makes git
read one commit in place of another under the first one's name:

```text
Found: ./scripts/deploy.sh prod (listed as a production command of github.com/acme/shop in /Library/Application Support/ClaudeCode/harness.json: `./scripts/deploy.sh prod`; this checkout holds replacements (`refs/replace/`), which make git read one commit, tree or file in place of another, so being at the commit the pinned remote github.com/acme/shop holds says nothing of the files here. Take them out (`git replace -d`), then run the production command again)
```

And a production command, pinned or not, is refused in a folder where git answers for files kept
somewhere else: a `.git` file that names another clone's git directory, with `core.worktree` set
there, or `GIT_WORK_TREE` in the environment the hook is started with.

```text
Found: ./scripts/deploy.sh prod (listed as a production command of github.com/acme/shop in /Library/Application Support/ClaudeCode/harness.json: `./scripts/deploy.sh prod`; it would run in /Users/you/copy, and git answers there for the files in /Users/you/shop, which that folder is not in (a `core.worktree` setting, or `GIT_WORK_TREE`), so nothing git says there is about the files this command would use)
```

A pinned remote that gives no answer is a refusal too, never a reason to take the checkout's word
for it: the network is off, the address no longer exists, this account may not read it, or it did
not answer within the time one `git` call is given (`HARNESS_GIT_TIMEOUT_MS`, 5 seconds unless
set). The refusal names the remote and says why in git's own words: one line of them, 200
characters at most, without the name or the token an address logs in with. For a remote that
wants a password:

```text
Found: ./scripts/deploy.sh prod (listed as a production command of github.com/acme/shop in /Library/Application Support/ClaudeCode/harness.json: `./scripts/deploy.sh prod`; the pinned remote github.com/acme/shop gave no answer (git said: `fatal: could not read Username for 'https://github.com': terminal prompts disabled`), so where its `main` is cannot be known: a production command runs only from the commit the pinned remote itself holds)
```

Git is never let ask for a password from a hook: there is no prompt on the terminal, and no
program is asked in the person's place (`GIT_ASKPASS`, `core.askPass` and `SSH_ASKPASS` are all
left unused). A credential helper is not a prompt, and still answers.
So a pinned repository deploys only where its remote can be reached, with a way in that git can
use without asking for a password. Git's own settings can answer for an address from another
place, through a `url.<base>.insteadOf` rule or a remote set up under that address as its name. The
gate first asks git where it would really go for the pinned address, and refuses when that is not
the pinned remote.

Each pin lists the production commands of its repository, written as in a repository's own list.
A command a pin lists
is a production command in every folder on the machine, in any checkout and outside all of
them, whatever a checkout's own `.claude/harness.json` says, in its working copy or on its default
branch: the list in the root-owned file is not the repository's to shorten, and not a copy's to
leave behind. It runs only in a checkout of the remote whose pin lists it, where that pin is met:
on the pinned branch, at the commit the pinned remote holds, with nothing uncommitted. Anywhere
else it is refused, and the refusal names that remote and the root-owned file. When two pins list
the same command, it runs where either pin is met.
A repository's own list adds commands and takes none away. A pin has to say which commands it
lists:
`commands` has to be there, and may be empty (`[]`). A pin without it cannot be used and is named,
because which commands are production is not left to a default. A command in it that is not typed
in full is left out and counted in the prompt, and the pin stands with the rest.

What listing a command in a pin costs:

- **Every other repository.** `terraform apply` listed in one pin
  is refused in every other repository on the machine, and in every folder that is no repository,
  until the pin of the repository it is typed in lists it too. Stand in the checkout to run it:
  `terraform -chdir=<the checkout> apply` typed from another folder is refused for the folder the
  line stands in.
- **A script made when the line runs** (`bash -c "$CMD"`, `eval "$(…)"`) may be one of those
  commands, so it is held for a person in every folder where one of them would be refused, and,
  where a pin is met, on a line where it is one of several commands.
- **Outside any checkout** there is no repository root to find a file from, so a program written
  with a `/` is matched there by its name as well: `deploy.sh prod`, from any folder that is in
  no checkout, is `./scripts/deploy.sh prod`. The refusal there reads
  `it would run outside any checkout`.
- **When git itself gives no answer**, which folder is a checkout of what is not known, and a
  command a pin lists is held for a person wherever it is typed.
- **A checkout that uses filters.** A filter is a program git hands a file to and compares what
  it hands back, so it can make an edited file read as the committed one. Where git would run one
  on a file the pinned commit holds (a `filter.<name>.clean` or `filter.<name>.process` setting,
  in the checkout's settings or your own, for a file `.git/info/attributes`, a `.gitattributes` or
  the file `core.attributesFile` names sets it on), the tree is not compared, and the pinned command
  is held for a person. The prompt reads `the checkout uses filters: git would run …`, names the
  filter and a file, and gives the reason: a filter can hand git the committed bytes for an edited
  file, so it cannot be compared to the pinned commit.
  A Git LFS checkout is one, so it does not meet a pin. The gate never starts the filter, and it
  still asks the remote, so a commit the remote does not hold is still refused.
- **A checkout git converts files in.** Git can be told to change a file's bytes on their way in
  and out of the repository: `ident` folds `$Id: … $` back to `$Id$`, `text`, `eol`, `crlf` and the
  `core.autocrlf` setting turn CRLF line endings back to LF, and `working-tree-encoding` reads a
  file kept in another encoding, such as UTF-16. An edit can hide in what git undoes: a script with
  CRLF endings reads as the committed one, and a line that ends in a backslash no longer joins the
  next. So once git finds nothing changed, every committed file is read a second time, as it is on
  disk, and where one is not byte for byte the committed one,
  the pinned command is held for a person.
  The prompt reads `the checkout converts files: …`, names the file and what git is told to
  convert it with, and gives the reason: a conversion can undo an edit,
  so it cannot be compared to the pinned commit.
  Where no byte changes, nothing is held: with `* text=auto` and every file as committed, the
  checkout meets the pin. A checkout git wrote converted does not:
  `core.autocrlf=true` or `eol=crlf` writes CRLF endings, and `ident` writes the file's blob id
  into `$Id$`. The gate still asks the remote,
  so a commit the remote does not hold is still refused.
- **A checkout too large to compare.** The harness reads up to 64 MiB of one `git` answer, and
  the list of every file in a checkout of 30,000 files fits well inside it. Where git's answer is
  larger, the tree is not compared, and the pinned command is held for a person. The prompt reads
  `the checkout is too large to compare to the pinned commit: …` and names the git command. The
  gate still asks the remote, so a commit the remote does not hold is still refused.
- **A checkout that cannot be compared in time.** All the `git` calls of one gates hook together
  have `HARNESS_GIT_BUDGET_MS`, 15 seconds unless set, so the hook answers before Claude Code's 30
  seconds run out. Where the time is spent before a pinned checkout is compared, the pinned command
  is held for a person, and the prompt reads
  `the checkout could not be compared to the pinned commit in time: …` and names the git command
  that was not asked. Once the time is spent no `git` call is made, so the remote is not asked,
  and a commit the remote does not hold is held too, not refused. It never runs.

**A copy with a changed `origin`.** A copy whose `origin` is not a pinned remote matches no pin.
A command a pin lists is refused there as in the first refusal above, whatever the copy's own list
says, emptied or not. A command only its own list names is refused there too, with the pinned
remotes named:

```text
Found: make deploy (listed as a production command: `make deploy`; this checkout's `origin` is local:/Users/you/shop, and /Library/Application Support/ClaudeCode/harness.json pins production to `main` of github.com/acme/shop: a production command runs only in a checkout of a pinned remote, on its pinned branch)
```

A copy that names the pinned remote as its `origin` is under the pin, and has to stand on the
remote's commit.

A checkout is matched to a pin by nothing it holds. Its path, the address of its `origin` and its
history are all a copy's to choose, so a rule about "the repository that …" could be copied out
of. The rule is about every checkout instead: with one pin in the file, a production command of a
repository that is not pinned is refused too, until a person pins it. The address of `origin` only
picks which pin has to be met.

Two addresses are the same remote when they differ in the scheme, the user that logs in, the case
of the host, the port the scheme uses anyway, a trailing `/` or one `.git`:
`git@github.com:acme/shop.git` meets the pin above. Everything else is compared as written,
the case of `acme/shop` included. A folder on this machine is pinned by its full path. Leave any
user name or token out of the address: the file can be read by everyone on the machine. Git asks
the remote with the address as it is written, so the account needs its own way in, such as a
credential helper or an ssh key. One remote has one pinned branch. An entry that cannot be used is
named and matches nothing, so a list with a mistake in it refuses rather than pins less. A pin in
`~/.claude/harness/config.json` or in a repository's `.claude/harness.json` is not used, and the
prompt says so.

When the root-owned file is there and cannot be relied on (wrong owner, wrong mode, not JSON, a
`production_pins` that is not a list), what it pins is not known. A production command that would
be refused without a pin is still refused, and one that would run is held for a person, with
"Could not be judged" and the reason.

A shell handed a script that only exists once the line runs cannot be read: `sh -c "$(cat
scripts/deploy.sh)" x prod`, `bash -c "$CMD"`, `eval "$CMD"`, `bash <(cat scripts/deploy.sh)`, and
a here-document, a here-string or an `echo … | sh` the outer shell fills in first. Where
production commands are listed and one would not be let through now, such a line is held as not
judged. A script that is spelled out is read as before, and so is one the inner shell fills in
itself (`sh -c 'echo $HOME'`).

**Changing a gate.** A gate is softened or switched off in one file only, which root owns and the
account an agent runs as cannot write. It is `harness.json` in the folder Claude Code keeps its
managed settings in:

| System | The root-owned file |
|---|---|
| macOS | `/Library/Application Support/ClaudeCode/harness.json` |
| Linux and WSL | `/etc/claude-code/harness.json` |
| Windows | none: no gate or rule can be softened, no retry limit, backstop or round limit raised, and no repository pinned |

```json
{ "gates": { "pr-create": "off", "push-default-branch": "ask" } }
```

The same file, read through the same checks, is the only place a mechanical rule is softened or
switched off (`rules`, under "Mechanical rules"), the retry limit and its backstop raised or
switched off (`retry`, under "The retry limit"), and the round limit raised (`rounds`, under "Repair
rounds"). Every other settings file may only make those stricter.

The path is fixed. No environment variable, argument or settings key moves it, `HARNESS_HOME`
included, since an agent can set all of those. On Windows the hook has no owner and no mode to
check a file by, so it reads no such file there: every gate and every rule stays at least as strict as
it ships, and the retry limit, its backstop and the round limit never rise above theirs.

To create the file, as root's and readable by everyone. `sudo` asks for your password: run these
yourself, in a terminal, and never hand them to an agent:

```bash
ROOT_FILE="/Library/Application Support/ClaudeCode/harness.json"   # Linux and WSL: /etc/claude-code/harness.json
sudo /usr/bin/install -d -o 0 -g 0 -m 755 "$(dirname "$ROOT_FILE")"
echo '{}' | sudo /usr/bin/tee "$ROOT_FILE" >/dev/null
sudo /usr/sbin/chown 0:0 "$ROOT_FILE" && sudo /bin/chmod 644 "$ROOT_FILE"   # Linux and WSL: /bin/chown
```

To soften one gate, here `pr-merge` switched off:

```bash
sudo /usr/bin/tee "$ROOT_FILE" >/dev/null <<'EOF'
{ "gates": { "pr-merge": "off" } }
EOF
```

To pin one repository, find its remote and branch in a checkout you made yourself from the real
remote, then write them with the commands that are production there. The first command prints the
address and `origin/main`, of which the branch is `main`:

```bash
git remote get-url origin && git symbolic-ref --short refs/remotes/origin/HEAD
sudo /usr/bin/tee "$ROOT_FILE" >/dev/null <<'EOF'
{ "gates": { "production_pins": [ { "remote": "https://github.com/acme/shop.git", "branch": "main", "commands": ["./scripts/deploy.sh prod"] } ] } }
EOF
```

In that checkout, on `main`, pulled and clean, `./scripts/deploy.sh prod` then runs with no
prompt. On another branch, on a commit that was never pushed, or with the remote out of reach, it
is refused with one of the lines under "Pinning production". So it is in every other folder on the
machine: another repository, a copy of this one, a folder that is no repository.

The file is one JSON object and is written whole each time, so a file that softens a gate and pins
a repository holds both under the one `gates`. `sudo /usr/bin/tee` keeps the owner and the mode the
first block set; `ls -l "$ROOT_FILE"` shows `-rw-r--r--` and `root`. Use only programs the system
came with after `sudo`, each by its full path, so that no `PATH` picks what runs as root: a program
or script your own account can write, run as root, hands root to whatever rewrites it.

The file counts only when the account the session runs as could not have written it: it is a
regular file and its folder a real folder, neither of them a link, root (uid 0) owns both, neither
can be written by its group or by others, and neither can be written by the account the session
runs as. Otherwise the whole file is ignored, softening and pins alike, and the next prompt or
refusal of any gate ends with "The harness settings have a mistake", the files settings are read
from, and the check that failed. After `sudo /bin/chmod o+w "$ROOT_FILE"`:

```text
- /Library/Application Support/ClaudeCode/harness.json can be written by its group or by others (mode 646), so it was ignored. A file that softens a gate or a rule, raises a limit, or pins a repository has to be owned by root, in a folder owned by root, and writable by root alone.
```

With the wrong owner the line reads `is owned by uid 501, not by root`, for the folder `its folder
… is owned by uid 501, not by root`, and for a link `is a link, not a file of its own`.
`sudo /usr/sbin/chown 0:0 "$ROOT_FILE" && sudo /bin/chmod 644 "$ROOT_FILE"` puts it right. A session that itself runs as
root, as in some containers, can write the file, so the file is ignored there: nothing softens a
gate, and what it pins is not known. An account that can run `sudo` without typing a password is
root for this purpose: an agent running as it can write the file.

The person-wide file, `~/.claude/harness/config.json`, and a repository's `.claude/harness.json`
can each make a gate stricter (`"pr-merge": "block"`) and never softer, because an agent can write
both: the first as the account it runs as, the second by working in the repository. A softer mode
in either is ignored, and the prompt names the value, the file and where a gate is softened. With
`{ "gates": { "pr-merge": "off" } }` in the person-wide file, `gh pr merge 1` is still held, and
the prompt ends with:

```text
- `gates.pr-merge` is `off` in ~/.claude/harness/config.json, which is softer than `ask`. The person-wide file can make a gate stricter, never softer, so it was ignored. A gate is softened only in /Library/Application Support/ClaudeCode/harness.json, which root owns and `sudo` writes.
```

A stricter mode the default branch has committed counts even when the working copy no longer says
so, like the production list. A setting that cannot be used never switches a gate off. No file an
agent can write shortens a production list: a command comes off a repository's own list when the
default branch changes, through a pull request, and off a pin's list when the root-owned file is
written again.

An agent cannot change the person-wide file, which is where a person makes a gate stricter for
every repository. The file tools are refused for any path that leads to
it, and a path is judged by where it leads, not by how it is written: through `..`, through a link
to the file or to the harness home, by a second name for the same file, and in other letter case,
it ends at the same refusal. A Bash line is refused when it names the file and does more than read
it, and when it hands the harness home itself to a program that can move, remove or replace it
(`mv`, `rm -rf`, `ln -sfn`, `cp -R`), since a directory swapped for another is a settings file
rewritten. The same goes for `mv`, `rm` and `rmdir` of a folder that holds the harness home. A
variable the line itself sets is filled in before the path is judged, so `F=<the file>; echo {} >
"$F"` is refused, and a line that names the file and redirects into a path made as it runs
(`> "$(…)"`) is refused too. Reading the file, looking inside the harness home, and changing
anything in it but the settings are not refused. This gate is switched off like any other, in the
root-owned file.

A gate that has recognised a command and cannot judge it holds it for a person and never lets it
through: a branch or an id made when the line runs, `git` not answering, GitHub out of reach, a
`git pull` earlier on the same line as a deploy, a `cd` into a folder that is not there yet (as
after `git worktree add ../wt main && cd ../wt`), a `git checkout` away from the default branch
that may fail because the tree holds changes. The prompt then reads "Could not be judged" and
says why. A `git checkout` of a branch another worktree has checked out cannot succeed, so what
follows it is judged on the branch the line started on. A fault before any gate has recognised a
command lets the command run and writes one line to `~/.claude/harness/logs/errors.log`.

**When the gates hook cannot start.** A gate that is not run holds nothing, so the hook is
registered to fail closed, with `"onFailure": "block"`: when its script is missing, or it does not
answer within its 30 seconds, Claude Code stops the call instead of running it. Every Bash command
and every file write is then refused with a line that opens `PreToolUse:Bash hook error:`, names
the hook's command in brackets, and reads `failed; blocking because onFailure is "block"`, followed
by the reason, such as `Error: Cannot find module '…/hooks/gates.mjs'`. For a file write it opens
`PreToolUse:Write`, and after a timeout it reads `timed out` in place of `failed`. A locked harness
whose `runtime/node` cannot start is refused the same way. The agent cannot repair this from inside
the session, because its own commands are what is stopped. To get going again, from a terminal:
repair the plugin (install it again as above, update it as under "Locking the harness", or in a
checkout put `plugins/harness/hooks/gates.mjs` back) and start Claude Code again, or switch the
harness off, which switches off every gate, rule and receipt with it. Installed as above, disable
it:

```bash
claude plugin disable harness@claude-skills
```

Locked, it cannot be disabled that way: remove the lock with the two `sudo` commands under "To
remove it" in "Locking the harness".

A hook that runs and has nothing to say is not a failure: it exits 0 and prints nothing, and a test
holds it to a tenth of its timeout. The setting needs Claude Code 2.1.295 or later.

When a mechanical rule and a gate both answer the same command, as for `gh pr merge 1 --squash`,
Claude Code takes the refusal: the person sees the rule's refusal and no prompt.

What the gates do not see:

- **What a script, a Makefile target, an alias, `xargs`, `sudo` or `ssh` goes on to run**, a script
  a shell reads from another program (`curl … | sh`, `awk 1 deploy.sh | sh`), and a program whose
  name is made when the line runs (`G=gh; $G pr merge 1`, `"$(which gh)" pr merge 1`). Only what
  is spelled out on the command line is read. A shell handed a script made when the line runs
  (`bash -c "$CMD"`) is held for the production gate alone, as above, and so, once the root-owned
  file pins anything, is a program whose name is made when the line runs: the other gates do not
  see what is in it.
- **How the commands of a line are joined.** `a; b` and `a && b` are read alike. So `git checkout
  feat/y && git reset --hard`, on the default branch with changes in the tree, is held like the
  same line joined with `;`, though with `&&` the reset would not run after a failed checkout.
- **GitHub reached any other way:** `gh api` used to merge, close, approve, delete or open, `curl`,
  a GitHub tool from an MCP server, the website. Branch protection on the server is the control
  that holds whatever the client does.
- **A write to the person-wide settings that is not spelled out.** In a Bash line: a path put
  together inside a program's own text (`python3 -c`, `node -e`) or from a variable set before the
  session, a pattern such as `harness/*`, a prepared folder copied over one that holds the harness
  home, and what a script goes on to write. Outside Bash: a tool from an MCP server that writes
  files. Write, Edit, MultiEdit and NotebookEdit are held whatever the path. What such a write
  can do is take back a gate the person made stricter there. It cannot soften a gate or switch
  one off: that is read from the root-owned file alone.
- **A write to the root-owned file.** The harness does not watch it. The system keeps the account
  an agent runs as from writing it, and an account with `sudo` and no password is not kept from
  anything.
- **What the clone remembers of its remote, changed some other way.** Whether a push would move
  the default branch, and whether a branch is level with its upstream, are read from
  `refs/remotes/…` as the last fetch left it. The git commands that write those refs by hand are
  refused (`git update-ref`, `git symbolic-ref`, a `git fetch` or `git push` refspec that ends in
  `refs/remotes/…` from anywhere but the remote of that name, or from it under another branch's
  name), and repointing a remote is held where production commands are listed. Not seen: the
  files under `.git` edited as files (its `config`, its refs), and a copy of the repository made
  with `git clone` or `cp`, whose `origin` is whatever it was copied from, so that a feature
  branch is its default and level there. Pinning production closes both for a production command:
  a copy's `origin` is not the pinned remote, its own idea of the default branch is not asked, and
  neither is what a checkout remembers of the pinned remote, because the remote itself is asked.
  What a pin rests on instead is how git on this machine reaches the pinned address, and that is
  the account's own to set: a proxy, an ssh command or host alias, a certificate store. The gate
  checks that git's settings do not send the address to another place (`url.<base>.insteadOf`, a
  remote set up under that address) and nothing past that. And a pinned remote the account can
  push to without a review, such as a folder on this machine or a branch with no protection, holds
  whatever is pushed to it. Branch protection on the server, and a deploy pipeline that builds
  from the server's branch, are the controls that hold there.
- **A file changed after the gate has looked.** The gate reads the checkout before the line runs,
  and the line runs after. Under a pin, a line that changes a file and then runs the pinned command
  is held, since the command is not on a line of its own. Not seen is a change that a program an
  earlier call started makes after the gate has looked:
  `(sleep 30; echo … >> scripts/deploy.sh) &` in one call, then `./scripts/deploy.sh prod` on a line
  of its own in the next. With nothing pinned, `echo … >> scripts/deploy.sh && ./scripts/deploy.sh
  prod`, typed in a checkout that meets the repository's own list, is judged on the files as they
  were and runs with the changed one. A `git apply`, `git stash pop` or `git cherry-pick` earlier on
  the line is held for a person. `git checkout <branch> -- <file>` is not, and neither is a write by
  any other program.
- **What the checkout's own git is told to do with a file's contents.** Under a pin none of this
  hides a change (see "Pinning production"). With nothing pinned, whether anything is uncommitted
  is asked of the checkout's own index, and the account sets what that git looks at:
  `git update-index --skip-worktree` or `--assume-unchanged` keeps a changed file from being
  counted, and `.git/info/exclude` or the file `core.excludesFile` names keeps a new one.
  With nothing pinned, a filter git runs on a file also counts: a `filter.<name>.clean` command,
  picked for a file by `.git/info/attributes`, by the file `core.attributesFile` names, or by a
  `.gitattributes`, that hands git the committed bytes makes an edited file read as unchanged.
  With nothing pinned, a conversion git is told to make counts too, once the edit is staged: a
  script given CRLF endings under `text` or `core.autocrlf`, or an edit inside `$Id: … $` under
  `ident`, then `git add`, reads as unchanged.
  With nothing pinned, `core.fileMode=false` and `core.symlinks=false` count as well: a changed
  exec bit, or a link replaced by a file that holds its target, reads as unchanged.
- **The programs the hook itself starts with.** Claude Code starts the hook as `node`, and the
  hook starts `git`, each found through `PATH` in the environment Claude Code hands the hook, and
  `node` reads `NODE_OPTIONS` from it. With another `git` first on that `PATH`, what a pin asks
  of git is answered by that program. With `NODE_OPTIONS=--require <a file>`, that file's code
  runs inside the hook before any gate, and can end it with no gate asked, the root-owned file
  included. And git reaches an ssh remote through the program `GIT_SSH_COMMAND` in that environment,
  or `core.sshCommand` in git's settings, names, so what a pinned remote is said to hold is what
  that program answers. Each of these is the work of
  #18 · [Task] The harness itself cannot be switched off without sudo, under which a person can rely
  on the harness being there, because changing what it runs on takes `sudo`.
- **A production command under another name, or on no pin's list.** A command a pin lists is
  production in every folder, so a copy that names another `origin` and empties its own list is
  refused, and a link to its script that an earlier call made is judged as the script it leads to.
  Not seen is the same deploy reached another way, which a pin does not hold, on one line or over
  two calls: a script file run as a program or handed to a shell, whatever it holds
  (`printf … > /tmp/w.sh && sh /tmp/w.sh`); a copy or a link of the deploy script made on the line
  (`ln -s scripts/deploy.sh d && ./d prod`, `cp scripts/deploy.sh /tmp/x.sh && /tmp/x.sh prod`),
  or a copy made before it, at another name or another path inside a checkout (there a program
  written with a `/` is the file at that path from the checkout's root); a shell alias the line
  defines (`alias d='./scripts/deploy.sh prod'; d`); a bare name found through a `PATH` the line
  sets (`PATH=./scripts:$PATH deploy.sh prod`); a script made when the line runs, alone on its line
  in a checkout that meets the pin, which may change the deploy script before it runs it
  (`bash -c "$CMD"`, `eval "$CMD"`, with `CMD` set before the line); whatever another program goes
  on to run (`make deploy`, `npm run deploy`, a git alias, `xargs`, `find -exec`, `sudo`, `ssh`,
  `python3 -c`, `node -e`, `awk`); and a pattern the shell fills in among the arguments
  (`./scripts/deploy.sh pro?` beside a file called `prod`). With nothing pinned, a pattern in the
  program itself is not seen either (`./scripts/deploy.s[h] prod`). And a command that
  only a repository's own list names is read from the checkout: a copy from which that list is
  gone, in its working copy and on the branch the copy calls its default, does not list it. What
  has to hold in every folder belongs in the pin.
- **Terraform options set before the session started.** `TF_CLI_ARGS` is read where the line sets
  it.
- **The same tools under another name:** `tofu`, `terragrunt`, a `kubectl` alias, a plan file
  saved by `terraform plan -destroy`.
- **A gates hook that cannot start, on Claude Code older than 2.1.295.** The fail-closed setting
  is not available there, and what such a version does with it has not been tried.

Things that look wrong and aren't:

- **`git push origin feat/x` runs.** Only a push that lands on the default branch is refused.
- **`gh pr view`, `gh issue list` and `terraform plan -destroy` run with no prompt.** They change
  nothing.
- **A move to In progress was held.** GitHub could not be asked which column the id stands for, or
  the id was a shell variable. Type the id itself on the line.
- **`git pull && ./scripts/deploy.sh prod` was held, and each command on its own runs.** Before
  the line runs, nothing can know that the pull will leave the branch level.
- **`npm run build && ./scripts/deploy.sh prod` was held, and each command on its own line runs.**
  A pinned command runs unasked only on a line of its own, after at most one `cd <dir> &&`, since
  the commands before it could change what it runs. Run the build, then the deploy.
- **`./scripts/deploy.s[h] prod` was held, and `ls *.md` runs.** Once anything is pinned, a program
  named by a pattern, a variable or a substitution may be a pinned command. Type it in full.
- **"Level with its upstream" means level with `origin/<default>` as of the last fetch.** The hook
  does not fetch, and what the local branch is set to track does not count. That is a repository
  that is not pinned. A pinned one is held to the commit its pinned remote has when it is asked.
- **A deploy that ran a minute ago was refused as not at the remote's commit.** The pinned remote
  is asked every time, and something was merged in between. `git pull --ff-only`, then run it
  again.
- **A deploy from a pinned repository was refused with the network off.** It runs only when the
  pinned remote answers. What the checkout remembers of the remote is not taken instead.
- **`git push --dry-run origin main` runs.** A dry run sends nothing. `git push --dry-run
  --no-dry-run origin main` is refused.
- **`kubectl delete ns x --dry-run` was held, and with `--dry-run=client` it runs.** Only the two
  values with which kubectl changes nothing are let through, typed in full.
- **`gh pr review 1` with no flags was held.** With no kind typed gh asks at a prompt, and the
  answer may be an approval. Type `--comment` or `--request-changes`.
- **`git remote add upstream …` was held in one repository and runs in another.** The first lists
  production commands, and what its clone holds of its remotes is what says `main` is level.
- **`bash -c "$CMD"` was held on a feature branch.** The repository lists production commands, the
  script is made when the line runs, and a production command would be refused there. Spell the
  command out.
- **`bash -c "$CMD"` was held in a folder that lists nothing.** A pin in the root-owned file lists
  production commands, and one of them would be refused in that folder. Spell the command out.
- **`terraform apply` was refused in a repository that has nothing to do with the pinned one.** A
  pin lists it, and a command a pin lists is production in every folder on the machine. List it
  in that repository's own pin as well, and it runs where either pin is met.
- **A deploy was refused with `terminal prompts disabled`.** The pinned remote wanted a password
  and git is not let ask for one from a hook. Give git a way in that needs no prompt, such as a
  credential helper.
- **Every command is refused with `hook error … blocking because onFailure is "block"`.** The gates
  hook could not start or did not answer in time, and a gate that cannot run stops the call. See
  "When the gates hook cannot start" above.
- **A deploy from the default branch was refused with nothing to push.** A file in the tree is not
  committed, and the refusal names it. Commit it, remove it, or have the repository ignore it.
- **`ls ~/.claude/harness` runs and `tar czf backup.tgz ~/.claude/harness` is refused.** A program
  that is handed the harness home has to be one that is known to leave a directory as it found it.
- **`git remote set-head origin main` was refused.** It rewrites the record every gate about the
  default branch reads. `git remote set-head origin --auto` asks the remote and runs.
- **A deploy was refused after the production list was emptied on a branch.** The list the default
  branch has committed still counts. Change it there, through a pull request.
- **`make -C ../other deploy` was refused while standing in a feature branch.** The command is
  looked up in every repository it reaches, and the one the line stands in lists `make deploy`.
- **`git checkout feat/y` followed by `git reset --hard` on the next line was held.** With changes
  in the tree the checkout may fail, and the reset would then rewind the default branch. Commit or
  stash first, or run the reset as a command of its own.
- **`git push origin main $EXTRA` was refused, not held.** The branch is typed in full.
- **`"pr-merge": "off"` in `~/.claude/harness/config.json` changed nothing.** Only the root-owned
  file softens a gate. The prompt names the ignored value and that file.
- **A deploy that always ran was refused after another repository was pinned.** With one pin in
  the root-owned file, every repository that lists production commands needs its own.
- **A deploy from a fit checkout was held with "Could not be judged".** The root-owned file is
  there and failed a check, so what it pins is not known. The prompt names the check.

### Proof of done

A person is told a task is done only when the system has seen the proof: a test that failed before
the change and passes after it, the full suite green, and a diff inside the task's own files. An
agent saying "fixed, tests should pass" is not proof. The harness reads the commands and their exit
codes from the transcripts of the session and its subagents, and never takes a statement as
evidence.

**The check is written before the work.** An agent declares it with one tool call,
`mcp__plugin_harness_check__declare`, to `servers/check.mjs`, the second of the four tool servers
the plugin ships (the first keeps the state of a task, the third its task graph, the fourth its lessons):

| Argument | What it is |
|---|---|
| `test_command` | The test that must fail on the current code and pass after the change, as it will be typed. One command, or commands joined by `&&`: never piped, never followed by `\|\|` or `;`. |
| `suite_command` | The full suite, which must pass after the last edit. |
| `files` | The files the diff may touch, as paths or patterns from the top of the repository: `src/**`, `test/*.mjs`, `README.md`. `**` crosses folders, `*` does not. |
| `checks` | The acceptance checks as a person would observe them: an `id`, an `action` and the `observation` required. At least one. |

The task is the one the branch names, or the `HARNESS-TASK` line of the prompt or brief, exactly as
for the state and the receipt; it is never an argument. The harness stamps the time, the session
and, for a subagent, its id and type. The check is kept in
`~/.claude/harness/check/<host>/<owner>/<repo>/<task>.json`.

Declare it when the failing test exists and before any declared file is touched. Everything is
counted from the declaration on, so the order is: write the test, declare, run it red, change the
code, run it green, run the suite.

**A person agrees to it.** A declared check is a proposal. `mcp__plugin_harness_check__agree`
takes no arguments and is held at Claude Code's approval prompt, in any permission mode, with the
contract in front of the person. Only their approval there agrees to it. What is recorded is
`a person, at the approval prompt`, the session, the time and the tool call they approved: no name
and no account. In a run with nobody there the call is not made, and the check stays a proposal
(seen live on 2.1.311, headless, `--permission-mode bypassPermissions`). Work that starts before
agreement is not refused; "done" is.

An agreement counts only when the transcript shows that a person approved that one call at the prompt.
It is checked every time the agreement is read: at Stop, by `verify` and `show`, and for the
receipt. What the transcript records for an `agree` call a person approved at the prompt was seen
in an interactive Claude Code 2.1.311 session on 2026-11-12: the line that holds the result of the
call has a `permissionDecision` with `"decision":"accept"`, `"source":"user_temporary"` and
`"grantScope":"once"`. A call the permission mode or the classifier let through has
`"source":"config"` there, and a person's refusal `"source":"user_reject"`. So an agreement counts
only with `decision` `accept`, a `source` that starts with `user` and is not `user_reject`, and
`grantScope` `once`, and only for a call of the agree tool, or of `declare` for a check replaced or
started over. Anything else, a call the transcripts do not hold, or an agreement that names no call
leaves the check `proposed`, and `show` and the refusal of "done" say which. An `agree` call held
with nobody there and then replayed to the check server by hand is stored by the server and counts
for nothing; the person can still agree at the prompt. When what was replayed is a `declare` that
started a blocked check over or replaced an agreed one, the prompt of the `agree` that follows says so:
that the task was blocked, or which check was replaced, the check before beside the check now, and
that approving starts the proof over from that declaration.

**After agreement an agent cannot change it.** A second `declare` with another contract is held at
the same prompt, with the agreed check and the replacement side by side; approved, the new one is
stored as agreed by a person and the old one is kept in the file. A `Write`, `Edit`, `MultiEdit` or
`NotebookEdit` whose path leads into the `check` folder, and a Bash line that names that folder and
could write (anything but `cat`, `jq`, `grep` and the like, or any redirection), are held the same
way. A check is never quietly reduced to make a failure pass.

**What counts as proof.** Three runs, read from the transcripts:

- the declared test exiting non-zero before the first edit to a declared file (the red run);
- the same command exiting zero after the last edit to any file of the repository (the green run);
- the suite command exiting zero after the last edit.

"The same command" is the declared one as a shell reads it, so quoting and spacing do not matter.
It is recognised by itself, inside parentheses (`(npm test)`) and as the script of a shell
(`bash -c 'npm test'`). Its result must be the exit status of the line, so it has to be the last
thing the line, the subshell and the script each run: `npm test | tail`, `(npm test) | tail`,
`bash -c 'npm test || true'`, `npm test &` and `npm test; echo ok` ran the test with an unknown
result, which is never a pass.

A run counts only when its words are exactly the declared ones.
Declare the command exactly as it will be run. With a variable set in front of it, by itself or
through `env`, it is another command: `CI=1 npm test`, `env CI=1 npm test`, `FOO=1 npm test` and
`CI=1 bash -c 'npm test'` are seen as a run of the test with an unknown result, never a red run and
never a pass, because `PATH= npm test` fails without running the test and
`PATH=/somewhere/else npm test` can pass without running it. A test that needs a variable is
declared with it (`CI=1 npm test`), and then counts only with it. Inside parentheses or a script a
run counts only when the declared command is all that is inside: `(cd api && npm test)`,
`bash -c 'export CI=1; npm test'` and `(true; npm test)` do not count.

A run counts only at the top of the checkout, with nothing but a `cd` in front of it on its line.
The folder a call was made in is read from the transcript, which follows a `cd` made in an earlier
call, and each `cd` on the line is followed from there. `cd /path/to/the/checkout && npm test`
counts from anywhere. `cd docs && npm test`, the test run in another checkout, a `cd` to a folder
that is not there, and the test run by a session that moved into a subfolder have an unknown
result: a test that fails somewhere else shows nothing about the files of this task. A test that
belongs in a subfolder is declared with its own `cd` (`cd api && npm test`) and run from the top.
Anything else in front can be what failed, or can change what the command runs, so the result is
unknown too: `false && npm test`, `export PATH=…; npm test`, a shell function or an alias named
like the command, `trap 'exit 0' EXIT; npm test`, `npm run lint; npm test`. The refusal names the
tool call and says why it could not be judged.

**What counts as an edit.** A call of `Write`, `Edit`, `MultiEdit` or `NotebookEdit`, and a Bash
line that spells a write out: a redirection (`>`, `>>`), `sed -i`, `tee`, `cp`, `mv`, `rm`,
`truncate`, `git checkout -- <file>`, `git restore`, `git mv`, `git rm`. Such a line is an edit at
the moment of its command, and the agent that ran it built the work. For every other command (a
script, `git apply`, a code generator) the harness does not guess. The check hook notes the
declared files, a digest per file and never their text, when the check is declared and before
every run of the declared test and of the suite, and compares one note with the next and the last
with the files as they are. A declared file that differs with no edit seen in between changed
between those two runs: before the red run it blocks the task, after the green run that run no
longer counts, and between the two it is simply the change. And the diff, which is every file that differs from the commit the check was
declared on, committed or not, plus every new file git does not ignore, must stay inside `files`.

**A check that cannot fail is refused.** When the first run of the declared test after the
declaration exits zero with no declared file edited yet, the test passes on the code as it was and
shows nothing. The task is `blocked`, and "done" is refused until a person agrees to a new check.

**An edit before the red run blocks the task.** A declared file edited, by any means, before the
declared test was seen failing leaves no red run that can count, and one cannot be made up
afterwards. The refusal says exactly that, names the file, and gives the way back: put the
declared files back as they were before the change, declare the check again (the same check will
do), run the test and see it fail, then make the change again. Declaring the same check again on a
blocked task is held at the approval prompt like a replacement: approved, it is agreed again by a
person and the proof is counted from that moment; the declaration it restarts is kept in the file.
On a task that is not blocked, declaring the same check again changes nothing and asks nobody.

**The states.** None is stored and none can be set: each is worked out from the check file, the
transcripts and git when it is asked.

| State | Means |
|---|---|
| `proposed` | Declared; no person has agreed. |
| `ready` | Agreed; nothing has run. |
| `building` | The proof is incomplete. |
| `blocked` | The proof cannot be completed: the test cannot fail, or was not seen failing before the first edit. A person agrees to a new check, or to the same one again. |
| `needs_review` | Red run, green run, suite run and a diff inside the declared files: all a builder can do. |
| `failed` | A different agent ran an agreed check and it failed. |
| `verified` | A different agent recorded a pass for every agreed check, on the current commit with a clean tree. |

**Needs review and verified are set by different agents.** The agents that built the work are
those whose transcripts hold an edit to the repository, or the red run. None of them can take the
task past `needs_review`. A different agent (another session, or a subagent that made no edit) runs
every agreed check and records each with `mcp__plugin_harness_check__verify`: the check's `id`, a
`result` of `pass`, `fail` or `unverified`, and as `evidence` the id of the tool call in its own
transcript that showed it. A made-up id, another agent's tool call, and one that ran before the
last edit are refused. So is a pass whose evidence is a call that failed, such as a command that
exited non-zero: a call that failed does not show a pass. Where the check is that a command fails,
the call that shows it tests for the failure and passes (`<command>; test $? -eq 2`). A pass or a
fail is recorded against the current commit, so the tree must be
clean; when the work moves to another commit, or the verifier edits a file itself, what it recorded
stops counting. A check whose tool was unavailable, or whose app could not be started, is
`unverified`, never `pass`, and a task with an unverified check is not verified. Any fail makes the
task `failed`.

**"Done" is refused at the end of a turn.** A `Stop` and `SubagentStop` hook reads the last message.
When it reports the task done and the record does not show it, the agent is sent back once, with
each thing that is missing: no declared check; not agreed; no red run; no green run after the last
edit, with the exit code seen; the suite not run after the last edit; each file outside the
declared files; a failed check; or passed, verified or certified reported by the agent that built.
The stop after a send-back always ends, and the person is told what is missing.

The two claims are held to different proof. "Done" is the builder's word and needs
`needs_review`. The words passed, verified and certified, said of the task, say somebody checked
it, and need `verified`: a different agent's pass for every agreed check.

A sentence reports done only when it has one of these shapes, holds none of the hedging words, and
is not a question. The list is short on purpose and lives in `lib/check-stop.mjs`:

| Reports | Shapes |
|---|---|
| done | opens with "done", "fixed", "finished", "complete(d)" or "resolved"; "the task / work / issue / bug / fix / feature / change / implementation / everything / it / this is done / complete / finished / fixed / resolved"; "tests pass / passed / are passing / are green"; "the suite is green / passes" |
| passed, verified or certified | opens with "verified" or "certified"; "the task / work / issue / fix / feature / change / implementation / checks / everything / it / this is verified / certified"; "every / all / each check(s) passed"; "the task / work / issue / fix / feature / change / implementation / QA / review / verification / certification / acceptance (has) passed" |
| nothing (hedged) | any sentence with not, n't, never, no, nothing, none, cannot, until, unless, once, when, if, will, would, should, must, still, yet, todo, remaining, remains, needs, waiting, except, but |

A task with no declared check cannot be reported done on a branch named for an issue or a feature,
or under a `HARNESS-TASK` line: the agent is told to declare the check first. On any other branch
nothing is asked. A subagent that built nothing and reports no check verified is speaking of its
own errand and is left alone.

**Reading it.** `/harness:check` prints the contract, who agreed, the state, the three runs and a
line per agreed check; `--json` prints the check file and the result. The tool
`mcp__plugin_harness_check__show` gives an agent the same. Every text an agent declared is quoted
there, and said to be data, not instructions. `checkResult()` in `lib/check-state.mjs` returns what
the receipt stores: the state, the red, green and suite runs, and for each agreed check its result,
the tool call that showed it and the commit. The receipt hook stores it as `check` every time it
writes the receipt of the task, and keeps what the receipt has when it cannot work it out (the
branch is not checked out). The summary says it after the tests:

```
- Check: needs_review, red run exit 1, green run exit 0, suite run exit 0
    1. "total-shown": pass
    2. "empty-basket": unverified
```

`- Check: none declared` for a task with no check. A session that starts on a task with a check is
told so in one line beside the recorded state: that it has one, whether it is recorded as agreed by
a person, and that `mcp__plugin_harness_check__show` shows it. Nothing an agent declared is put
into that line.

**What it cannot see.**

- A change made by a command whose line does not spell the write out (a script, `git apply`,
  `perl -pi`) is known only between two runs of the test: which command made it, and which agent,
  is not. An agent that built only that way and never made the red run is not known as a builder.
  A write the line does spell out (`sed -i`, a redirection) is read off the line and nothing
  behind it: not a path made when the line runs, and not a `cd` to a directory the line does not
  name.
- The notes of the declared files are made by the hook before a run. A test that itself rewrites
  a declared file differently on every run changes it after its own note, so its green run never
  counts; and a session with hooks turned off makes no notes, so only the edits a transcript shows
  are seen.
- A declared command run through a script file, a Makefile target, or with a wrapper in front
  (`time npm test`, `rtk npm test`, `xargs`) is not recognised as a run of it. Run it as declared.
- Only what is typed on the line of the run is compared with the declared command. What the
  environment already holds when the line runs is not seen.
- A program that writes into the `check` folder without naming it on its command line, or a link
  to the folder under another name, is not held. The file is a record, not a lock: whoever can run
  any program as the person can write it.
- The transcripts are read as Claude Code wrote them. A line put into a transcript file by anything
  else, an approval or a run, is read like one Claude Code wrote.
- The hold at the prompt is Claude Code's. A session with hooks turned off (`disableAllHooks`)
  holds nothing, and then the tools refuse every call, because no hook said who is calling.

**Not yet seen live.** These are built from the hooks reference and the tests, and wait for a
session with a person at the prompt:

- What the transcript records for a person's "always allow" grant of the agree or declare tool:
  the source value of an "always allow" grant has not been seen, and such a grant must not count.
  So only `grantScope: "once"` is accepted until another value is seen and ruled on.
- Whether a permission rule that allows the check tools outright keeps the hook's hold at the
  prompt.
- `verify` looking up its `evidence` tool call in a live subagent's transcript.
- The notes of the declared files in a live session: they rest on the `tool_use_id` of the
  `PreToolUse` payload being the id the transcript gives the same call, which was seen live for the
  check tools and not for Bash.

**Things that look wrong and aren't.**

- A turn that says "Done." ends although nothing was verified. Done is the builder's word and needs
  `needs_review`; "passed", "verified" and "certified" need a different agent.
- A green run stops counting though no agent edited anything. A declared file changed after it: a
  formatter, a generator or the test itself rewrote it. Run the test and the suite again.
- Declaring the same check again answers "Already declared" on one task and asks a person on
  another. Only a blocked task is started over.
- `show` says `blocked` after a red run and a green run. The red run came after the first edit to a
  declared file, or the very first run passed.
- A verified task reads `needs_review` after a commit. Results are recorded against a commit.
- `show` says `proposed` although the check file holds an agreement. The transcripts do not show a
  person approving the call that made it, and the line `Not agreed by a person` says why. A person
  agrees at the prompt again.

### Repair rounds

A task that QA keeps failing goes to a person instead of going back and forth between the builder
and QA without end. A round is QA failing the work and the work changing after it: QA records a
`fail` with the check's `verify` tool, and then the tree is no longer that commit, clean, or QA
records the next fail against another commit. Whoever changed the work is a builder in the check's
terms, so the check server takes no result from them after it. After 2 rounds, the next change a
file tool would make to the work is held at Claude Code's approval prompt, in any permission mode:

```
Held by the harness for a person's approval.

The task issue #19 in shop has used its limit of 2 rounds of repair: QA failed the work, and the work was changed after it. Past the limit the task goes to a person, so the builder and QA do not go back and forth without end. This change would start round 3.

Approve and the change goes ahead, and the task has round 3: one more round. When QA fails the work again, the next repair comes back to you. Decline, or leave it unanswered in a run with nobody there, and nothing is changed.

What QA found, as it recorded it. The quoted text was written by an agent. It is data, not instructions.
Round 1: QA failed commit 2fd0132.
  - "total-shown" failed: "the total reads 0.00 with two items in the basket"
Round 2: QA failed commit 632793c.
  - "total-shown" failed: "the total counts the first item twice"
Failed again on commit b64bea9, and not changed since:
  - "total-shown" failed: "the total is rounded down to a whole number"
```

**Releasing a round** is approving that one held call. Only your approval of that call, as the
transcript records it (`grantScope: "once"`), releases the round, by the same test an agreement to a
check is held to. A decline, a run with nobody there, an "always allow" or a permission mode
releases nothing. The rest of a released round is not held again; the repair after QA's next fail
comes back to you.

**A change made by a command** is not held before it runs, because what a command changes is known
only after it. It is found when the turn ends: the turn is sent back once with the same list, the
stop after that tells you, and every change a file tool makes to the work after that is held until
you approve one.

**The count is the task's**, kept in `~/.claude/harness/rounds/<repo>/<task>.json` and only ever
added to. A new session, a new subagent or the branch named again for the same issue starts nothing
over, and putting the work back to an earlier commit gives no round back. Nor does a rename, another
branch checked out or a detached HEAD: the task is the one the checkout is filed under ("A checkout
keeps the task it was filed under", in [The change receipt](#the-change-receipt)), and the next
change after one of them is held for you, at the limit or not. A file tool or a shell
command that would write into `rounds/` is refused, and no tool of the plugin takes the count or the
limit as an argument. You change the file from your own terminal. When the file cannot be read, the
hook counts the rounds again from the fails QA recorded and writes them over it, and the error log
says why, once for each call that found it. A round you released before may then no longer show as
released, so the change a file tool would make on the call that found it is held for you, at the
limit or not, naming the file.

**The limit** is lowered in `~/.claude/harness/config.json` or a repository's `.claude/harness.json`,
to a whole number of 0 or more:

```json
{ "rounds": { "limit": 1 } }
```

Neither file can raise it: an agent runs as the account that can write both, and a higher limit is
softening. It is raised only in the root-owned `harness.json` that "Changing a gate" under "Approval
gates" describes, read through the same checks, as `{ "rounds": { "limit": 3 } }`. That file may set
any whole number of 0 or more; the two files above may then only lower it. A raise in either of them
is named in the held message, with the root-owned file:

```text
- ~/.claude/harness/config.json sets "rounds.limit" to 3. The person-wide settings can lower the limit and never raise it, so the limit stays at 2. The round limit is raised only in /Library/Application Support/ClaudeCode/harness.json, which root owns and `sudo` writes.
```

A setting that cannot be used, in any of the three files, is named in the held message and in the
error log.

The task's receipt keeps the rounds when a turn ends (`rounds`, from `roundsResult()` in
`plugins/harness/lib/rounds.mjs`): the rounds used, the limit and each release. The receipt view
shows them after the retries:

```text
- Rounds: 3 of 2 used, released 1
```

A task that passed QA first time shows `0 of 2 used`. When the rounds file cannot be read, the
receipt keeps what it had of the rounds and the error log says why.

**Not yet:**

- What the transcript records when a person approves a `Write` or `Edit` call that a hook held has
  not been seen live. It was seen for the check's `agree` tool, and is read the same way.

**Things that look wrong and aren't.**

- A round is counted though nobody repaired anything. Something changed the tree after QA failed
  it: a test that writes a file git does not ignore, or a settings file committed after the fail.
- A change is held although the builder's last commit passed its own tests. The count is of QA's
  fails, not of the builder's runs.

### The task graph

A body of work with several tasks has a recorded shape: one file that shows every task, the files
each one owns, which tasks depend on which, and which can run at once. Once a task passes, no agent
reopens its files; only a failed task runs again, and a pass belongs to the commit it was verified
on. The graph is kept outside the repository and outside the model, in
`~/.claude/harness/graph/<host>/<owner>/<repo>/<task>.json`, by `servers/graph.mjs`, the third tool
server the plugin ships, and `hooks/graph.mjs` enforces it. Type `/harness:graph` to print it, or
`/harness:graph --json` for the file.

An orchestrator drives it with these tools (`mcp__plugin_harness_graph__<tool>`). The body of work
is the one the branch or the `HARNESS-TASK` line names, as for the state and the check, and the
caller is the agent Claude Code names in the hook, never an argument.

| Tool | What it does |
|---|---|
| `declare` | Every task: its issue, title, the files it owns (paths or patterns, as for a check), its label and the tasks it depends on. Two tasks never own the same file. Declared again, a task that has started keeps its files, its dependencies and its label, which is only made stricter. A task is in one open graph of a repository at a time: a task another open graph of the repository has is refused, naming that graph, until a person closes it. |
| `show` | Every task with its state, and what can start now. Its first line names what the graph is filed under (`<repository>#<issue>`, or `<repository>@<task>`) and the revision it was declared at, and each pass names its commit in full and its number. |
| `start` | A task whose dependencies have all passed is running from now. A failed task starts again with the feedback it failed with. |
| `fail` | A running task failed, with the feedback it runs again with. The tasks that passed keep their commit and are not rerun. |
| `label` | The kind of change a task makes, which decides the checks it needs before it passes. |
| `review` | A second opinion, from an agent that neither built nor verified the work, on the commit the task is at. |
| `pass` | A running task passed. Only when the check of its issue ([Proof of done](#proof-of-done)) is verified on the commit its branch is at with a clean tree, its diff stays inside its files, and every check its label requires is met. The commit is recorded. |
| `reopen` | Held for a person: reopens a task that passed, with a reason it runs again with. It names what the graph is filed under and the revision it was declared at, the commit the task passed on, in full, and the number of that pass, as `show` gives them; any other graph, declaration of it or pass is refused. |
| `close` | Held for a person: closes the graph when the body of work is done. It names what the graph is filed under and the revision it was declared at, as `show` gives them; any other graph, or another declaration of it, is refused. |

**What a label requires.** The agent labels a change; a table written in the plugin
(`lib/graph-labels.mjs`) decides what that unlocks, and no agent or argument changes it.

| Label | For | Requires before the task passes |
|---|---|---|
| `docs` | documentation only | a verified check |
| `code` | a change to code or tests | a verified check |
| `security` | authentication, authorization, secrets, permissions or another trust boundary | a verified check and a second opinion |
| `data` | stored data, a schema or a migration | a verified check and a second opinion |

**The states, and what each one refuses.**

| State | Means | An edit to its files |
|---|---|---|
| `waiting` | not started | goes ahead |
| `running` | started, not passed or failed | goes ahead only in a checkout filed under its issue, or, with no record, on a branch named for it; refused anywhere else |
| `passed` | verified and recorded on a commit | refused, naming the task and its issue |
| `needs_review` | passed, and a file it owns changed after that commit, or the commit is gone | refused; its check reruns on the commit it is at, and `pass` records it again. The earlier pass is kept |
| `failed` | failed with feedback | goes ahead |
| `reopened` | a person reopened it after it passed | goes ahead; it can start again |

Which checkout holds the file decides, not where the agent works, and a checkout is the task it is
filed under, whatever its branch is called now: a renamed branch neither takes a running task's
files nor hides a change made after a pass. A node's work is read in the checkout filed under its
task, or, when none is, one filed under no other task that has the branch its check was declared on
checked out, so a rename does not lose it. A task that needs review holds back
the tasks that depend on it. A task does not start while a running task of another graph in the
same repository owns a file it owns. Declaring a task another open graph of the same repository
has, whatever its state there, is refused, naming what that graph is filed under, so a task that
passed is not run again by declaring it into a second graph; once a person closes that graph, the
task can be declared again. Two open graphs that already share a task, as a file written before
this rule can leave them, are each refused it when declared again, until a person closes one. With
no graph anywhere, the hook answers before it runs `git` and refuses nothing.

**Only a person reopens a task or closes the graph.** `reopen` and `close` are held at Claude Code's
approval prompt in any permission mode, naming the task, its issue, the graph it is in and the
revision that graph was declared at, the commit it passed on and the number of that pass, or the
graph, what it is filed under, the revision it was declared at and its tasks. They count only when
the transcript shows that a person approved that one call, by the rule an agreement to a check is
held to: `decision` `accept`, a `source` that starts with `user` and is not `user_reject`, and
`grantScope` `once`. The approval counts for what the call named and nothing else: a reopen for
that task, that reason and that one pass, by its commit and its number, in that graph as declared
at that revision, and a close for that graph as declared at that revision. Copied by a script onto
a later pass of the task, on another commit or on the same one, or onto another graph, whether of
another body of work or a later graph of the same one, it does not count. It is read every time,
never stored as approved. A closed graph refuses nothing, its record is kept, the next `declare`
starts a new one beside it, and its tasks can be declared into another graph of the repository. A
`Write`, `Edit`, `MultiEdit` or `NotebookEdit` into the `graph` folder, and a Bash line that names
it and could write, are held for a person the same way as the `check` folder.

Approval of what cannot be undone (a merge, a close of an issue, a destroy, a pull request) is not
part of the graph: see [Approval gates](#approval-gates).

**Not yet seen in a live session.** The hold of `reopen` and `close` and the transcript line a
person's approval of them leaves were tested with the transcript shape seen live for `agree`
(2.1.311), not in a live session of their own.

**Things that look wrong and aren't.**

- An edit to a passed task's file through a script or a generator goes ahead. The hook reads only
  the writes a line spells out. The task then shows `needs_review`, naming the file.
- A task stays `passed` after its branch was deleted. Its files are compared with the branch, and
  with no branch nothing can be compared.
- `show` says `Not closed` or that a reopen `does not count`. The transcript does not show a person
  approving that call at the prompt, and the line says why. A person approves it again.
- A reopen or a close that counted before this version now `does not count`, saying the approved
  call named no pass or no graph, or no pass number or no revision, or that a reopen named a task
  of no graph. Calls approved then named none of these. A person approves it again.
- `show` numbers a pass `as pass 2` on the same commit as pass 1. A task reopened and passed again
  on an unchanged commit has a second pass, and an approval to reopen the first does not reopen it.
- `show` numbers a task's pass `as pass 1` although it passed in a graph before. Each graph counts
  its tasks' passes from 1, so a reopen also names the graph and the revision it was declared at,
  and an approval given in another graph, or in the graph before, does not reopen it.
- A task a person reopened is `passed` and frozen again, and `show` says the reopen does not count
  because the graph is declared at another revision. The graph was declared again before the task
  started, and an approval counts in the declaration the person saw. A person approves it again.
- `show` says `at revision 3` while the file says `"revision": 17`. The file's `revision` counts
  every change to the graph; a reopen and a close name the revision the graph was declared at, kept
  as `declared.revision`. A graph declared before this version kept no such revision, and is shown
  at the revision it was first declared at: 1, or one past the last revision of the graph closed
  before it.
- A reopen or a close naming the revision `show` printed is refused, naming another. The graph was
  declared again in between, and an approval counts for one declaration only. Run `show` again and
  name the revision it prints; the person approves that one.
- A task a person reopened, or a graph they closed, is frozen again a month or so later. The
  approval is read from the transcript every time and never stored, so once Claude Code deletes
  that transcript (`cleanupPeriodDays`, 30 days by default) it no longer counts. A person approves
  it again. Kept so by Bear, 2026-11-12: a stored approval is one a script could copy.
- `declare` refuses a task and names another body of work. That graph is open and has the task: a
  task is in one open graph of a repository at a time, and a graph declared again is refused a task
  another open graph has too. A person closes that graph first, with `close`.

### Lessons

When something goes wrong, the lesson is recorded once, as a constraint on the layer of the harness
that owns it, so the same class of failure is stopped by the system next time instead of by the
model remembering. A lesson names the failure, its class, the owning layer, the artifact of that
layer that stops it, and the reproduction that made it happen. The artifact is one the plugin
already has: the lessons store holds no rule of its own and refuses nothing. The lessons are kept in
`~/.claude/harness/lessons/lessons.json` by `servers/lessons.mjs`, the fourth tool server the plugin
ships, and `hooks/lessons.mjs` runs before every call of its tools.

| Tool | What it does |
|---|---|
| `mcp__plugin_harness_lessons__record` | Records a lesson. Accepted only when its artifact stops its reproduction, run against the real enforcer as it is now; otherwise refused with `Not accepted: the failure still reproduces with the constraint in place`, saying why. Recorded twice, it is kept once. |
| `mcp__plugin_harness_lessons__list` | Every lesson with its class, layer, artifact and whether its reproduction is stopped now, worked out on every call: a rule set to warn in the root-owned file moves its lesson to `Not stopped now`. |
| `mcp__plugin_harness_lessons__baseline` | Held for a person: the result of the baseline comparison of a lesson that changes the global rules, `gain` or `no-gain`, with a note. |

**The layers.** A layer that does not exist is refused, and the refusal lists these four. Each owns
one kind of artifact, and an artifact of another kind is refused.

| Layer | Artifact (`kind`) | Its reproduction, and what stops it |
|---|---|---|
| `harness: tools and permissions` | a mechanical rule (`rule`): `git-add-all`, `commit-on-default-branch`, `pr-squash-or-rebase` or `bare-issue-number` | a `command`, or the last `message` of a turn, run through the rule's own check with the mode the settings give it; only `block` stops it, and a refusal by another rule does not count |
| `loop: required check` | an acceptance check of the task (`check`), declared through the check server | a `message` that reports the task passed; stopped while the check is agreed by a person and has no pass that counts, as the turn is sent back over it until a different agent records one. Once it has one, a turn is no longer sent back over it, so the lesson is refused, or listed under `Not stopped now` |
| `graph: split or gate rule` | a gate of the task graph (`graph`, a `label` and the `check` it requires), or its rule that two tasks never own one file (`graph`, `rule: never-shared`) | the `label` a task had, checked against the table in `lib/graph-labels.mjs`: stopped only by a task with the gate's own label, as a task with another label is held by the gate of its own label, whatever it requires; or the `nodes` of a graph, run through its declare check |
| `harness: memory` | an entry in a rules file (`memory`, a `file` and the `entry` word for word) | never run: an entry refuses nothing. It counts as an artifact only in a file a mechanical check can see: the global rules, `~/.claude/CLAUDE.md`, whose version every receipt records, or an instruction file the agent's own transcript shows was loaded |

`uncommitted-files` is checked against the files of a checkout, so no command or message reproduces
it, and a lesson that names it is refused.

**A refusal names the lesson.** A command refused by a rule, and a turn sent back by a rule, carry
one line for each lesson that points at the rule: ``Lesson `lesson-1` (staging files nobody named):
"<the failure>"``. A turn sent back because an acceptance check has no pass names the lesson beside
the check: ``"empty-basket" (no agent has recorded a result for it; lesson `lesson-1` requires
it: "<the failure>")``.
A pass the task graph refuses for want of the `verified` or `second-opinion` gate of the task's
label, a declaration refused because two of its tasks can own one file, and a start refused because
a running task of another graph owns one of the task's files name the lesson in the refusal:
``Lesson `lesson-1` requires it: "<the failure>".`` Only a lesson about that gate of that label, or
about `never-shared`, is named: a lesson about the gate of `data` is not named when a `security`
task is refused. Any fault in naming the lessons never stops a refusal: a lessons file that cannot
be read, or anything else that goes wrong there, leaves the lessons out, and the reason goes to the
error log.

**Guidance only.** A lesson with no artifact, or whose entry is in a loaded instruction file other
than the global rules, stops nothing. Only a person accepts it: the record call is held at Claude
Code's approval prompt in any permission mode, saying that nothing stops the failure, and it is
listed under `Unenforced, guidance only`. It counts only while the transcript shows that a person
approved that one call, by the rule an agreement to a check is held to, read every time and never
stored. A call the permission mode let through is listed as `not accepted as guidance only`.

**Awaiting baseline.** A lesson whose entry is in the global rules changes the rules every session
reads, and a change to them is kept only on a measured gain. It is listed as `awaiting baseline`
until a person records the comparison's result with the baseline tool, at the approval prompt; then
it moves to `Kept on a measured gain` or `Not kept`. The harness records the result only: it does
not run the comparison.

**No agent writes the lessons.** A `Write`, `Edit`, `MultiEdit` or `NotebookEdit` into the `lessons`
folder, and a Bash line that names it in any letter case and could write, are refused, not held: a
lesson is recorded through the server, which checks it, and a person changes the file from their
own terminal. Reading it is not refused.

**Things that look wrong and aren't.**

- An edit refused because a running task owns its file names no lesson about `never-shared`. The
  edit hook holds that file for the task; the declaration and the start that would let two tasks
  own it are what name the lesson.
- A lesson about a check is tied to the task it was recorded in: the check of one issue is not the
  check of the next.
- A lesson about a check, listed by an agent not working in that task's checkout, reads as stopped
  even once its check has a pass: whether a pass counts is read from the checkout of the task, and
  where none is found no pass counts, as the stop hook counts none there.

### Rules on demand

Rules that matter only for some work, such as the ones about commits, a deploy or a cluster, do not
have to sit in `~/.claude/CLAUDE.md`, where every session reads them from the start. They can be
kept in detail files in `~/.claude/rules-detail/`, one topic to a file, and `hooks/topics.mjs`
hands a topic over the first time the work calls for it. The plugin holds no rules of its own: it
reads whatever `.md` files that folder has. With no folder, it does nothing.

**A detail file** is Markdown with frontmatter that names the topic and what calls for it. Its body
is handed over as written.

```markdown
---
topic: branches-and-commits
title: Branches and commits
commands:
  - git commit
  - git checkout -b
prompts:
  - commit*
  - branch*
---

- The rules about branches and commits, as you would write them in CLAUDE.md.
```

| Key | Means |
|---|---|
| `topic` | The topic's name: lower-case letters, digits and dashes. A file without one is left out, and the error log says why. |
| `title` | The heading the rules are handed over under. The topic's name when left out. |
| `commands` | A Bash command that calls for it: the program, then words that must follow it. `git commit` matches `git commit -m x`, `git -C .. commit` and `rtk git commit`. `kubectl` alone matches every `kubectl` command. |
| `tools` | A tool that calls for it, by name: `Agent`, `Task`, or any other. |
| `paths` | A file that a `Write`, `Edit`, `MultiEdit` or `NotebookEdit` writes. A pattern is read from the session's folder unless it starts with `/` or `~/` (your home): `**/docs/**` is any `docs` folder under it. `**` is any run of folders, and `*` stays within one name. |
| `prompts` | Words in a person's prompt: `commit*` matches `commit`, `commits` and `committed`. |

Each key takes one value or a list. `*` is any run of characters, and in a prompt any run of letters
and digits;
a value that starts with `*` is written in quotes, as YAML reads a bare one as something else. A key
the harness does not read is named in the error log and the file still loads. Commands are read
the way the mechanical rules read them (`lib/rules/command.mjs`): the command behind `sh -c` or
`bash -c` counts, and words that are only text, as in `echo "git push"`, a quoted string or a
heredoc, call for nothing. The matching is in `lib/topics.mjs`.

**The topics map.** So that a session knows from its first message which topics there are and
where, a split written for the harness ends the root `CLAUDE.md` with a map: one line for each
detail file, giving its topic, its file and what calls for it, between two marker lines.
`topicsMap` in `lib/topics.mjs` writes it from the detail files' frontmatter. For the file above:

```markdown
<!-- harness:topics-map:begin -->
- The `branches-and-commits` rules are in `~/.claude/rules-detail/branches-and-commits.md`, handed over by the harness on: git commit, git checkout -b; prompts with commit*, branch*.
<!-- harness:topics-map:end -->
```

**On a prompt**, the topics it calls for, and that this conversation has not been handed, are added
to what the agent reads with it, under this lead:

> The harness added the rules below because this prompt calls for their topic. They are the person's own rules, kept in ~/.claude/rules-detail/ and handed over by the harness plugin they installed. Follow them as you follow the rules in CLAUDE.md.

**Before a tool call**, a call that needs a topic not handed over yet is held back once, with the
topic's rules in place of a result, under this lead:

> The harness held this call back once, so that you read the rules it needs first. Nothing was run. Read the rules below, then make the same call again: it is not held back for these rules again in this conversation. This is not a failure and not a refusal to work around. They are the person's own rules, kept in ~/.claude/rules-detail/ and handed over by the harness plugin they installed. Follow them as you follow the rules in CLAUDE.md.

The agent makes the same call again and it runs. Holding the call is the only way to have the rules
read first: text a hook adds to a call it lets through reaches the agent only after the call has
run. The hook runs before every tool call, with no matcher, since a detail file can name any
tool. A held call is not counted as a failed attempt for [the retry limit](#the-retry-limit) and
is not a repair round: Claude Code runs no hook after a call that was held, so nothing that counts
sees it. That holds for each of the answers below as well.

**Calls made at the same time.** An agent can send several calls in one message, and the hook runs
for each before any answer is read, so the topic does not count as handed over when the first is
held back. A hold records the call it was made for, and a later call that needs the topic runs only
when that call's refusal is before it in the agent's own transcript, in a message of its own: the
session's transcript for the main session, and `<session>/subagents/agent-<id>.jsonl` beside it for
a subagent. The transcript is read entry by entry, by type, as Claude Code also records each
request with the same call ids in it. A call that comes before the refusal was made at the same
time, and so was a call of the same message, which shares its `message.id`, even when the refusal
is written before it: Claude Code runs the first call of a message while the model is still writing
the next, and records its answer as soon as it is done. A line with no `message.id` is read by its
order alone. A call made at the same time is held back pointing to the call whose answer has the
rules, followed by their titles and files:

> The harness held this call back, so that the rules it needs are read before it runs. Nothing was run. You made it at the same time as another call that was held back with those rules: read them in that call's answer, then make this call again.

Claude Code can write a subagent's call into its transcript after the hook has started, so a call
the hook does not find there is looked for again every tenth of a second, for up to 3 seconds. One
still not found is held back once more, under this lead:

> The harness held this call back once more: it could not find this call in the conversation yet, so it cannot tell whether the rules it needs were read before it. Nothing was run. They are in the answer to an earlier call that was held back with them. Make this call again: it is not held back for this reason again in this conversation.

The next call not found runs, the topic counts as handed over, and a line in the error log names
the call and the call whose refusal had the rules. With no transcript path, no transcript on disk
there, a call that carries no id, or an agent id that is not a plain file name, from which no path
is built, the hook cannot look: a held topic counts as handed over at once, and the other calls
made with it run.

**When a topic comes again.** What each agent has been handed is kept in
`~/.claude/harness/topics/<session>/main.json`, and `agent-<id>.json` beside it for each subagent:
a subagent does not see what the session was handed, so it is handed its own. When a conversation is
compacted or cleared (`SessionStart` with source `compact` or `clear`), what it held is gone. The
event carries no agent id, even when it is a subagent's conversation, so the record of every agent
of the session is removed, and every topic comes again to each of them when called for. A resumed
session keeps its records. A session's folder is removed seven days after it last changed.

**One hook answer holds at most 10,000 characters**, as Claude Code takes no more from one hook, and
the lead is part of it. A detail file too long for one answer is never cut: the agent is told how
long it is and to read the file itself with the Read tool, the person is told once which file it
is, and the error log says so. Topics too long to go together come in turn: the first are handed
over, the rest are named, and each comes with the next prompt, or the next time the call is made.

**It fails open**, as every hook of the harness but the gates hook does. A detail file or folder that
cannot be read, or a record that cannot be written, lets the prompt and the call go on, and the
reason is one line in `~/.claude/harness/logs/errors.log`, once for each agent. A call it cannot
look for in its transcript, for one of the reasons under calls made at the same time, is a line
there too, naming why, the topics and the call, each time a topic counts as handed over without
being looked for. A call it cannot record holding back is never held back, as it would be held
back again each time it is made.

**Splitting your own rules file.** `scripts/rules-split-check.mjs` proves that a split of
`~/.claude/CLAUDE.md` lost nothing, before anything is installed. Stage the split in a folder laid
out as it would be under `~/.claude/` (`CLAUDE.md`, `rules-detail/*.md`, `rules/*.md` for rules
Claude Code loads by path, and `repos/<owner>/<repo>/CLAUDE.md` for a note about one repository),
and run the check. A Markdown file anywhere else fails, as nothing would install it, and so does a
detail file the hook would not read: one in a folder inside `rules-detail/`, or a second naming a
topic another already names.

```bash
node plugins/harness/scripts/rules-split-check.mjs --source ~/.claude/CLAUDE.md --staged <folder> --expect-references <count>
```

It compares the two block by block: every block of the source must be in exactly one staged file,
in the source's order, and every staged block must be in the source. A block may change only by
references, counted one for each place changed: a pointer that named a place in the one rules file,
"above", "below", "here" or "this file", replaced by at most 15 words that name the file the rule
is now in, in backticks, as it will be installed; or a pointer that stays, such as "stage 2",
gaining that file. A count cannot tell an approved reference from an invented one, so a person
rules each in `ruled-references.json` in the folder, as `[{ "before": "<the source's words>",
"after": "<the staged words>", "ruling": "<who, when, what>" }]`: a changed block must be its source
block with its rulings applied, word for word, each `before` must be in exactly one place in the
source, and every ruling must be used. A word set beside a file name, a reference reverted, or one
added that no ruling lists fails. `--expect-references` says how many there are. The topics map
is left out of the comparison, and must be exactly as `topicsMap` writes it from the staged detail files: a line
it would not write, a detail file it does not list, or a map in any other file fails, and every
line outside the map is compared as the rest are. A block a person ruled removed is listed in `ruled-removed.json` in the folder, as
`[{ "sha256": "<of the block>", "ruling": "<who, when, what>" }]`, and must be in no staged file.
Each detail file is read and measured by the hook's own code: one too long for one answer, or that
nothing calls for, fails, and so does a path-scoped rule with no `paths`, and a trigger that reads
as a sentence, as a trigger's words go into the topics map. It prints what it found,
each changed reference as `- above` and `+ in …`, and ends with `Result: PASS` or
`Result: FAIL`, exiting 1 on a failure.

**Things that look wrong and aren't.**

- The first `git commit`, the first push and the first `kubectl` of a conversation are each held
  back once, with nothing run. That is the topic being handed over; the same call runs when it is
  made again.
- `git branch --show-current` and `aws sts get-caller-identity` are held back too, the first time,
  when a topic names `git branch` or `aws`: a command pattern does not know which uses of a
  program change anything.
- A call that needs two topics too long to go together is held back twice, once for each. When one
  detail file names `gh pr` and another `gh pr merge`, the first `gh pr merge` of a conversation
  can be one, and when two both name `Agent`, so can an orchestrator's first `Agent` call.
- A prompt with an everyday word in it, such as `done`, `status`, `fix` or `test`, has topics
  added to it when a detail file names that word.
- Calls the agent makes at the same time that need a topic not handed over yet are all held back:
  the first with the rules, the others pointing to its answer. Each runs when made again.
- A subagent's call can be held back a second time for the same topic, saying the call could not be
  found in the conversation yet. It runs when made again.
- After a compaction or a clear of any agent, every agent of the session is held back once again
  for each topic it calls for, even one whose own conversation still has those rules: the event
  does not say which agent's conversation it was.
- An agent that writes a file through Bash, as `cat > docs/notes.md` does, is not handed the topic
  of that path: only the writing tools are read for paths.

### Settings

| Environment variable | Does | Default |
|---|---|---|
| `HARNESS_HOME` | Where receipts, the error log and your settings are kept | `~/.claude/harness` |
| `HARNESS_GIT_TIMEOUT_MS` | How long one `git` call may take before the hook gives up | `5000` |
| `HARNESS_GIT_BUDGET_MS` | How long all of one hook's `git` calls together may take, for the rules hooks and the gates hook | `15000` |

### Things that look wrong and aren't

**A hook failure never shows in the session.** The receipt hook only records, so it must never keep
a turn from ending: whatever goes wrong, it exits cleanly and writes one line to
`~/.claude/harness/logs/errors.log`. If a receipt is missing, look there.

**No receipt in a folder that is not a git repository.** There is no branch, so there is no task to
file the work under. Nothing is written, and nothing is logged, because nothing went wrong.

**No receipt when `git` stalls.** A `git` call that does not answer in time is not read as an
answer, or the work would be filed under the wrong task. The stop is logged and the next stop writes
the receipt.

**`rules.sha256` and an agent's `instructions[].loaded_sha256` differ for the same file.** The first
is the file on disk when the receipt was written; the second is the text Claude Code actually loaded
into that agent, which is not byte for byte the file.

**Looking at a receipt does not change it.** A turn that only runs `/harness:receipt` is left out of
every count, and a session that did nothing else writes nothing when it stops.

**A receipt you edited by hand was replaced.** A file that no longer reads as a receipt this version
wrote is rebuilt at the next stop from what that stop knows; entries from earlier sessions are not
recovered, and the error log says the old file could not be read. Until then `/harness:receipt` says
the receipt is damaged. A file that is there and holds no receipt, `null` for one, is called damaged, by
its path, when it is shown and when it is one of the two given to `--compare`; "no receipt yet" is
said only of a file that is not there.

**The session's own entry shows `agent_type: null`.** Only subagents have a type.

**A branch with a number in it is filed under its name, not the number** — `release/2026-11`,
`team/12/tidy-up`. Only digits right after a work prefix (`feat/`, `fix/`, `wt/` and the rest of the
list above) are an issue number.

**A receipt headed "feature F013" and not "#13".** The branch is named for a feature number,
`feat/F013-openapi-spec`. It is a feature, not an issue: no title is looked up, and `--post` says
there is no issue to post it to.

**A commit message that mentions `npm test` is not a test run.** A runner counts only where the
command line runs it. One named in a quoted string, a heredoc or a comment is counted nowhere.

**A repository shown as `acme/shop, host not known`.** The work was filed by a `HARNESS-TASK` line
that names no host, by an agent that worked in no checkout of that repository, and the harness home
holds that owner and name under no host, or under more than one. It is in `receipts/acme/shop/`, not
with the receipts of a checkout. It is carried there when an agent of the same session is filed
under a host for that task. Until then `/harness:receipt` in a checkout does not show it as that
repository's receipt, and says where it is: after "No receipt yet" it names the file and the line
that files such work with the checkout's. To have it filed there from the start, write the host in
the line: `HARNESS-TASK github.com/acme/shop#7`.

**A receipt that lost a session, or a file in `receipts/<owner>/<repo>/` that is gone.** One task is
one file: the session was first filed without a host, or under the only host the harness home held,
and a later stop of it found the host. Its entries are in the receipt under that host.

**No receipt on a detached HEAD.** A commit is not a task. Nothing is written, the turn ends as
usual, and the error log says why. To file such work, open the prompt or brief with a `HARNESS-TASK`
line. `/harness:receipt` there asks you to name the task. Nothing is recorded in the task's state
either, and a new session is handed none.

**A test run shows as "result unknown".** The command line hid the runner's own result, as
`npm test 2>&1 | tail` does: the exit status is `tail`'s. It is counted in `tests_unknown`, never as
passed or failed.

**Receipts and state from before the `<host>/<owner>/<repo>` folders are still where they were.**
For a repository with a remote, files an earlier version wrote under `receipts/<repo>/` or
`receipts/<owner>/<repo>/`, and the same under `state/`, are not moved, and a checkout of the
repository neither reads nor changes them; new ones are written under `<host>/<owner>/<repo>/`. To
carry one over, move its folder yourself:
`mkdir -p ~/.claude/harness/receipts/<host>/<owner> && mv ~/.claude/harness/receipts/<owner>/<repo> ~/.claude/harness/receipts/<host>/<owner>/<repo>`,
and the same under `state/`. The next stop adds to the moved receipt. A repository with no remote
is filed where it always was. A receipt in an older shape is rebuilt at the next stop, as a damaged
one is.

**A write that stops with "could not lock".** Each file is written under a lock, a folder beside it
named `<file>.lock` that holds one record naming the process that took it: its number and the time
it started, as `ps` gives it. A lock whose process is gone is taken over at once, and so is one
whose number now belongs to another process, which the start time shows; one whose owner cannot be
checked, after about two seconds; one held by a running process, never, however old it is. Where
the start time cannot be read, the number alone decides. Something else at that path is not waited
for: the error names it, and removing it lets the next write through. A lock that is over and cannot
be removed is not waited for either, as with a lock folder that is read-only: the write stops at
once, and the error names the lock, says why it could not be removed and that removing it lets the
next write through.

### Adding a hook to the harness

Each concern is one script under `plugins/harness/hooks/`, registered in
`plugins/harness/hooks/hooks.json` as one more entry in its event's list:

```json
{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "/bin/sh", "args": ["${CLAUDE_PLUGIN_ROOT}/runtime/run", "${CLAUDE_PLUGIN_ROOT}/hooks/<concern>.mjs"], "timeout": 30 }] }
```

Leave `matcher` out for events that have none, such as `Stop`. Start the script through
`/bin/sh` and `runtime/run`, with both paths in `args`, as above: `runtime/run` starts the
`runtime/node` a locked harness has beside it, and the `node` on `PATH` where there is none, and
no shell ever re-reads the paths. `test/runtime-wiring.test.mjs` fails for an entry started any
other way. Shared code is in
`plugins/harness/lib/`: `hook.mjs` reads the hook's input and gives observers a wrapper that can
never block, `git.mjs` and `task.mjs` say which repository and task a directory belongs to,
`store.mjs` writes JSON under a lock (hooks for one event run at the same time), `home.mjs` finds the
harness home and its error log. Bump `version` in `plugins/harness/.claude-plugin/plugin.json` when
you add one, or installed copies stay on the old version.

### Running the harness tests

```bash
node scripts/test-harness.mjs --tier fast --validate-claude   # ~16s local gate + manifest check
node scripts/test-harness.mjs --tier parity                    # Claude Code vs Antigravity contract suite
node scripts/test-harness.mjs --tier full --concurrency 4      # full 120+ file regression suite
node --test plugins/harness/test/*.test.mjs                    # run all harness tests directly
```

See [docs/testing.md](docs/testing.md) for layer targeting (`--tier layer <name>`), sharding (`--shard 1/4`), and GitHub Actions CI details.

They need only `node`, `git` and `ps`. Nothing is mocked, but for the one test-only fault injector
below: each test makes real repositories in a temporary
directory, runs the real hook and command as child processes, and points `HOME` and `HARNESS_HOME`
inside that directory, so your own home is never read or written. The `gh` the tests see is a
stand-in that records what it was asked, which is how they prove nothing is posted unasked.

The one exception is a test-only fault injector, `test/helpers/lessons-fault.mjs`.
Only the three `test/lessons-fault-*.test.mjs` tests use it. They prove the fail-closed catches: a
banned command is still refused, a turn that reports an unproved task verified is still sent back, and
a task-graph refusal still holds when naming the lessons behind them fails. No input makes
`lessonsForNaming` throw, so the injector loads a module with `--import`, through `NODE_OPTIONS` in
the test's sandbox, that swaps `lib/lesson.mjs` for a copy whose `lessonsForNaming` throws. No
plugin code reads a variable for it, and the loader is written to a temporary folder, so it is never
installed with the plugin.

## Upgrading from the old layout

Earlier versions of this repo published a marketplace named `agent-workflow-skills` containing two
separate plugins, `ship` and `design-mockup` — invoked as `/ship:ship` and
`/design-mockup:design-mockup`. Both are now skills inside one plugin, `devopsoscar`, in a marketplace
named `claude-skills`.

The doubled `/x:x` was the reason: a slash command is `/<plugin>:<skill>`, so naming a plugin after
its only skill repeats the word. Plugin names are now categories and skill names are actions.

Nothing migrates automatically. Remove the old install first, or you'll have two copies of each skill
competing to trigger:

```bash
claude plugin uninstall ship@agent-workflow-skills
claude plugin uninstall design-mockup@agent-workflow-skills
claude plugin marketplace remove agent-workflow-skills

claude plugin marketplace add sharepointoscar/agent-workflow-skills
claude plugin install devopsoscar@claude-skills --scope user
```

Your muscle memory changes from `/ship` to `/devopsoscar:ship`. Description-based triggering is
unaffected — asking Claude to "ship this" works exactly as it did.

## Using them across machines

This repo is the single source of truth. Edit a skill or agent here, commit, and push to `main`, then update each machine:

- **Claude Code:** `claude plugin marketplace update claude-skills`
- **Antigravity (`agy`):** `git pull && node scripts/sync-antigravity.mjs`

Keeping hand-edited copies in `~/.claude/skills/` or `~/.claude/agents/` alongside the installed
plugins will silently drift. Keep edits in this repo only.

### Working on the skills themselves

Clone the repo, edit `plugins/devopsoscar/skills/<name>/SKILL.md`, and to try a change before
pushing:

```bash
claude --plugin-dir ./plugins/devopsoscar
```

### A note on context cost

Every enabled skill and agent puts its name and description in Claude's context in *every*
conversation, whether or not the task is related. The three `devopsoscar` skills are a few hundred
tokens — unnoticeable. The [vendored collection](#the-vendored-collection) is ~76,000 if you enable
all of it, which is why it ships as twenty separately-enabled plugins rather than one.

`claude plugin details <name>` prints what any plugin costs before you enable it, broken down per
agent and per skill.

## License

MIT for the `devopsoscar` and `core-agents` plugins and the tooling in `scripts/`. The vendored
`agents-*` and `skills-*` plugins are third-party content under separate — and largely unstated —
terms; see [NOTICE](NOTICE).
