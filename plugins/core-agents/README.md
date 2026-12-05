# Core Agents (`core-agents`)

Twelve lean, stack-agnostic engineering, QA, review, and advisor agents designed as a single source of truth for **Claude Code** and **Google Antigravity (`agy`)**.

Every agent reads the repository's real conventions before acting, enforces explicit read-only vs. write tool boundaries, and backs every claim with exact `file:line` references and live command output.

## The Agents

| Agent | Role | Access |
|---|---|---|
| `backend-architect` | Server-side architecture, APIs, schemas, reliability, and bounded I/O | Read / Write |
| `frontend-developer` | Responsive, accessible (WCAG 2.1 AA), fast web UI using your design tokens | Read / Write |
| `senior-developer` | End-to-end feature delivery, root-cause debugging, and surgical refactors | Read / Write |
| `devops-automator` | IaC, CI/CD, containers, pinned supply chain, and safe rollback automation | Read / Write |
| `security-engineer` | Threat modeling (STRIDE), secure review, and least-privilege hardening | Audit default / Scoped Write |
| `technical-writer` | Concise READMEs, API docs, and runbooks verified directly against code | Read / Write |
| `api-tester` | Functional contracts, authN/authZ negative tests, boundary inputs, concurrency | Read / Write (playbook-aware) |
| `test-engineer` | Lean, feature-aligned Unit (pure logic), real-DB/real-API Integration, and E2E suites; anti-bloat QA | Read / Write |
| `reality-checker` | Independent verifier checking claims against disk, diffs, and real outputs | **Read-only** |
| `visual-qa-collector` | Browser & UI visual QA across viewports, user flows, and console/network logs | **Read-only** |
| `code-reviewer` | Pre-merge diff review against the plan, correctness, security, and tests | **Read-only** |
| `advisor` *(Claude Code only)* | Second-opinion senior advisor that delegates reviews to `agy --print` using your Antigravity subscription | **Read-only** |

## Setting Up the `advisor` Subagent (Claude Code + `agy`)

`advisor` lets **Claude Code** request an independent second opinion from **Google Antigravity (`agy`)** using your existing Antigravity subscription—without a separate Gemini API key.

### 1. Verify `agy` is installed and signed in
```bash
agy models   # confirms your Antigravity subscription and lists available models
agy --mode plan --model gemini-4-neon-high --effort high --output-format text --print="Reply with OK"
```

### 2. Install (or update) `core-agents` in Claude Code
```bash
claude plugin marketplace add sharepointoscar/agent-workflow-skills
claude plugin install core-agents@claude-skills --scope user
# Or test from a local checkout without installing:
claude --plugin-dir ./plugins/core-agents
```

### 3. Call it from Claude Code
> **Important:** Subagents (`agents/*.md`) do not register `/slash` commands (you'll see it under `/agents`, not `/core-agents:advisor`). Always name **`core-agents:advisor`** explicitly so Claude Code spawns the `Agent` subagent instead of its built-in `Advisor` tool.

```text
Use the core-agents:advisor subagent (via Agent, not the built-in Advisor tool) to review the security and IAM boundaries in my current git diff.
```
```text
@agent-core-agents:advisor evaluate docs/plan.md for edge cases before we start implementing.
```
Under the hood, Claude Code spawns `core-agents:advisor` (read-only: `Read, Glob, Grep, Bash`), which runs `agy --mode plan --model gemini-4-neon-high --effort high --output-format text --print="..."` and returns `agy`'s feedback verbatim. *(Tip: keep your working tree clean before calling it if the harness `uncommitted-files` stop hook is active.)*

### 4. Optional: auto-consult rule + model pinning
- **Always consult before risky changes:** Add this to your project or `~/.claude/CLAUDE.md`:
  ```markdown
  Before finalizing non-trivial architecture or security changes, spawn the `core-agents:advisor` subagent (via Agent, not the built-in Advisor tool) and share its feedback verbatim.
  ```
- **Pin a specific Antigravity model:** Add `--model <model-id>` (from `agy models`) in `plugins/core-agents/agents/advisor.md`.
- **Why it is Claude-Code-only:** `scripts/sync-antigravity.mjs` intentionally skips `advisor.md` when syncing to Antigravity so Antigravity does not recursively invoke `agy` inside itself.

## Use in Claude Code

Install directly from this repo's marketplace:

```bash
claude plugin marketplace add sharepointoscar/agent-workflow-skills
claude plugin install core-agents@claude-skills --scope user
```

Update anytime after pushing changes to GitHub:

```bash
claude plugin marketplace update claude-skills
```

## Use in Antigravity (`agy`)

Run the sync script from a checkout of this repo:

```bash
node scripts/sync-antigravity.mjs
```

What this does (safely and idempotently, without touching `~/.claude/`):
1. Generates a single reversible plugin at `~/.gemini/config/plugins/core-agents/` containing all 11 agents with native Antigravity tool mappings (`subagent: true`, `mainAgent: false`) — usable via `/agents` and `invoke_subagent`.
2. Generates a `core-agents-swarm` skill inside that plugin so `/swarm` coordinators automatically know your 11 roles, tool boundaries, and persona paths.
3. Updates `~/.gemini/config/skills.json` to point directly at `plugins/devopsoscar/skills` (zero file copies).

Preview changes without writing anything:

```bash
node scripts/sync-antigravity.mjs --dry-run
```

## Editing Agents

Edit files only under `plugins/core-agents/agents/*.md`, commit and push to `main`, then:
- **Claude Code:** `claude plugin marketplace update claude-skills`
- **Antigravity:** `node scripts/sync-antigravity.mjs`

`scripts/vendor-collection.mjs` never touches `plugins/core-agents/`.
