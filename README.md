# Agent Workflow Skills

Three [Claude Code](https://code.claude.com) skills for building software: one that takes a change
from idea to released-and-verified, one that settles the design visually before any code gets
written, and one that turns a static diagram into a narrated step-through animation.

All three are **project-agnostic**. They read the conventions of whatever repo you're in — test
commands, deploy pipeline, release rules, design tokens — rather than assuming a stack. Nothing about
them is specific to the projects they grew out of.

Alongside them, this marketplace also carries a large [vendored collection](#the-vendored-collection)
— 111 agents and 499 skills gathered from the wider community, grouped so you can install a category
at a time.

> **Upgrading from an earlier install?** The marketplace and plugin layout changed — see
> [Upgrading](#upgrading-from-the-old-layout) before running anything.

## What's in here

Everything ships as a single plugin, `devopsoscar`, in the `claude-skills` marketplace.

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

## Install

**Prerequisite:** [Claude Code](https://code.claude.com) installed. `ship` and `diagram-animator`
need nothing else to produce their main output. `diagram-animator` additionally wants `ffmpeg` on
`PATH` for GIF/MP4/MOV export — without it the HTML and PNG stills still work. `design-mockup`
requires the Stitch MCP server — see below.

Register the marketplace once, then install the plugin. From inside a Claude Code session:

```
/plugin marketplace add sharepointoscar/agent-workflow-skills
/plugin install devopsoscar@claude-skills --scope user
```

Or from your terminal, which works the same way:

```bash
claude plugin marketplace add sharepointoscar/agent-workflow-skills
claude plugin install devopsoscar@claude-skills --scope user
```

`--scope user` makes the skills available in every project on that machine. Drop it to install for
the current project only.

The marketplace is named `claude-skills`; the repo it lives in is `agent-workflow-skills`. You add the
marketplace by *repo*, and install from it by *marketplace name* — hence the two different names in
those two commands.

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
`plugins/devopsoscar`.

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
on Node 22). The `gh` CLI is optional: it prints an issue's title beside its number, and posts a
receipt when you ask for that.

### The change receipt

Every time a session or a subagent stops, a hook writes down how the work on the current task was
produced. Nothing is asked of the model: the receipt is built from the transcripts Claude Code
already keeps. There is one file per task, rewritten on every stop, so stopping again updates it
and never adds a second one:

```
~/.claude/harness/receipts/<repo>/<task>.json
```

The task is the issue the branch is named for. The issue number is the run of digits that opens a
part of the branch name; digits anywhere else are not one.

| Branch | Filed as |
|---|---|
| `feat/7-receipt`, `wt/7-receipt`, `7-receipt` | `7.json` |
| `fix/121-backup-off-compose` | `121.json` |
| `chore/tidy-docs` | `chore%2Ftidy-docs.json` — no issue, so it is filed under the branch name |
| `feat/F013-openapi-spec`, `gsd/phase-3-auth` | under the branch name — `F013` and `phase-3` are not issue numbers |
| a detached HEAD | `detached-<first 12 characters of the commit>.json` |
| a branch name too long to be a file name | the first 182 characters of its encoded name, then `%%` and a hash of the whole name |

`<repo>` is the repository's name on its `origin` remote, or the folder that holds its git directory
when it has no remote, so every worktree of one repository files into the same place.

A subagent is filed under the task of the directory it worked in. One that worked where the session
is belongs to the session's task. One that worked in another worktree or another repository is filed
under that place's branch, in a receipt of its own, both when it stops and when the session does.

A receipt holds:

| Field | What it says |
|---|---|
| `task`, `issue`, `repo`, `remote`, `branch` | Which piece of work this is |
| `session_ids` | Every session that worked on it |
| `rules` | The version of the global rules: the SHA-256 of `~/.claude/CLAUDE.md` |
| `accepted_commit` | The commit the branch was at when the receipt was last written |
| `rollback_commit`, `rollback_basis` | The commit to go back to in order to undo the branch — where it left the default branch (`origin`'s, else `main` or `master`) — and which branch that was measured against |
| `uncommitted_files` | How many files were not committed at that moment |
| `agents[]` | One entry per agent that worked on it — the session's own and each subagent — with its type, models, effort, tools with counts, files read, instruction files loaded, test commands with pass or fail, retries, user prompts, user corrections, and its handoff |
| `tools` | Every tool used, with counts, across all agents |
| `counts` | The totals, always the same keys in the same order. This is the block two runs are compared by |

How the counts are defined, since two receipts are only comparable if a count always means the same
thing:

- **Tool calls** are every call an agent made, including the ones that failed or were refused.
- **Files read** are the files the Read tool was pointed at.
- **Test commands** are Bash calls that start a known test runner (`npm test`, `node --test`,
  `pytest`, `go test`, `cargo test`, `vitest`, `jest`, `playwright test` and the like); a run passed
  if the command did not fail. The list is in `plugins/harness/lib/test-commands.mjs`.
- **Retries** are calls identical to the agent's previous attempt at the same thing, made after that
  attempt failed.
- **User prompts** are the prompts a person typed. A turn Claude Code starts itself, such as the
  notice that a background subagent has finished, is not one. **User corrections** are the times a
  person interrupted a turn or refused a tool call.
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
| `7`, `#7` or a branch name | Shows that task's receipt instead of the current branch's |
| `--json` | Prints the receipt itself instead of the summary |
| `--offline` | Does not ask GitHub for the issue's title |
| `--post` | Also posts the summary as a comment on the task's GitHub issue |

**Nothing is ever posted unless you type `--post`.** The hook never talks to GitHub, and the command
only reads an issue's title. Each `--post` adds one comment, so asking twice posts twice. A branch
that names no issue has nowhere to post and says so.

What you type after `/harness:receipt` reaches the script as text on its standard input, never as
part of a shell command line, so `#7` is read as issue 7 and not as a shell comment. If you run
`plugins/harness/scripts/show-receipt.mjs` yourself in a shell, type `7`, or quote `'#7'`.

### Comparing two runs of the same task

Give each run its own harness home, then put the two `counts` blocks side by side:

```bash
HARNESS_HOME=/tmp/run-a claude …        # the first run, on the task's branch
HARNESS_HOME=/tmp/run-b claude …        # the second run, on the same branch name

jq -rn --slurpfile a /tmp/run-a/receipts/<repo>/<task>.json \
       --slurpfile b /tmp/run-b/receipts/<repo>/<task>.json \
  '$a[0].counts | keys_unsorted[] as $k | [$k, $a[0].counts[$k], $b[0].counts[$k]] | @tsv'
```

One line per count, the first run's value then the second's. An empty value is a count nobody
reported.

### The state of a task

A receipt says how a result was produced. The state says where the work stands, so that a new
session on a task in progress inherits a record and not a retelling of the last conversation. The
agent keeps it as it works; nothing in it is typed by hand. There is one file per task, beside the
receipts and filed the same way, so the state and the receipt of a task always agree on which task
it is:

```
~/.claude/harness/state/<repo>/<task>.json
```

| Field | What it says |
|---|---|
| `task`, `issue`, `repo`, `branch` | Which piece of work this is. `branch` is the one last recorded from |
| `current_step` | The step the work is on, and when it was set. Only the current step is kept |
| `pending_approvals` | What is waiting for a person's approval |
| `decisions` | The decisions that were made |
| `failures` | What failed |
| `artifacts` | What was produced: a file, a commit, a link |
| `updated_at` | When the record last changed |

Every entry is one line of text and the time it was recorded. The state file is the record between
sessions; GitHub stays the tracker. Nothing here replaces an issue, recording never talks to GitHub,
and a state holds no cost or usage figure.

**Recording.** The agent calls `/harness:state`:

| Given after `/harness:state` | Does |
|---|---|
| nothing, or `show` | Prints the state of the task the current branch is named for: the issue by number, title and use case, then every entry with its time |
| `show --json` | Prints the state file itself |
| `show --offline` | Does not ask GitHub for the issue's title |
| `step <text>` | Sets the current step, replacing the one before |
| `decision <text>` | Adds a decision |
| `failure <text>` | Adds something that failed |
| `artifact <text>` | Adds something that was produced |
| `approval <text>` | Adds something that is waiting for a person's approval |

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
- **Entries are only added.** There is no command that removes one, so an approval that has since
  been given is still listed; record the outcome as a decision.
- **The task is the one the command's directory is on.** An agent working in another worktree by
  its path, with its own directory still in the first, records under the first one's task unless it
  runs the command from inside that worktree. The line the command prints names the task it
  recorded under.

What is given after the command reaches the script as text on its standard input (`--args-stdin`),
never as part of a shell command line, so a decision may hold quotes, `$(…)` or a `#`. This holds
for one line of text. The command tells the agent to put a space in place of each line break before
it runs, because text over several lines that holds a line reading exactly `HARNESS_STATE_ARGS`
would end the hand-over there and leave the lines after it to the shell.

**What a session is handed.** A hook on `SessionStart` puts the state of the current branch's task
into the session's context before the first prompt is answered: when a session starts, when it is
resumed or forked, after `/clear`, and after its context was compacted. Asked what step the task is
on and what was decided, the agent answers without reading a file.

- It is handed over as what it is: a record an agent wrote in an earlier session, to be checked
  against the repository, and not instructions from the person. Every recorded text is one list
  item on one line, whatever the file holds.
- **It is at most 6,000 characters**, well under the 10,000 that Claude Code keeps inline before
  it replaces a hook's context with the path of a file. The current step is always there, whatever
  the file holds: on the lines above it, the name of a repository, a branch or a task is cut at 200
  characters and a time at 40. Entries are added newest first, one from each list in turn — pending
  approvals, decisions, failures, artifacts — for as long as they fit. So the oldest entries are
  left out first, and artifacts make room before failures, failures before decisions, decisions
  before pending approvals. Each list says how many entries it has and how many are shown; `show`
  prints them all.
- It ends with the exact three lines that add to the record, so an agent that has the state also
  has the way to keep it true.

An agent learns to record from two places: the description of `/harness:state`, which is in every
session's list of commands, and the lines at the end of the state it is handed. A subagent is not
handed the state: the hook answers the session, and a subagent does not see what its session was
given. Put the state in a subagent's brief when it needs it.

`HARNESS_HOME` moves the state with the receipts.

Three things here look wrong and aren't:

**A branch with no state adds nothing to the session.** No state file means nothing is put into the
context and nothing is logged, because nothing went wrong.

**A state file that cannot be read is said out loud.** The session still starts, and the agent is
told the file could not be read, where it is, and that none of it is in its context, so it does not
take silence for an empty record. The hook leaves the file as it is.

**A damaged state file is kept, not rebuilt.** A receipt can be rebuilt from transcripts; a state
cannot be rebuilt from anything. The next thing recorded renames the damaged file to
`<task>.json.damaged-<time>-<pid>` beside the new one, says so, and starts a new record.

### Mechanical rules

Five rules a script can decide with no judgement are held by hooks, for the session and for every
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

**Only your own settings, `~/.claude/harness/config.json`, may soften or switch off a rule.**
`.claude/harness.json` at the top of a repository may only make a rule stricter there, for instance
`block` where you set `warn`. A softer mode in the repository's file is ignored, and the next
refusal names it, because that file is written by whoever works in the repository, an agent
included.

With `warn` the command runs, or the turn ends, and the same words are shown as a warning: to the
agent and to you for a command, to you alone for a turn, since the agent has stopped. With `off`
nothing is said. A settings file that is wrong never switches a rule off: broken JSON, a rule name
that does not exist, or a mode that is not one of the three leaves the rule at `block`, and the next
refusal says what is wrong with the file and tells the agent to tell you.

**A command is read the way a shell reads it.** `git` and `gh` are found wherever they sit on the
line: after `cd src &&`, in a chain of `&&`, `;` or `|`, behind `env A=b`, `rtk`, `command`, `time`,
`sudo`, `nice`, `timeout`, `stdbuf`, `caffeinate`, `arch`, `xargs` or `find -exec`, inside
`bash -c '…'`, `sh -c`, `eval`, a heredoc or `<<<` string fed to a shell, `echo … | sh`, `$(…)`, a
subshell and a shell function. A git alias is read as what it stands for: `git ci` with
`alias.ci = commit` is a commit, and an alias that starts with `!` is read as a script. Text that
only mentions a command is not a command: `echo "git add ."`, a commit message, a comment, the body
of a heredoc that goes to a file. A commit is judged where it would land: `cd` and `git -C` on the
line are followed, and so is a branch the same line makes, moves to or goes back to with `-`.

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
every hook shares: each command with its program, arguments, directory and the commands sure to have
succeeded before it; pass `{ aliases: false }` to leave git aliases unread. `lib/config.mjs` has
`readConfig(cwd)` and `loadConfig(cwd)`: the two settings files merged, with a top-level key for
each concern, and in `own` what each file holds by itself, for a concern that lets a repository
only tighten.

### Settings

| Environment variable | Does | Default |
|---|---|---|
| `HARNESS_HOME` | Where receipts, the error log and your settings are kept | `~/.claude/harness` |
| `HARNESS_GIT_TIMEOUT_MS` | How long one `git` call may take before the hook gives up | `5000` |
| `HARNESS_GIT_BUDGET_MS` | How long all of a rules hook's `git` calls together may take | `15000` |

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
the receipt is damaged.

**The session's own entry shows `agent_type: null`.** Only subagents have a type.

**A branch whose name opens a part with a number that is not an issue** — `release/2026-11` — is
filed under that number. The harness cannot tell a date from an issue; name such a branch
`release/v2026-11`.

### Adding a hook to the harness

Each concern is one script under `plugins/harness/hooks/`, registered in
`plugins/harness/hooks/hooks.json` as one more entry in its event's list:

```json
{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/hooks/<concern>.mjs"], "timeout": 30 }] }
```

Leave `matcher` out for events that have none, such as `Stop`. Run the script through `node` with
its path in `args`, as above, so no shell ever re-reads the path. Shared code is in
`plugins/harness/lib/`: `hook.mjs` reads the hook's input and gives observers a wrapper that can
never block, `git.mjs` and `task.mjs` say which repository and task a directory belongs to,
`store.mjs` writes JSON under a lock (hooks for one event run at the same time), `home.mjs` finds the
harness home and its error log. Bump `version` in `plugins/harness/.claude-plugin/plugin.json` when
you add one, or installed copies stay on the old version.

### Running the harness tests

```bash
node --test plugins/harness/test/*.test.mjs
```

They need only `node` and `git`. Nothing is mocked: each test makes real repositories in a temporary
directory, runs the real hook and command as child processes, and points `HOME` and `HARNESS_HOME`
inside that directory, so your own home is never read or written. The `gh` the tests see is a
stand-in that records what it was asked, which is how they prove nothing is posted unasked.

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

Run the install commands on each machine — that's the whole sync mechanism. Edit a skill in this
repo, commit, push, then `claude plugin marketplace update claude-skills` everywhere else.

Keeping a second hand-edited copy in `~/.claude/skills/` alongside the installed plugin will silently
drift. Pick one source of truth; this repo is the intended one.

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

MIT for the `devopsoscar` plugin and the tooling in `scripts/`. The vendored `agents-*` and
`skills-*` plugins are third-party content under separate — and largely unstated — terms; see
[NOTICE](NOTICE).
