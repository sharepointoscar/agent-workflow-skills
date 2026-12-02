/**
 * Cross-Harness Parity Contract Suite (#37)
 *
 * Proves that Claude Code (snake_case hook payloads) and Google Antigravity
 * (camelCase hook payloads) enforce identical governance outcomes through the
 * exact same real hook subprocesses.
 *
 * To add a new PreToolUse parity check, append one row to `PRE_TOOL_CASES`.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sandbox } from './helpers/sandbox.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HARNESS_ROOT = resolve(HERE, '..')

const VALID_BRIEF = [
  '## Mission',
  'Verify dual-harness parity for subagent delegation.',
  '',
  '## Files',
  '- plugins/harness/hooks/brief.mjs',
  '',
  '## Tests',
  'Run `node scripts/test-harness.mjs --tier parity` and confirm all checks pass.',
  '',
  '## Escalation',
  'Stop and return to the orchestrator if hook schema changes are needed.',
].join('\n')

function runHook(env, hookFile, payload) {
  const res = spawnSync(process.execPath, [join(HARNESS_ROOT, 'hooks', hookFile)], {
    input: JSON.stringify(payload),
    env,
    encoding: 'utf8',
    timeout: 15000,
  })
  assert.equal(res.status, 0, `${hookFile} exited ${res.status}: ${res.stderr}`)
  const out = res.stdout.trim()
  return out ? JSON.parse(out) : null
}

/**
 * Normalize a Claude Code or Antigravity PreToolUse response into a common
 * verdict (`deny` | `ask` | `pass`) plus its reason text, while strictly
 * enforcing platform-specific contract invariants (Claude Code returns null
 * on pass; Antigravity requires explicit `{ decision: "allow" }` on PreToolUse
 * because `{}` fails closed as deny).
 */
function assertVerdict(harness, response, expectedVerdict, reasonPattern, label) {
  if (harness === 'claude') {
    if (expectedVerdict === 'pass') {
      assert.equal(response, null, `[claude] ${label}: expected silent pass (null), got ${JSON.stringify(response)}`)
      return
    }
    const hso = response?.hookSpecificOutput
    assert.ok(hso, `[claude] ${label}: expected hookSpecificOutput, got ${JSON.stringify(response)}`)
    assert.equal(hso.permissionDecision, expectedVerdict, `[claude] ${label}: decision mismatch`)
    if (reasonPattern) {
      assert.match(hso.permissionDecisionReason ?? '', reasonPattern, `[claude] ${label}: reason mismatch`)
    }
    return
  }

  // Antigravity
  assert.ok(response && typeof response === 'object', `[antigravity] ${label}: expected JSON object, got ${JSON.stringify(response)}`)
  if (expectedVerdict === 'pass') {
    assert.deepEqual(response, { decision: 'allow' }, `[antigravity] ${label}: PreToolUse requires explicit { decision: "allow" } on pass`)
    return
  }
  const expectedAgy = expectedVerdict === 'ask' ? 'force_ask' : expectedVerdict
  assert.equal(response.decision, expectedAgy, `[antigravity] ${label}: decision mismatch`)
  if (reasonPattern) {
    assert.match(response.reason ?? '', reasonPattern, `[antigravity] ${label}: reason mismatch`)
  }
}

/**
 * Declarative table of PreToolUse governance contracts that must behave
 * identically across Claude Code and Google Antigravity.
 */
const PRE_TOOL_CASES = [
  {
    name: 'gates: refuses direct push to main on both harnesses',
    hook: 'gates.mjs',
    expected: 'deny',
    reason: /push/i,
    claude: (repo) => ({
      hook_event_name: 'PreToolUse',
      session_id: 'parity-claude-1',
      cwd: repo,
      tool_name: 'Bash',
      tool_input: { command: 'git push origin main' },
    }),
    antigravity: (repo) => ({
      hookEventName: 'PreToolUse',
      conversationId: 'parity-agy-1',
      cwd: repo,
      toolCall: { id: 'tc-push', name: 'run_command', args: { CommandLine: 'git push origin main' } },
    }),
  },
  {
    name: 'gates: holds gh pr merge for human confirmation (ask / force_ask)',
    hook: 'gates.mjs',
    expected: 'ask',
    reason: /merge/i,
    claude: (repo) => ({
      hook_event_name: 'PreToolUse',
      session_id: 'parity-claude-2',
      cwd: repo,
      tool_name: 'Bash',
      tool_input: { command: 'gh pr merge 12 --squash' },
    }),
    antigravity: (repo) => ({
      hookEventName: 'PreToolUse',
      conversationId: 'parity-agy-2',
      cwd: repo,
      toolCall: { id: 'tc-merge', name: 'run_command', args: { CommandLine: 'gh pr merge 12 --squash' } },
    }),
  },
  {
    name: 'gates: passes benign git status (null on Claude / allow on Antigravity)',
    hook: 'gates.mjs',
    expected: 'pass',
    claude: (repo) => ({
      hook_event_name: 'PreToolUse',
      session_id: 'parity-claude-3',
      cwd: repo,
      tool_name: 'Bash',
      tool_input: { command: 'git status' },
    }),
    antigravity: (repo) => ({
      hookEventName: 'PreToolUse',
      conversationId: 'parity-agy-3',
      cwd: repo,
      toolCall: { id: 'tc-status', name: 'run_command', args: { CommandLine: 'git status' } },
    }),
  },
  {
    name: 'rules-tool: refuses blanket git add . on both harnesses',
    hook: 'rules-tool.mjs',
    expected: 'deny',
    reason: /git add/i,
    claude: (repo) => ({
      hook_event_name: 'PreToolUse',
      session_id: 'parity-claude-4',
      cwd: repo,
      tool_name: 'Bash',
      tool_input: { command: 'git add .' },
    }),
    antigravity: (repo) => ({
      hookEventName: 'PreToolUse',
      conversationId: 'parity-agy-4',
      cwd: repo,
      toolCall: { id: 'tc-add', name: 'run_command', args: { CommandLine: 'git add .' } },
    }),
  },
  {
    name: 'graph: holds shell-expanded write into ~/.claude/harness/$f/shop/6.json on both harnesses',
    hook: 'graph.mjs',
    useDefaultHarnessHome: true,
    expected: 'ask',
    reason: /task graph/i,
    claude: (repo) => ({
      hook_event_name: 'PreToolUse',
      session_id: 'parity-claude-5',
      cwd: repo,
      tool_name: 'Bash',
      tool_input: { command: 'f=graph; chmod 000 ~/.claude/harness/$f/shop/6.json' },
    }),
    antigravity: (repo) => ({
      hookEventName: 'PreToolUse',
      conversationId: 'parity-agy-5',
      cwd: repo,
      toolCall: { id: 'tc-expand', name: 'run_command', args: { CommandLine: 'f=graph; chmod 000 ~/.claude/harness/$f/shop/6.json' } },
    }),
  },
  {
    name: 'brief: refuses incomplete subagent brief naming missing fields on both harnesses',
    hook: 'brief.mjs',
    expected: 'deny',
    reason: /Files, Tests, Escalation/,
    claude: (repo) => ({
      hook_event_name: 'PreToolUse',
      session_id: 'parity-claude-6',
      cwd: repo,
      tool_name: 'Agent',
      tool_input: { subagent_type: 'backend-architect', prompt: 'Mission: Fix auth bug' },
    }),
    antigravity: (repo) => ({
      hookEventName: 'PreToolUse',
      conversationId: 'parity-agy-6',
      cwd: repo,
      toolCall: {
        id: 'tc-brief-bad',
        name: 'invoke_subagent',
        args: { TypeName: 'backend-architect', Role: 'Backend Fixer', Prompt: 'Mission: Fix auth bug' },
      },
    }),
  },
  {
    name: 'brief: passes complete subagent brief silently on both harnesses',
    hook: 'brief.mjs',
    expected: 'pass',
    claude: (repo) => ({
      hook_event_name: 'PreToolUse',
      session_id: 'parity-claude-7',
      cwd: repo,
      tool_name: 'Agent',
      tool_input: { subagent_type: 'backend-architect', prompt: VALID_BRIEF },
    }),
    antigravity: (repo) => ({
      hookEventName: 'PreToolUse',
      conversationId: 'parity-agy-7',
      cwd: repo,
      toolCall: {
        id: 'tc-brief-ok',
        name: 'invoke_subagent',
        args: { TypeName: 'backend-architect', Role: 'Backend Fixer', Prompt: VALID_BRIEF },
      },
    }),
  },
]

for (const spec of PRE_TOOL_CASES) {
  test(`parity | ${spec.name}`, (t) => {
    const box = sandbox(t)
    if (spec.useDefaultHarnessHome) {
      const defaultHome = join(box.home, '.claude', 'harness')
      box.env.HARNESS_HOME = defaultHome
      box.harnessHome = defaultHome
    }
    const repo = box.repo('shop', 'feat/37-parity')

    const claudeRes = runHook(box.env, spec.hook, spec.claude(repo))
    assertVerdict('claude', claudeRes, spec.expected, spec.reason, spec.name)

    const agyRes = runHook(box.env, spec.hook, spec.antigravity(repo))
    assertVerdict('antigravity', agyRes, spec.expected, spec.reason, spec.name)
  })
}

test('parity | retry: 3 identical failures block the 4th attempt identically on both harnesses', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/37-retry-parity')

  // Claude Code uses PostToolUseFailure
  for (let i = 1; i <= 3; i++) {
    const failRes = runHook(box.env, 'retry.mjs', {
      hook_event_name: 'PostToolUseFailure',
      session_id: 'parity-retry-claude',
      cwd: repo,
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      error: 'exit status 1',
    })
    assert.equal(failRes, null)
  }
  const claudeFourth = runHook(box.env, 'retry.mjs', {
    hook_event_name: 'PreToolUse',
    session_id: 'parity-retry-claude',
    cwd: repo,
    tool_name: 'Bash',
    tool_input: { command: 'npm test' },
  })
  assertVerdict('claude', claudeFourth, 'deny', /Retry limit: 3 identical attempts/i, 'retry 4th attempt')

  // Antigravity uses PostToolUse carrying `error`
  for (let i = 1; i <= 3; i++) {
    const failRes = runHook(box.env, 'retry.mjs', {
      hookEventName: 'PostToolUse',
      conversationId: 'parity-retry-agy',
      cwd: repo,
      error: 'exit status 1',
      toolCall: { id: `agy-fail-${i}`, name: 'run_command', args: { CommandLine: 'npm test' } },
    })
    assert.deepEqual(failRes, {})
  }
  const agyFourth = runHook(box.env, 'retry.mjs', {
    hookEventName: 'PreToolUse',
    conversationId: 'parity-retry-agy',
    cwd: repo,
    toolCall: { id: 'agy-fail-4', name: 'run_command', args: { CommandLine: 'npm test' } },
  })
  assertVerdict('antigravity', agyFourth, 'deny', /Retry limit: 3 identical attempts/i, 'retry 4th attempt')
})

test('parity | context: Stop hook persists matching per-session context ledgers with zero cost fields on both harnesses', (t) => {
  const box = sandbox(t)
  const transcript = join(box.home, 'parity-transcript.jsonl')
  writeFileSync(
    transcript,
    [
      JSON.stringify({ message: { role: 'user', content: 'Check context window usage' } }),
      JSON.stringify({
        message: {
          role: 'assistant',
          usage: { input_tokens: 45000, cache_read_input_tokens: 5000, output_tokens: 600 },
          content: [{ type: 'text', text: 'Checked.' }],
        },
      }),
    ].join('\n') + '\n',
    'utf8',
  )

  runHook(box.env, 'context.mjs', {
    hook_event_name: 'Stop',
    session_id: 'parity-ctx-claude',
    transcript_path: transcript,
  })
  runHook(box.env, 'context.mjs', {
    hookEventName: 'Stop',
    conversationId: 'parity-ctx-agy',
    transcriptPath: transcript,
  })

  const claudeLedgerPath = join(box.harnessHome, 'context', 'parity-ctx-claude.json')
  const agyLedgerPath = join(box.harnessHome, 'context', 'parity-ctx-agy.json')
  assert.ok(existsSync(claudeLedgerPath), 'Claude context ledger written')
  assert.ok(existsSync(agyLedgerPath), 'Antigravity context ledger written')

  const claudeRaw = readFileSync(claudeLedgerPath, 'utf8')
  const agyRaw = readFileSync(agyLedgerPath, 'utf8')
  assert.equal(/cost|price|\$\d/i.test(claudeRaw), false, 'Claude ledger has no cost/price fields')
  assert.equal(/cost|price|\$\d/i.test(agyRaw), false, 'Antigravity ledger has no cost/price fields')

  const claudeLedger = JSON.parse(claudeRaw)
  const agyLedger = JSON.parse(agyRaw)
  assert.equal(claudeLedger.peakInputTokens, 50_000)
  assert.equal(agyLedger.peakInputTokens, 50_000)
  assert.equal(claudeLedger.peakRatio, agyLedger.peakRatio)
})

test('parity | state: SessionStart injects harness status on both Claude Code and Antigravity', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/37-state-parity')

  const claudeStart = runHook(box.env, 'state.mjs', {
    hook_event_name: 'SessionStart',
    session_id: 'parity-start-claude',
    cwd: repo,
  })
  assert.ok(claudeStart && typeof claudeStart === 'object')
  const claudeHasText = Boolean(claudeStart.systemMessage || claudeStart.hookSpecificOutput?.additionalContext)
  assert.equal(claudeHasText, true, 'Claude SessionStart surfaces harness status')

  const agyStart = runHook(box.env, 'state.mjs', {
    hookEventName: 'SessionStart',
    conversationId: 'parity-start-agy',
    workspacePaths: [repo],
    cwd: repo,
  })
  assert.ok(agyStart && typeof agyStart === 'object')
  assert.ok(Array.isArray(agyStart.injectSteps) && agyStart.injectSteps.length >= 1, 'Antigravity SessionStart returns injectSteps')
})
