/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * The declared command is recognised however an agent wraps it, as long as
 * the exit status of the line is still its own: inside parentheses, through
 * `bash -c`, after `cd <dir> &&`, or with variables set in front. Piped, it
 * ran with an unknown result, which is never a pass.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, SESSION, Work, transcriptOf } from './helpers/check.mjs'
import { evidenceOf, runOf } from '../lib/check-evidence.mjs'

const TEST = CONTRACT.test_command

test('a person can rely on a wrapped run of the declared test counting as that test: in parentheses, through bash -c, after cd, or with variables in front', () => {
  for (const line of [
    `(${TEST})`,
    `( cd api && ${TEST} )`,
    `bash -c '${TEST}'`,
    `bash -lc "${TEST}"`,
    `sh -c 'cd api && ${TEST}'`,
    `cd api && ${TEST}`,
    `cd api && (${TEST})`,
    `CI=1 ${TEST}`,
    `CI=1 NODE_ENV=test ${TEST}`,
    `env CI=1 ${TEST}`,
    `cd api && CI=1 bash -c '${TEST}'`,
    `${TEST} > out.log 2>&1`,
  ]) {
    assert.deepEqual(runOf(line, TEST), { runs: true, known: true }, line)
  }
})

test('a person can rely on a wrapped run never counting when its result is not its own: piped, backgrounded, followed by another command or run only when another fails, inside or outside the wrapper', () => {
  for (const line of [
    `${TEST} | tail -5`,
    `(${TEST}) | tail -5`,
    `bash -c '${TEST} | tail -5'`,
    `bash -c '${TEST}' | tail -5`,
    `(${TEST}; echo done)`,
    `(${TEST}) || true`,
    `bash -c '${TEST} || true'`,
    `false || (${TEST})`,
    `(${TEST}) && echo ok`,
    `${TEST} &`,
    `(${TEST} &)`,
    `CI=1 ${TEST}; true`,
  ]) {
    const run = runOf(line, TEST)
    assert.equal(run.runs, true, `seen as a run of the test: ${line}`)
    assert.equal(run.known, false, `with an unknown result: ${line}`)
    assert.equal(typeof run.why, 'string', `and a reason: ${line}`)
  }
  for (const line of ['echo "$(node --test test/total.test.mjs)"', 'node --test test/other.test.mjs', `bash -c "$CMD"`, `echo '${TEST}'`, `time ${TEST}`]) {
    assert.equal(runOf(line, TEST).runs, false, `not a run of the declared test: ${line}`)
  }
})

test('a person is shown the red run and the green run of a builder that wrapped the declared test, and a piped run is still not a green run', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  const since = new Date(Date.now() - 1).toISOString()
  const work = new Work(box, repo)
  work.run(`(${TEST})`, { ok: false })
  const red = work.lastCall
  work.edit('src/total.mjs').run(`CI=1 bash -c '${TEST}'`)
  const green = work.lastCall
  const seen = () => evidenceOf({ contract: CONTRACT, since, root: repo, transcripts: [{ session_id: SESSION, path: transcriptOf(box) }] })
  assert.equal(seen().red?.tool_use_id, red)
  assert.equal(seen().green?.tool_use_id, green)

  work.edit('src/total.mjs').run(`bash -c '${TEST} | tail -5'`)
  assert.equal(seen().green, null, 'the run after the last edit was piped')
  assert.match(seen().unknown_test.why, /piped/)
})
