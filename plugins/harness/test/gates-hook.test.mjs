/**
 * #11 · [Task] Merge, close, destroy and pull requests wait for approval; pushes to main are refused.
 *
 * The one answer the gates add to what a hook can say to Claude Code: hold a
 * tool call until a person approves it. A small hook built on `lib/hook.mjs`
 * is run as the child process Claude Code would start, and its answer is held
 * to the exact JSON Claude Code reads.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const FIXTURE = `
import { askToolCall, guard } from ${JSON.stringify(pathToFileURL(join(PLUGIN_ROOT, 'lib', 'hook.mjs')).href)}

guard('fixture', () => askToolCall('held: the reason'))
`

test('a hook can hold a tool call until a person approves it, and the person is shown why', (t) => {
  const box = sandbox(t)
  const script = join(box.root, 'fixture-hook.mjs')
  writeFileSync(script, FIXTURE)
  const input = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh pr merge 1' }, permission_mode: 'bypassPermissions' }
  const done = spawnSync(process.execPath, [script], { input: JSON.stringify(input), env: box.env, encoding: 'utf8', cwd: box.root })

  assert.equal(done.status, 0, `holding a call is in the answer, not in the exit code; stderr: ${done.stderr}`)
  assert.deepEqual(JSON.parse(done.stdout), {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'held: the reason' },
  })
  assert.equal(existsSync(join(box.harnessHome, 'logs', 'errors.log')), false, 'holding a call is not an error')
})
