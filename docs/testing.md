# Testing the Harness & Plugins

This repository ships a **zero-dependency, tiered automated test framework** (`scripts/test-harness.mjs`) so every change to the 4-layer harness, Antigravity adapter, or `core-agents` plugin is verified automatically — both locally in seconds and in GitHub Actions on every PR.

## Quick Commands

| When you want to… | Run | Typical runtime |
|---|---|---|
| Sanity-check changes before committing (**default**) | `node scripts/test-harness.mjs --tier fast` | ~5–10s |
| Verify Claude Code & Antigravity enforce identical outcomes | `node scripts/test-harness.mjs --tier parity` | ~2–4s |
| Fast tier + Claude Code plugin manifest validation | `node scripts/test-harness.mjs --tier fast --validate-claude` | ~8–12s |
| Test a single layer or subsystem | `node scripts/test-harness.mjs --tier layer <name>` | ~1–15s |
| Run the entire 120+ file regression suite (bounded concurrency) | `node scripts/test-harness.mjs --tier full --concurrency 4` | ~3–5m |
| Run one CI shard locally | `node scripts/test-harness.mjs --tier full --shard 1/4` | ~1m |
| Inspect which files a tier/shard selects without running | `node scripts/test-harness.mjs --list --tier fast` | <1s |
| Emit machine-readable JSON for scripts or gates | `node scripts/test-harness.mjs --tier parity --json` | ~2–4s |

## Available `--tier layer <name>` Targets

- **4-layer harness & plugins:** `harness`, `antigravity`, `prompt`, `context`, `loop`, `core-agents`
- **Core governance subsystems:** `gates`, `graph`, `check`, `checkout`, `state`, `receipt`, `retry`, `rounds`, `lessons`, `rules`, `topics`, `lock`, `runtime`

## Dual-Harness Parity Contract Suite

`plugins/harness/test/cross-harness-parity.test.mjs` runs real hook subprocesses twice for every scenario — once with a **Claude Code** (`snake_case`) payload and once with a **Google Antigravity** (`camelCase`) payload — and asserts equivalent verdicts:

- `deny` ↔ `deny`
- `ask` ↔ `force_ask`
- Pass-through: `null` (Claude Code) ↔ `{ decision: "allow" }` (Antigravity `PreToolUse`, where `decision` is required and `{}` fails closed as deny); `{}` on `PostToolUse`/`Stop`
- Identical side effects (3-strike retry breaker, subagent brief-shape checks, `Stop` context ledgers with zero cost/price fields, and `SessionStart` injection).

### Adding a New Parity Check

Append one object to `PRE_TOOL_CASES` in `plugins/harness/test/cross-harness-parity.test.mjs`:

```js
{
  name: 'gates: refuses your new rule on both harnesses',
  hook: 'gates.mjs',
  expected: 'deny', // 'deny' | 'ask' | 'pass'
  reason: /expected reason pattern/i,
  claude: (repo) => ({
    hook_event_name: 'PreToolUse',
    session_id: 'parity-claude-new',
    cwd: repo,
    tool_name: 'Bash',
    tool_input: { command: 'your-command' },
  }),
  antigravity: (repo) => ({
    hookEventName: 'PreToolUse',
    conversationId: 'parity-agy-new',
    cwd: repo,
    toolCall: { id: 'tc-new', name: 'run_command', args: { CommandLine: 'your-command' } },
  }),
}
```

Then run `node scripts/test-harness.mjs --tier parity`.

## GitHub Actions CI

`.github/workflows/ci.yml` runs automatically on every PR and push to `main`:

1. **`fast-and-parity`:** runs `--tier fast`, `--tier parity`, `scripts/test-harness-runner.test.mjs`, and `node scripts/sync-antigravity.mjs --dry-run`.
2. **`full-regression` (4 parallel shards):** runs `--tier full --shard 1/4` through `4/4` with bounded concurrency (`4`) and a 120s per-file timeout so no test can hang silently.
