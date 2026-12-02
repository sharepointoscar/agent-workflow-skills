/**
 * #8 · [Task] Mechanical rules are refused at the tool call and at the end of a turn.
 *
 * What a hook that may refuse can say to Claude Code, and what happens when
 * the hook itself breaks. Each test runs a small hook built on `lib/hook.mjs`
 * as the child process Claude Code would start: input on stdin, the answer on
 * stdout. Every later hook that refuses is built on these, so the answers are
 * held here to the exact JSON Claude Code reads.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

/**
 * A hook that answers whatever its input asks for under `answer`, so one
 * script can stand in for every kind of refusing hook.
 */
const FIXTURE = `
import { denyToolCall, guard, pass, sendBack, tellPerson, warnToolCall } from ${JSON.stringify(pathToFileURL(join(PLUGIN_ROOT, 'lib', 'hook.mjs')).href)}

guard('fixture', (input) => {
  if (input.answer === 'deny') return denyToolCall('refused: the reason')
  if (input.answer === 'warn') return warnToolCall('warning: the reason')
  if (input.answer === 'send-back') return sendBack('not yet: the reason')
  if (input.answer === 'tell') return tellPerson('for the person')
  if (input.answer === 'throw') throw new Error('the hook broke')
  if (input.answer === 'nothing') return undefined
  return pass()
})
`

/** Run the fixture hook with `input` on stdin, as Claude Code runs a hook. */
function run(t, input) {
  const box = sandbox(t)
  const script = join(box.root, 'fixture-hook.mjs')
  writeFileSync(script, FIXTURE)
  const done = spawnSync(process.execPath, [script], { input: typeof input === 'string' ? input : JSON.stringify(input), env: box.env, encoding: 'utf8', cwd: box.root })
  const log = join(box.harnessHome, 'logs', 'errors.log')
  return { ...done, errors: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [] }
}

test('a hook can refuse a tool call, and the agent is handed the reason', (t) => {
  const done = run(t, { hook_event_name: 'PreToolUse', tool_name: 'Bash', answer: 'deny' })
  assert.equal(done.status, 0, 'the refusal is in the answer, not in the exit code')
  assert.deepEqual(JSON.parse(done.stdout), {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'refused: the reason' },
  })
  assert.deepEqual(done.errors, [], 'a refusal is not an error')
})

test('a hook can let a tool call run and still tell the agent and the person what is wrong with it', (t) => {
  const done = run(t, { hook_event_name: 'PreToolUse', tool_name: 'Bash', answer: 'warn' })
  assert.equal(done.status, 0)
  const answer = JSON.parse(done.stdout)
  assert.equal(answer.hookSpecificOutput.hookEventName, 'PreToolUse')
  assert.equal(answer.hookSpecificOutput.additionalContext, 'warning: the reason', 'the agent reads the warning beside the result of the call')
  assert.equal(answer.systemMessage, 'warning: the reason', 'the person is shown the warning')
  assert.equal(answer.hookSpecificOutput.permissionDecision, undefined, 'a warning decides nothing: the call is still asked for as it would have been')
})

test('a hook can send an agent that is stopping back to work with a reason', (t) => {
  for (const event of ['Stop', 'SubagentStop']) {
    const done = run(t, { hook_event_name: event, stop_hook_active: false, answer: 'send-back' })
    assert.equal(done.status, 0)
    assert.deepEqual(JSON.parse(done.stdout), { decision: 'block', reason: 'not yet: the reason' }, event)
  }
})

test('an agent that was already sent back once is let go, so a turn can always end', (t) => {
  for (const event of ['Stop', 'SubagentStop']) {
    const done = run(t, { hook_event_name: event, stop_hook_active: true, answer: 'send-back' })
    assert.equal(done.status, 0)
    assert.equal(done.stdout, '', `${event}: the hook asked to send the agent back a second time and was not allowed to`)
  }
})

test('a hook can show the person a message without holding anything up', (t) => {
  const done = run(t, { hook_event_name: 'Stop', stop_hook_active: false, answer: 'tell' })
  assert.equal(done.status, 0)
  assert.deepEqual(JSON.parse(done.stdout), { systemMessage: 'for the person' })
})

test('a hook with nothing to say prints nothing, and the action proceeds', (t) => {
  for (const answer of ['pass', 'nothing']) {
    const done = run(t, { hook_event_name: 'PreToolUse', tool_name: 'Bash', answer })
    assert.equal(done.status, 0)
    assert.equal(done.stdout, '', answer)
    assert.deepEqual(done.errors, [])
  }
})

test('a refusing hook that breaks lets the action proceed and writes down why, so a person is never trapped by a bug in a hook', (t) => {
  for (const event of ['PreToolUse', 'Stop']) {
    const done = run(t, { hook_event_name: event, stop_hook_active: false, answer: 'throw' })
    assert.equal(done.status, 0, `${event}: exit 0, never the exit code that blocks`)
    assert.equal(done.stdout, '', `${event}: no decision is printed`)
    assert.equal(done.errors.length, 1)
    assert.equal(done.errors[0].hook, 'fixture')
    assert.equal(done.errors[0].error, 'the hook broke')
    assert.equal(done.errors[0].event, event)
  }
})

test('a refusing hook handed input it cannot read lets the action proceed and writes that down', (t) => {
  const done = run(t, 'this is not JSON')
  assert.equal(done.status, 0)
  assert.equal(done.stdout, '')
  assert.equal(done.errors.length, 1)
  assert.match(done.errors[0].error, /hook input is not JSON/)
})
