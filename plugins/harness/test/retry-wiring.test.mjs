/**
 * #9 · [Task] The same failing command is stopped after three attempts.
 *
 * An agent that keeps failing the same way is stopped and sent to a person,
 * instead of trying the same thing again until the session is used up.
 *
 * That Claude Code is told to run the retry hook, and that what it is told to
 * run works as written: each registered command is started exactly as
 * `hooks/hooks.json` spells it, with only the plugin root filled in.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const ROOT = '${CLAUDE_PLUGIN_ROOT}'

/** The handlers `hooks/hooks.json` registers for `script`, each with its event and matcher. */
function registered(script) {
  const { hooks } = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8'))
  const found = []
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups) {
      for (const handler of group.hooks) {
        if ((handler.args ?? []).includes(`${ROOT}/hooks/${script}`)) found.push({ event, matcher: group.matcher ?? null, ...handler })
      }
    }
  }
  return found
}

/** Start a handler the way Claude Code does and return what it printed, parsed. */
function start(handler, box, payload) {
  const args = handler.args.map((arg) => arg.replace(ROOT, PLUGIN_ROOT))
  const done = spawnSync(handler.command, args, { input: JSON.stringify(payload), env: box.env, encoding: 'utf8', cwd: payload.cwd })
  assert.equal(done.status, 0, done.stderr)
  return done.stdout ? JSON.parse(done.stdout) : null
}

test('Claude Code runs the retry hook before every Bash command and after it, failed or not, and the hook as registered stops a command that failed three times', (t) => {
  const handlers = registered('retry.mjs')
  assert.deepEqual(handlers.map((handler) => handler.event).sort(), ['PostToolUse', 'PostToolUseFailure', 'PreToolUse'], 'once before a call, once after a failure, once after a success')
  for (const handler of handlers) {
    assert.equal(handler.matcher, 'Bash', `${handler.event}: for Bash commands and nothing else, so no other tool starts it`)
    assert.equal(handler.type, 'command')
    assert.equal(handler.command, 'node', 'run through node directly, with the script as an argument, so no shell re-reads the path')
    assert.notEqual(handler.async, true, 'a hook that is not waited for cannot refuse anything, and would count out of order')
    assert.ok(Number.isInteger(handler.timeout) && handler.timeout >= 20, 'it is given time to wait its turn at the record')
  }
  const on = Object.fromEntries(handlers.map((handler) => [handler.event, handler]))

  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/9-retry')
  let calls = 0
  /** One Bash call from asking to outcome, through the handlers as registered. Returns the answer to the asking. */
  const bash = (sessionId, command, outcome) => {
    const call = { session_id: sessionId, cwd: repo, permission_mode: 'bypassPermissions', tool_name: 'Bash', tool_input: { command }, tool_use_id: `toolu_wired_${++calls}` }
    const answer = start(on.PreToolUse, box, { ...call, hook_event_name: 'PreToolUse' })
    if (answer !== null) return answer
    if (outcome === 'fails') assert.equal(start(on.PostToolUseFailure, box, { ...call, hook_event_name: 'PostToolUseFailure', error: 'Exit code 1\nls: /nonexistent: No such file or directory', is_interrupt: false, duration_ms: 9 }), null)
    else assert.equal(start(on.PostToolUse, box, { ...call, hook_event_name: 'PostToolUse', tool_response: { stdout: '', stderr: '', interrupted: false }, duration_ms: 9 }), null)
    return null
  }

  for (const attempt of [1, 2, 3]) assert.equal(bash('wired-session-1', 'ls /nonexistent', 'fails'), null, `attempt ${attempt} is let through`)
  const fourth = bash('wired-session-1', 'ls /nonexistent', 'fails')
  assert.equal(fourth?.hookSpecificOutput?.hookEventName, 'PreToolUse')
  assert.equal(fourth.hookSpecificOutput.permissionDecision, 'deny', 'the fourth is refused, in the form that holds in every permission mode')
  assert.match(fourth.hookSpecificOutput.permissionDecisionReason, /3 identical attempts at this command have failed/)

  for (const outcome of ['fails', 'fails', 'succeeds', 'fails', 'fails', 'fails']) assert.equal(bash('wired-session-2', 'ls /nonexistent', outcome), null, 'the success in the middle is heard, so five failures in all stop nothing yet')
  assert.equal(bash('wired-session-2', 'ls /nonexistent', 'fails')?.hookSpecificOutput?.permissionDecision, 'deny', 'and the three since the success do')
})

test('the README tells a person what the retry limit does, how to set it and where the counts are, in the words the hook uses', async () => {
  const { DEFAULT_LIMIT, attemptRefused } = await import('../lib/retry.mjs')
  const readme = readFileSync(join(PLUGIN_ROOT, '..', '..', 'README.md'), 'utf8')
  const harness = readme.slice(readme.indexOf('\n## The harness plugin\n'))
  const start = harness.indexOf('\n### The retry limit\n')
  assert.notEqual(start, -1, 'the harness section has a part for the retry limit')
  const end = harness.indexOf('\n##', start + 1)
  const part = harness.slice(start, end === -1 ? undefined : end)

  const entry = { command: 'ls /nonexistent', failures: DEFAULT_LIMIT, last_error: 'Exit code 1 ls: /nonexistent: No such file or directory' }
  assert.ok(part.includes(attemptRefused({ entry, typed: 'ls /nonexistent', limit: DEFAULT_LIMIT })), 'the refusal is quoted exactly as an agent reads it')
  for (const needle of [`{ "retry": { "limit": ${DEFAULT_LIMIT} } }`, '"off"', '~/.claude/harness/config.json', '.claude/harness.json', '~/.claude/harness/retry/<session>.json', 'Ran as:']) {
    assert.ok(part.includes(needle), `the part mentions ${needle}`)
  }
})
