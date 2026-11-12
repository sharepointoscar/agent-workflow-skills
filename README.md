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
| `production-deploy` | `block` | a command the repository lists as production, unless it is on its default branch, level with what its remote holds of that branch, with everything committed |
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

A shell handed a script that only exists once the line runs cannot be read: `sh -c "$(cat
scripts/deploy.sh)" x prod`, `bash -c "$CMD"`, `eval "$CMD"`, `bash <(cat scripts/deploy.sh)`, and
a here-document, a here-string or an `echo … | sh` the outer shell fills in first. Where
production commands are listed and one would not be let through now, such a line is held as not
judged. A script that is spelled out is read as before, and so is one the inner shell fills in
itself (`sh -c 'echo $HOME'`).

**Changing a gate.** Only the person-wide file, `~/.claude/harness/config.json`, can soften a gate
or switch it off:

```json
{ "gates": { "pr-create": "off", "push-default-branch": "ask" } }
```

A repository's `.claude/harness.json` can make a gate stricter for itself (`"pr-merge": "block"`)
and never softer, because an agent working in the repository can write that file. A softer mode
there is ignored, and the prompt says so. A stricter mode the default branch has committed counts
even when the working copy no longer says so, like the production list. A setting that cannot be
used never switches a gate off.

An agent cannot change the person-wide file. The file tools are refused for any path that leads to
it, and a path is judged by where it leads, not by how it is written: through `..`, through a link
to the file or to the harness home, by a second name for the same file, and in other letter case,
it ends at the same refusal. A Bash line is refused when it names the file and does more than read
it, and when it hands the harness home itself to a program that can move, remove or replace it
(`mv`, `rm -rf`, `ln -sfn`, `cp -R`), since a directory swapped for another is a settings file
rewritten. The same goes for `mv`, `rm` and `rmdir` of a folder that holds the harness home. A
variable the line itself sets is filled in before the path is judged, so `F=<the file>; echo {} >
"$F"` is refused, and a line that names the file and redirects into a path made as it runs
(`> "$(…)"`) is refused too. Reading the file, looking inside the harness home, and changing
anything in it but the settings are not refused. The person can switch this gate off in that same
file.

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
and every file write is then refused with

```text
PreToolUse:Bash hook error: [node ${CLAUDE_PLUGIN_ROOT}/hooks/gates.mjs]: failed; blocking because onFailure is "block"
```

followed by the reason, such as `Error: Cannot find module '…/hooks/gates.mjs'`. For a file write
it opens `PreToolUse:Write`, and after a timeout it reads `timed out` in place of `failed`. The
agent cannot repair this from inside the session, because its own commands are what is stopped. To
get going again, from a terminal: repair the plugin (install it again as above, or in a checkout
put `plugins/harness/hooks/gates.mjs` back) and start Claude Code again, or disable the harness,
which switches off every gate, rule and receipt with it:

```bash
claude plugin disable harness@claude-skills
```

A hook that runs and has nothing to say is not a failure: it exits 0 and prints nothing, and a test
holds it to a tenth of its timeout. The setting needs Claude Code 2.1.295 or later.

When a mechanical rule and a gate both answer the same command, as for `gh pr merge 1 --squash`,
Claude Code takes the refusal: the person sees the rule's refusal and no prompt.

What the gates do not see:

- **What a script, a Makefile target, an alias, `xargs`, `sudo` or `ssh` goes on to run**, a script
  a shell reads from another program (`curl … | sh`, `awk 1 deploy.sh | sh`), and a program whose
  name is made when the line runs (`G=gh; $G pr merge 1`, `"$(which gh)" pr merge 1`). Only what
  is spelled out on the command line is read. A shell handed a script made when the line runs
  (`bash -c "$CMD"`) is held for the production gate alone, as above: the other gates do not see
  what is in it.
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
  files. Write, Edit, MultiEdit and NotebookEdit are held whatever the path. These are closed by
  #16 · [Task] Only a root-owned file can soften an approval gate, after which nothing an agent
  runs under a person's own account can switch a gate off.
- **What the clone remembers of its remote, changed some other way.** Whether a push would move
  the default branch, and whether a branch is level with its upstream, are read from
  `refs/remotes/…` as the last fetch left it. The git commands that write those refs by hand are
  refused (`git update-ref`, `git symbolic-ref`, a `git fetch` or `git push` refspec that ends in
  `refs/remotes/…` from anywhere but the remote of that name, or from it under another branch's
  name), and repointing a remote is held where production commands are listed. Not seen: the
  files under `.git` edited as files (its `config`, its refs), and a copy of the repository made
  with `git clone` or `cp`, whose `origin` is whatever it was copied from, so that a feature
  branch is its default and level there. A deploy pipeline that builds from the server's branch is
  the control that holds here.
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
- **"Level with its upstream" means level with `origin/<default>` as of the last fetch.** The hook
  does not fetch, and what the local branch is set to track does not count.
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
