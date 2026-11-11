/**
 * #10 · [Task] A new session inherits the state of the task, not a retelling.
 *
 * The command an agent calls to read the state of its task and to add to it.
 * It is run here as the child process an agent's Bash call starts, in real
 * repositories, with the harness home inside the sandbox. Nothing is mocked.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_ROOT, sandbox } from './helpers/sandbox.mjs'

const STATE_COMMAND = join(PLUGIN_ROOT, 'scripts', 'state.mjs')

/** Run the state command in `cwd`, the way an agent's Bash call does. */
const state = (box, cwd, ...args) => spawnSync(process.execPath, [STATE_COMMAND, ...args], { cwd, env: box.env, encoding: 'utf8' })

/** The same, for a call that must succeed. */
function record(box, cwd, ...args) {
  const run = state(box, cwd, ...args)
  assert.equal(run.status, 0, `state ${args[0]} failed: ${run.stderr}`)
  return run
}

const stateFile = (box, repo, task) => join(box.harnessHome, 'state', repo, `${task}.json`)
const readState = (box, repo, task) => JSON.parse(readFileSync(stateFile(box, repo, task), 'utf8'))
const texts = (entries) => entries.map((entry) => entry.text)

test('an agent that records the same decision twice finds it stored once, and the second call changes nothing', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/10-state-probe')

  const first = record(box, repo, 'decision', 'Keep one state file per task, not one per session')
  const before = readFileSync(stateFile(box, 'shop', '10'), 'utf8')
  const second = record(box, repo, 'decision', 'Keep one state file per task, not one per session')

  assert.match(first.stdout, /^Decision recorded for issue #10 in shop\.\n$/)
  assert.match(second.stdout, /^Already recorded for issue #10 in shop: nothing changed\.\n$/)
  assert.deepEqual(texts(readState(box, 'shop', '10').decisions), ['Keep one state file per task, not one per session'])
  assert.equal(readFileSync(stateFile(box, 'shop', '10'), 'utf8'), before, 'the file is byte for byte what the first call left, its updated time included')

  // The same words spaced or wrapped differently are the same decision.
  record(box, repo, 'decision', '  Keep one state file per task,\n   not one per session ')
  assert.equal(readState(box, 'shop', '10').decisions.length, 1)

  // A different decision is a second entry, and the same text in another list is not a duplicate.
  record(box, repo, 'decision', 'File the state under the same task as the receipt')
  record(box, repo, 'failure', 'Keep one state file per task, not one per session')
  const stored = readState(box, 'shop', '10')
  assert.equal(stored.decisions.length, 2)
  assert.equal(stored.failures.length, 1)
})
