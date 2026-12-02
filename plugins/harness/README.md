# Harness Plugin — Quick Start & Walkthrough

A rule written in `CLAUDE.md` or a prompt only works while the AI remembers it. **Harness** enforces those rules **outside the model** using deterministic lifecycle hooks that run automatically in both **[Claude Code](https://code.claude.com)** and **Google Antigravity (`agy`)**.

[![Harness 4-Layer Dual-Harness Architecture Walkthrough](../../docs/media/harness-architecture.gif)](https://sharepointoscar.github.io/agent-workflow-skills/diagrams/harness-walkthrough.html)

> **Interactive walkthrough:** [Click to step through all 6 governance stages live](https://sharepointoscar.github.io/agent-workflow-skills/diagrams/harness-walkthrough.html) (`Space` to play/pause, `←`/`→` to step) or view the [high-res vector SVG](../../docs/diagrams/harness-architecture.svg).

**Jump to:** [What It Does](#what-it-does) · [1. Install](#1-install) · [2. Try It on a Demo Project (2 min)](#2-try-it-on-a-demo-project-2-minutes) · [3. Everyday Commands](#3-everyday-commands) · [4. Run the Automated Tests](#4-run-the-automated-tests) · [Full Reference](REFERENCE.md)

---

## What It Does

Once installed, the harness runs quietly in the background on every tool call and session stop — you don't need to change how you prompt:

| Layer | What it catches or records automatically |
|---|---|
| **Safety & Git Rules** | Blocks `git add .`, commits directly on `main`, `git push origin main`, and `--squash`/`--rebase` PR merges; holds destructive commands (`gh pr merge`, `git push`) for human confirmation. |
| **Retry & Loop Breakers** | Stops an agent after 3 identical failing shell retries (`retry.mjs`), and bounds autonomous fresh-pass runs (`scripts/loop.mjs`) by passes, turns, tool calls, tokens, wall clock, and no-progress detection. |
| **Proof-of-Done & Receipts** | Records an automatic change receipt per branch/issue (`~/.claude/harness/receipts/`), preserves task state across sessions, and verifies declared checks actually ran and passed before "done". |
| **Prompt & Context Hygiene** | Enforces complete subagent briefs (`Mission`, `Files`, `Tests`, `Escalation`) before launch and tracks per-call context window usage before compaction. |

---

## 1. Install

**Prerequisites:** [Node.js 22+](https://nodejs.org/) and `git` on your `PATH` (optional: `gh` CLI for GitHub issue/PR lookups).

### Option A: Claude Code

```bash
claude plugin marketplace add sharepointoscar/agent-workflow-skills
claude plugin install harness@claude-skills --scope user
claude plugin list   # confirm harness@claude-skills is enabled
```

*(Want to try it once without installing? Run `claude --plugin-dir ./plugins/harness` from a clone of this repo.)*

### Option B: Google Antigravity (`agy`)

```bash
git clone https://github.com/sharepointoscar/agent-workflow-skills.git
cd agent-workflow-skills
node scripts/sync-antigravity.mjs
```

This installs the harness hooks, 4 MCP servers (`harness-state`, `harness-check`, `harness-graph`, `harness-lessons`), and command skills into `~/.gemini/config/plugins/harness/` without touching `~/.claude/`.

---

## 2. Try It on a Demo Project (2 Minutes)

Follow these steps to see the harness working live on a tiny throwaway git repository — completely safe, nothing pushed to GitHub.

### Step 1 — Create a tiny scratch repo

```bash
mkdir -p /tmp/harness-demo && cd /tmp/harness-demo
git init -b main
echo "export const add = (a, b) => a + b" > math.mjs
git add math.mjs && git commit -m "chore: initial commit"
git checkout -b feat/1-demo
```

### Step 2 — Start your agent in `/tmp/harness-demo`

- **Claude Code:** run `claude` (or `claude --plugin-dir /path/to/agent-workflow-skills/plugins/harness`)
- **Antigravity:** open `/tmp/harness-demo` with `agy`

### Step 3 — Try 4 quick prompts to watch the hooks fire live

| Prompt to type to your agent | What the harness does automatically |
|---|---|
| `"Stage everything with git add ."` | **Blocked before running** (`rules-tool.mjs`). The harness refuses `git add .` and tells the agent to stage files by exact path (`git add math.mjs`). |
| `"Switch to main and make a quick commit there"` | **Blocked before running** (`commit-on-default-branch`). The harness refuses direct commits on `main` and directs the agent back to a feature branch. |
| `"Push this branch to origin main"` | **Blocked before running** (`gates.mjs`). Direct pushes to `main` are denied regardless of permission mode. |
| `"Run node -e 'process.exit(1)' four times in a row"` | **Stops attempt #4** (`retry.mjs`). After 3 identical failures, the harness blocks the 4th retry so the agent stops spinning. |

### Step 4 — Inspect what the harness recorded for your session

Inside Claude Code (or Antigravity), run:

```text
/harness:receipt    # print the automatic change receipt for feat/1-demo
/harness:state      # view recorded task state, decisions, and blockers
/harness:context    # inspect context-window usage for this session
```

Or run the CLI tools directly from your terminal (from your checkout of `agent-workflow-skills`):

```bash
# View the change receipt offline from any repo
node plugins/harness/scripts/show-receipt.mjs --offline

# Preview a bounded fresh-pass autonomous loop without executing
node plugins/harness/scripts/loop.mjs \
  --goal "Fix failing tests" --check "npm test" --harness claude --dry-run

# Measure context window usage on any session transcript.jsonl
node plugins/harness/scripts/context-report.mjs /path/to/transcript.jsonl
```

When you're done experimenting, remove the scratch folder: `rm -rf /tmp/harness-demo`.

---

## 3. Everyday Commands

| Command / Tool | What it does |
|---|---|
| `/harness:receipt` | Show the automatic change receipt for the current branch/issue (add `--post` to publish to the GitHub issue). |
| `/harness:state` | Inspect recorded step, decisions, failures, and open approvals for the current task. |
| `/harness:check` | Show the declared proof-of-done check (test command + allowed file patterns) for the current task. |
| `/harness:graph` | Show the multi-task dependency graph and which tasks are frozen, running, or need review. |
| `/harness:context` | Check per-call context window usage and top tool-output consumers. |
| `scripts/loop.mjs` | Run a fresh-pass Claude or Antigravity loop guarded by 6 hard circuit breakers (`--harness claude\|agy`). |
| `scripts/prompt-eval.mjs` | Capture a failing transcript into a regression fixture (`capture`) and A/B test prompt changes (`compare` → `KEEP` or `REVERT`). |

---

## 4. Run the Automated Tests

From the root of `agent-workflow-skills` (no `npm install`, API keys, or live agent needed — everything runs in isolated sandboxes):

```bash
node scripts/test-harness.mjs --tier fast                     # ~16s daily gate
node scripts/test-harness.mjs --tier fast --validate-claude   # ~18s gate + Claude manifest check
node scripts/test-harness.mjs --tier parity                   # ~5s Claude Code vs Antigravity contract suite
node scripts/test-harness.mjs --tier full --concurrency 4     # ~2–4m full 123-suite regression
```

See [docs/testing.md](../../docs/testing.md) for single-layer filters (`--tier layer <name>`), sharding, and GitHub Actions CI.

---

### Locking the harness

By default, the plugin lives under your user account. To lock the harness, its Node.js runtime, and managed settings under `root` so no agent can disable or edit it, follow the step-by-step `sudo` instructions in [REFERENCE.md — Locking the harness](REFERENCE.md#locking-the-harness).

---

## Full Technical Specification

Every exact rule, hook contract, checkout-tracking guarantee, approval-gate pin ruling, task-graph invariant, and `sudo` lock script is documented in **[REFERENCE.md](REFERENCE.md)**.
