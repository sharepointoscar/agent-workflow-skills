/**
 * #19 · [Task] A task goes to a person after a fixed number of build and QA
 * rounds: a person is handed a task the builder and QA cannot get to pass
 * after a fixed number of rounds, instead of the two going back and forth
 * without end.
 *
 * That Claude Code is told to run the rounds hook, and that what it is told
 * to run works as written: each registered command is started exactly as
 * `hooks/hooks.json` spells it, with only the plugin root filled in.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, stopPayload } from './helpers/sandbox.mjs'
import { transcriptOf } from './helpers/check.mjs'
import { atTheLimit, callPayload, shellChange } from './helpers/rounds.mjs'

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
  const done = spawnSync(handler.command, args, { input: JSON.stringify(payload), env: { ...box.env, HARNESS_GIT_TIMEOUT_MS: '60000' }, encoding: 'utf8', cwd: payload.cwd })
  assert.equal(done.status, 0, done.stderr)
  return done.stdout ? JSON.parse(done.stdout) : null
}

test('Claude Code runs the rounds hook before every file write and shell command and when a turn ends, and the hook as registered holds the repair after the limit and refuses a turn that changed the work another way', (t) => {
  const handlers = registered('rounds.mjs')
  assert.deepEqual(handlers.map((handler) => handler.event).sort(), ['PreToolUse', 'Stop', 'SubagentStop'], 'once before a call, once for each kind of stop')
  for (const handler of handlers) {
    if (handler.event === 'PreToolUse') assert.equal(handler.matcher, 'Bash|Write|Edit|MultiEdit|NotebookEdit', 'every tool that can change a file, and nothing else')
    else assert.equal(handler.matcher, null, 'a stop has nothing to match on')
    assert.equal(handler.type, 'command')
    assert.deepEqual([handler.command, handler.args[0]], ['/bin/sh', '${CLAUDE_PLUGIN_ROOT}/runtime/run'], 'started by /bin/sh through runtime/run, so the node installed beside it runs the script, and the path stays one argument that no shell re-reads')
    assert.notEqual(handler.async, true, 'a hook that is not waited for cannot hold anything')
    assert.ok(Number.isInteger(handler.timeout) && handler.timeout >= 20, 'it is given time to wait its turn at the record')
  }
  const on = Object.fromEntries(handlers.map((handler) => [handler.event, handler]))

  const { box, repo, builder } = atTheLimit(t)
  const held = start(on.PreToolUse, box, callPayload(box, builder, 'Edit', { file_path: join(repo, 'src', 'total.mjs'), old_string: 'a', new_string: 'b' }))
  assert.equal(held?.hookSpecificOutput?.permissionDecision, 'ask', 'the repair after the limit is held for a person')

  shellChange(box, builder, 'src/total.mjs')
  const ended = start(on.Stop, box, stopPayload({ sessionId: builder.sessionId, transcriptPath: transcriptOf(box, builder.sessionId), cwd: repo, lastMessage: 'done' }))
  assert.equal(ended?.decision, 'block', 'the turn that changed the work by a command is refused')
})
