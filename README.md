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
`time`, inside `bash -c '…'`, `$(…)` and a subshell. Text that only mentions a command is not a
command: `echo "git add ."`, a commit message, the body of a heredoc. A commit is judged where it
would land: `cd` and `git -C` on the line are followed, and so is a branch the same line makes or
moves to, so `git switch -c fix/12-upload && git commit -m …` runs from `main`.

**A turn is sent back once.** The stop that follows is let through whatever state things are in, so
a rule that cannot be satisfied never keeps you from getting your turn back.

**An issue number is titled** when its title follows it on the same line: `#12 · Title`,
`#12: Title`, `#12 — Title`, `#12 Title` with a capital, or a table row `| #12 | Title |`. Code, in
a block or inline, the address of a link, and a number named as a pull request (`PR #12`) are not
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
  traps you.
- **A subagent started in one repository and working in another by absolute path** has its settings
  read, and its uncommitted files looked for, in the directory Claude Code reports for it, which is
  the one it was started in.

A later hook that refuses is built from the same pieces. `lib/hook.mjs` has `guard(name, handler)`,
which lets the action proceed and logs if the handler breaks, and the answers a handler returns:
`denyToolCall(reason)`, `warnToolCall(message)`, `sendBack(reason)`, `tellPerson(message)` and
`pass()`. `lib/config.mjs` has `loadConfig(cwd)`, the two settings files merged into one object,
with a top-level key for each concern.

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

**The limit is one line** in `~/.claude/harness/config.json`, a whole number of 1 or more, or
`"off"`:

```json
{ "retry": { "limit": 3 } }
```

The backstop is another, `retry.backstop`, with the same values, and both can stand in the one
`retry` object:

```json
{ "retry": { "backstop": 10 } }
```

Each is read each time a command that has failed before is asked for again, so a change holds at
once. A repository's `.claude/harness.json` can lower either for that repository and can never raise
one or switch it off, because it is a file an agent working there can write. A setting that cannot be
used leaves the number where it was: a repository asking for more, a value that is neither a whole
number of 1 or more nor `"off"`, a mistyped key, a file that is not JSON. The next refusal says what
was not used and tells the agent to tell you.

**To let a stopped command run again** in the same session, reply in it. Without replying, raise
`retry.limit` in `~/.claude/harness/config.json`, or `retry.backstop` when that is what stopped it,
or delete the session's record.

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
