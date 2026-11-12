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
~/.claude/harness/receipts/<host>/<owner>/<repo>/<task>.json
```

`<host>/<owner>/<repo>` is the repository as its `origin` remote names it: the host it is on
(`github.com`, or a GitHub Enterprise host), then its owner and its name. So every worktree of one
repository files into the same place, and neither two repositories of the same name under two
owners nor one owner and name on two hosts ever share a file. The remote is only read, never
fetched. The host is the name alone, in lower case: a user name, a token or a port in the remote is
never part of it and is never written anywhere. A repository with no remote has no host and no
owner and keeps one folder, named for the folder that holds its git directory:
`receipts/<repo>/<task>.json`.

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
| a detached HEAD | not filed, unless a `HARNESS-TASK` line names the task (below) |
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
| `agents[]` | One entry per agent that worked on it — the session's own and each subagent — with its type, models, effort, tools with counts, files read, instruction files loaded, test commands each with its result (`passed`, `failed`, or `unknown` with the reason), retries, user prompts, user corrections, and its handoff |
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
  person interrupted a turn or refused a tool call. In a headless session nobody is asked: a call
  the permission settings refuse is written to the transcript the same way (seen on Claude Code
  2.1.311), and is counted as a refused tool call too.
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
the other by it.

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
so one that ignores the request cannot hold the agent's tool call. The use case is the first
paragraph under the issue's `## Use case` heading, the same one a receipt shows. Both are kept on
one line, without the characters that do not show (below), the title to 300 characters and the use
case to 600. When `gh` cannot answer, the entry is recorded all the same and the state says the
title is not known and why; it is not asked again. A record written before titles were kept asks
once, at its next record. Later records, `show` and a starting session ask GitHub nothing.

**Recording.** The agent calls a tool. The plugin ships a tool server, `servers/state.mjs`, which
its manifest declares under `mcpServers`; Claude Code starts it with the session, and one server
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
  answers names the task it recorded under: an issue by its number, a feature by its feature number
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
  told the title is not known and why. The title and the use case are quoted, and a line says they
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
task with no state, hands it nothing. `SubagentStart` carries no brief and no id of the `Agent`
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

Five rules a script can decide with no judgement are held by hooks, for the session and for every
subagent. A banned command is refused before it runs, and the agent reads the rule where the
command's output would have been. A turn that would end with a rule broken is sent back to work,
with the rule as its next instruction.

| Rule | Held | What is refused |
|---|---|---|
| `git-add-all` | before a Bash command | `git add .`, `git add -A`, `git add --all`: files are added by path |
| `commit-on-main` | before a Bash command | a `git commit` that would land on `main` |
| `pr-squash-or-rebase` | before a Bash command | `gh pr merge` with `--squash` or `--rebase` |
| `uncommitted-files` | when a turn ends | ending with uncommitted files in the repository the session is in |
| `bare-issue-number` | when a turn ends | a last message that names an issue as `#12` with no title after it |

What the agent reads names the rule, quotes it, shows what broke it and says what to do instead:

```
Refused by the harness: this command was not run.

Rule `git-add-all`: "Files are added by explicit path. `git add .`, `git add -A` and `git add --all` are refused."
Found: git add .
Instead: add each file by its path, as in `git add path/to/file`.
```

**Each rule has a mode:** `block`, which is the default, `warn` or `off`. Set it by the rule's name
under `rules`, in either of two JSON files. `~/.claude/harness/config.json` holds for you everywhere;
`.claude/harness.json` at the top of a repository holds for that repository and wins, rule by rule.

```json
{ "rules": { "uncommitted-files": "warn", "bare-issue-number": "off" } }
```

With `warn` the command runs, or the turn ends, and the same words are shown as a warning: to the
agent and to you for a command, to you alone for a turn, since the agent has stopped. With `off`
nothing is said. A settings file that is wrong never switches a rule off: broken JSON, a rule name
that does not exist, or a mode that is not one of the three leaves the rule at `block`, and the next
refusal says what is wrong with the file and tells the agent to tell you. The repository's file is
an ordinary file in the repository, so a change to it, by anyone, shows in the diff.

**A command is read the way a shell reads it.** `git` and `gh` are found wherever they sit on the
line: after `cd src &&`, in a chain of `&&`, `;` or `|`, behind `env A=b`, `rtk`, `command` or
`time`, inside `bash -c '…'`, `$(…)`, a subshell and a shell function, written `f() { … }` or
`function f { … }`. `--all` is refused under every name git reads as `--all`: cut short, as in
`git add --al`, and as `--no-ignore-removal`. Text that only mentions a command is not a command:
`echo "git add ."`, a commit message, a comment, the body of a heredoc. A commit is judged where it
would land: `cd` and `git -C` on the line are followed, and so is a branch the same line makes,
moves to or goes back to with `-`, so `git switch -c fix/12-upload && git commit -m …` runs from
`main`, and `git checkout - && git commit -m …` is refused when the branch before was `main`. A
move git will refuse changes nothing: `-b` with a branch that exists, or a branch another work tree
holds, leaves the commit after it where the repository already is.

**A turn is sent back once.** The stop that follows is let through whatever state things are in, so
a rule that cannot be satisfied never keeps you from getting your turn back.

**An issue number is titled** when its title follows it on the same line: `#12 · Title`,
`#12: Title`, `#12 — Title`, `#12 Title` with a capital, `#12 (Title)`, or a table row
`| #12 | Title |`. After `·`, `:` or a table bar the title may start with a digit, as in
`#12 · 3 files at once`; after a dash it may not, so the range `#12–14` is still bare. Code, in a
block or inline, the address of a link, and a number named as a pull request (`PR #12`) are not
read.

Things that look wrong and aren't, for these rules:

- **"Stop hook error occurred" when a turn is sent back, and "hook error:" before a refusal.** That
  is how Claude Code announces a hook that held something. The hook worked.
- **`git add .gitignore` and `git add ./src/a.py` run.** They are paths. So do `git add -u`,
  `git add src/`, `git add *` and `git commit -a`: the rule is about `.`, `-A` and `--all`.
- **`gh pr merge --merge` runs**, and so do `git merge` and `git push` on `main`. These rules are
  about how a pull request is merged and where a commit is made, not whether to merge.
- **The first commit of a new repository is refused** when it is made on `main`. Start on a branch,
  or set `commit-on-main` to `off` in that repository.
- **A turn that changed nothing is sent back** because files were already uncommitted when it
  started. The rule looks at the repository, not at who changed what.
- **A turn ends with the rule still broken** after it was sent back once. Once is the limit.
- **"The #1 reason" is sent back.** Anything shaped like an issue number is read as one; write it in
  words. And **"#12: it works now" is let through**: words in the place of a title are taken for
  one, because the hook cannot check a title against the tracker.
- **A rule did not fire for a command inside a script, an alias, `xargs` or `sudo`.** Only what is
  spelled out on the command line is read.
- **Nothing was refused when `git` stalled or the hook broke.** A rules hook that cannot check lets
  the command run, or the turn end, and writes why to `~/.claude/harness/logs/errors.log`. It never
  traps you. A hook still running after the 30 seconds Claude Code gives it is stopped by Claude
  Code: the command runs, or the turn ends, and the log has no line for it, because the hook was
  stopped before it could write one.
- **A subagent started in one repository and working in another by absolute path** has its settings
  read, and its uncommitted files looked for, in the directory Claude Code reports for it, which is
  the one it was started in.

A later hook that refuses is built from the same pieces. `lib/hook.mjs` has `guard(name, handler)`,
which lets the action proceed and logs if the handler breaks, and the answers a handler returns:
`denyToolCall(reason)`, `warnToolCall(message)`, `sendBack(reason)`, `tellPerson(message)` and
`pass()`. `lib/config.mjs` has `loadConfig(cwd)`, the two settings files merged into one object,
with a top-level key for each concern.

### Settings

| Environment variable | Does | Default |
|---|---|---|
| `HARNESS_HOME` | Where receipts and the error log are kept | `~/.claude/harness` |
| `HARNESS_GIT_TIMEOUT_MS` | How long one `git` call may take before the hook gives up | `5000` |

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

They need only `node`, `git` and `ps`. Nothing is mocked: each test makes real repositories in a temporary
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
