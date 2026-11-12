/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * A session that starts on a task with a check is told so, and which tool
 * shows it, so the agent reads what "done" means before it works.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, SESSION, agreedCheck, callCheck, checkFile, transcriptOf } from './helpers/check.mjs'
import { STATE_HOOK, recordState, runHook } from './helpers/state-server.mjs'

/** What a session that starts in `cwd` is handed, or `null` for nothing. */
function startedIn(box, cwd) {
  const run = runHook(box, { session_id: SESSION, transcript_path: transcriptOf(box), cwd, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-test-model-1' }, { hook: STATE_HOOK, env: { HARNESS_GIT_TIMEOUT_MS: '60000' } })
  assert.equal(run.status, 0, run.stderr)
  return run.stdout ? JSON.parse(run.stdout).hookSpecificOutput.additionalContext : null
}

const POINTER = /This task has a check[^\n]*`mcp__plugin_harness_check__show`/

test('a person can rely on a new session knowing the task has a check: it is told whether a person agreed to it and which tool shows it, beside the recorded state or alone', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  assert.doesNotMatch(startedIn(box, repo) ?? '', POINTER, 'a task with no check is told of none')

  assert.equal(callCheck(box, repo, 'declare', CONTRACT).isError, false)
  const proposed = startedIn(box, repo)
  assert.match(proposed, POINTER)
  assert.match(proposed, /not agreed yet/)
  assert.match(proposed, /No state is recorded yet/, 'the line about the state is still there')

  agreedCheck(box, repo)
  recordState(box, repo, 'decision', 'Totals are kept in cents')
  const agreed = startedIn(box, repo)
  assert.match(agreed, /Totals are kept in cents/)
  assert.match(agreed, POINTER)
  assert.match(agreed, /agreed by a person/)
  assert.ok(!agreed.includes(CONTRACT.test_command) && !agreed.includes(CONTRACT.checks[0].action), 'what an agent declared is not put into the context: the tool shows it, quoted as data')
})

test('a session on a branch that names no task is told of a check only when there is one, and a check file that cannot be read is said, not passed over', (t) => {
  const box = sandbox(t)
  const main = box.repo('shop', 'main')
  assert.equal(startedIn(box, main), null)

  const other = sandbox(t)
  const repo = other.repo('shop', 'feat/14-proof')
  assert.equal(callCheck(other, repo, 'declare', CONTRACT).isError, false)
  writeFileSync(checkFile(other, 'shop', 'issue-14'), '{ not json')
  assert.match(startedIn(other, repo), /check file of this task could not be read/)
})
