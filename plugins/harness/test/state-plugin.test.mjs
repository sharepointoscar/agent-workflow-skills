/**
 * #10 · [Task] A new session inherits the state of the task, not a retelling.
 *
 * The wiring of the state: that Claude Code is told to run the hook whenever a
 * session starts, that `/harness:state` runs the command that ships in the
 * plugin, and that the README says what a person and an agent need to know.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const readJson = (...parts) => JSON.parse(readFileSync(join(PLUGIN_ROOT, ...parts), 'utf8'))

test('Claude Code runs the state hook every time a session starts: new, resumed, forked, cleared or compacted', () => {
  const groups = readJson('hooks', 'hooks.json').hooks.SessionStart ?? []
  const handlers = groups.flatMap((group) => group.hooks.map((handler) => ({ matcher: group.matcher ?? null, ...handler })))
  const state = handlers.filter((handler) => (handler.args ?? []).some((arg) => arg === '${CLAUDE_PLUGIN_ROOT}/hooks/state.mjs'))

  assert.equal(state.length, 1, 'exactly one state hook on SessionStart')
  assert.equal(state[0].type, 'command')
  assert.equal(state[0].command, 'node', 'run through node directly, with the script as an argument, so no shell re-reads the path')
  assert.equal(state[0].matcher, null, 'no matcher: SessionStart is matched on how the session started, and the state is wanted however it did')
  assert.notEqual(state[0].async, true, 'the context must be there before the first prompt is answered')
  assert.ok(state[0].timeout <= 30, 'a session start is not kept waiting long')
  assert.ok(existsSync(join(PLUGIN_ROOT, 'hooks', 'state.mjs')))
})
