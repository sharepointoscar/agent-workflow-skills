# Core Agents (`core-agents`)

Ten lean, stack-agnostic engineering, QA, and review agents designed as a single source of truth for **Claude Code** and **Google Antigravity (`agy`)**.

Every agent reads the repository's real conventions before acting, enforces explicit read-only vs. write tool boundaries, and backs every claim with exact `file:line` references and live command output.

## The 10 Agents

| Agent | Role | Access |
|---|---|---|
| `backend-architect` | Server-side architecture, APIs, schemas, reliability, and bounded I/O | Read / Write |
| `frontend-developer` | Responsive, accessible (WCAG 2.1 AA), fast web UI using your design tokens | Read / Write |
| `senior-developer` | End-to-end feature delivery, root-cause debugging, and surgical refactors | Read / Write |
| `devops-automator` | IaC, CI/CD, containers, pinned supply chain, and safe rollback automation | Read / Write |
| `security-engineer` | Threat modeling (STRIDE), secure review, and least-privilege hardening | Audit default / Scoped Write |
| `technical-writer` | Concise READMEs, API docs, and runbooks verified directly against code | Read / Write |
| `api-tester` | Functional contracts, authN/authZ negative tests, boundary inputs, concurrency | Read / Write (playbook-aware) |
| `reality-checker` | Independent verifier checking claims against disk, diffs, and real outputs | **Read-only** |
| `visual-qa-collector` | Browser & UI visual QA across viewports, user flows, and console/network logs | **Read-only** |
| `code-reviewer` | Pre-merge diff review against the plan, correctness, security, and tests | **Read-only** |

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
1. Generates a single reversible plugin at `~/.gemini/config/plugins/core-agents/` containing all 10 agents with native Antigravity tool mappings (`subagent: true`, `mainAgent: false`) — usable via `/agents` and `invoke_subagent`.
2. Generates a `core-agents-swarm` skill inside that plugin so `/swarm` coordinators automatically know your 10 roles, tool boundaries, and persona paths.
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
