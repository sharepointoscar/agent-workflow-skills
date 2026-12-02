import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  antigravityEventOf,
  formatAntigravityOutput,
  isAntigravityInput,
  isFromAntigravity,
  normalizeAntigravityInput,
} from '../lib/antigravity.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HARNESS_ROOT = resolve(HERE, '..')

function runHook(box, hookFile, payload) {
  const res = spawnSync(process.execPath, [join(HARNESS_ROOT, 'hooks', hookFile)], {
    input: JSON.stringify(payload),
    env: box.env,
    encoding: 'utf8',
    timeout: 15000,
  })
  assert.equal(res.status, 0, `${hookFile} exited ${res.status}: ${res.stderr}`)
  const out = res.stdout.trim()
  return out ? JSON.parse(out) : null
}

test('isAntigravityInput distinguishes Antigravity camelCase payloads from Claude Code payloads', () => {
  assert.equal(isAntigravityInput({ hookEventName: 'PreToolUse', conversationId: 'c1', toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }), true)
  assert.equal(isAntigravityInput({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }), false)
  assert.equal(isAntigravityInput(null), false)
  assert.equal(isAntigravityInput([]), false)
})

test('normalizeAntigravityInput maps tools, events, errors, and MCP names cleanly', () => {
  const pre = normalizeAntigravityInput({
    hookEventName: 'PreToolUse',
    conversationId: 'conv-1',
    transcriptPath: '/tmp/t.jsonl',
    cwd: '/tmp/repo',
    toolCall: { id: 'tc-1', name: 'run_command', args: { CommandLine: 'git push origin main' } },
  })
  assert.equal(isFromAntigravity(pre), true)
  assert.equal(antigravityEventOf(pre), 'PreToolUse')
  assert.equal(pre.hook_event_name, 'PreToolUse')
  assert.equal(pre.session_id, 'conv-1')
  assert.equal(pre.tool_name, 'Bash')
  assert.equal(pre.tool_input.command, 'git push origin main')
  assert.equal(pre.tool_use_id, 'tc-1')

  const fail = normalizeAntigravityInput({
    hookEventName: 'PostToolUse',
    conversationId: 'conv-1',
    cwd: '/tmp/repo',
    error: 'exit status 1',
    toolCall: { id: 'tc-2', name: 'run_command', args: { CommandLine: 'npm test' } },
  })
  assert.equal(fail.hook_event_name, 'PostToolUseFailure')

  const ok = normalizeAntigravityInput({
    hookEventName: 'PostToolUse',
    conversationId: 'conv-1',
    cwd: '/tmp/repo',
    toolCall: { id: 'tc-3', name: 'run_command', args: { CommandLine: 'npm test' } },
  })
  assert.equal(ok.hook_event_name, 'PostToolUse')

  const mcp = normalizeAntigravityInput({
    hookEventName: 'PreToolUse',
    conversationId: 'conv-1',
    toolCall: { id: 'tc-4', name: 'harness-state/record', args: { step: 'build' } },
  })
  assert.equal(mcp.tool_name, 'mcp__plugin_harness_state__record')

  const prompt = normalizeAntigravityInput({
    hookEventName: 'PreInvocation',
    conversationId: 'conv-1',
    lastUserInput: 'commit the fix',
  })
  assert.equal(prompt.hook_event_name, 'UserPromptSubmit')
  assert.equal(prompt.prompt, 'commit the fix')

  const stop = normalizeAntigravityInput({
    hookEventName: 'Stop',
    conversationId: 'conv-1',
    continuationActive: true,
  })
  assert.equal(stop.stop_hook_active, true)
})

test('formatAntigravityOutput translates decisions per Antigravity PreToolUse/Stop/SessionStart contracts', () => {
  assert.deepEqual(formatAntigravityOutput(null, 'PreToolUse'), { decision: 'allow' })
  assert.deepEqual(formatAntigravityOutput(null, 'PostToolUse'), {})
  assert.deepEqual(
    formatAntigravityOutput({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'banned' } }, 'PreToolUse'),
    { decision: 'deny', reason: 'banned' },
  )
  assert.deepEqual(
    formatAntigravityOutput({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'confirm merge' } }, 'PreToolUse'),
    { decision: 'force_ask', reason: 'confirm merge' },
  )
  assert.deepEqual(
    formatAntigravityOutput({ decision: 'block', reason: 'uncommitted files' }, 'Stop'),
    { decision: 'continue', reason: 'uncommitted files' },
  )
  assert.deepEqual(
    formatAntigravityOutput({ systemMessage: 'Harness unlocked', hookSpecificOutput: { additionalContext: 'State: step 2' } }, 'SessionStart'),
    {
      injectSteps: [
        { systemMessage: { systemMessage: 'Harness unlocked' } },
        { systemMessage: { systemMessage: 'State: step 2' } },
      ],
    },
  )
})

test('live Antigravity payloads enforce approval gates, mechanical rules, and 3-strike retry breaker end-to-end', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/31-shop')

  // 1. Gates hook refuses push to main with Antigravity `decision: "deny"`.
  const pushDenied = runHook(box, 'gates.mjs', {
    hookEventName: 'PreToolUse',
    conversationId: 'agy-conv-1',
    cwd: repo,
    toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'git push origin main' } },
  })
  assert.equal(pushDenied.decision, 'deny')
  assert.match(pushDenied.reason, /push/i)

  // 2. Gates hook holds `gh pr merge` with `decision: "force_ask"`.
  const mergeHeld = runHook(box, 'gates.mjs', {
    hookEventName: 'PreToolUse',
    conversationId: 'agy-conv-1',
    cwd: repo,
    toolCall: { id: 't2', name: 'run_command', args: { CommandLine: 'gh pr merge 12 --squash' } },
  })
  assert.equal(mergeHeld.decision, 'force_ask')

  // 3. Gates hook returns `{ decision: "allow" }` (required by Antigravity PreToolUse) for a benign command.
  const benign = runHook(box, 'gates.mjs', {
    hookEventName: 'PreToolUse',
    conversationId: 'agy-conv-1',
    cwd: repo,
    toolCall: { id: 't3', name: 'run_command', args: { CommandLine: 'git status' } },
  })
  assert.deepEqual(benign, { decision: 'allow' })

  // 4. Retry hook stops the 4th attempt after 3 Antigravity PostToolUse error events.
  for (let i = 1; i <= 3; i++) {
    const res = runHook(box, 'retry.mjs', {
      hookEventName: 'PostToolUse',
      conversationId: 'agy-conv-1',
      cwd: repo,
      error: 'exit status 1',
      toolCall: { id: `fail-${i}`, name: 'run_command', args: { CommandLine: 'npm test' } },
    })
    assert.deepEqual(res, {})
  }
  const fourth = runHook(box, 'retry.mjs', {
    hookEventName: 'PreToolUse',
    conversationId: 'agy-conv-1',
    cwd: repo,
    toolCall: { id: 'fail-4', name: 'run_command', args: { CommandLine: 'npm test' } },
  })
  assert.equal(fourth.decision, 'deny')
  assert.match(fourth.reason, /Retry limit: 3 identical attempts/i)

  // 5. State hook returns Antigravity `injectSteps` on SessionStart.
  const start = runHook(box, 'state.mjs', {
    hookEventName: 'SessionStart',
    conversationId: 'agy-conv-1',
    workspacePaths: [repo],
    cwd: repo,
  })
  assert.ok(start && typeof start === 'object')
  assert.ok(Array.isArray(start.injectSteps) && start.injectSteps.length >= 1)
})
