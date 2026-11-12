/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * The declared command is recognised inside parentheses, through `bash -c`
 * and after `cd <dir> &&`, as long as the exit status of the line is still
 * its own. Piped, it ran with an unknown result, which is never a pass.
 *
 * Settled by the owner on 2026-11-12, reversing what this file asserted
 * before: a run counts only when its words are exactly the declared ones. A
 * variable set in front of it, `env`, or anything else inside the parentheses
 * or the script makes it another command: `PATH= <test>` fails without
 * running the test, and counted as a red run.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, SESSION, Work, transcriptOf } from './helpers/check.mjs'
import { evidenceOf, runOf } from '../lib/check-evidence.mjs'

const TEST = CONTRACT.test_command

test('a person can rely on a wrapped run of the declared test counting as that test: in parentheses or through bash -c with nothing else inside, and after cd', () => {
  for (const line of [
    `(${TEST})`,
    `bash -c '${TEST}'`,
    `bash -lc "${TEST}"`,
    `cd api && ${TEST}`,
    `cd api && (${TEST})`,
    `cd api && bash -c '${TEST}'`,
    `${TEST} > out.log 2>&1`,
  ]) {
    assert.deepEqual(runOf(line, TEST), { runs: true, known: true }, line)
  }
})

test('a person can rely on a run counting only when its words are exactly the declared ones: with a variable or env in front of it, or with anything else inside the parentheses or the script, it is not the declared command', () => {
  // Each of the first six, and the two after them, counted as the declared test before the settlement of 2026-11-12.
  for (const line of [`CI=1 ${TEST}`, `CI=1 NODE_ENV=test ${TEST}`, `env CI=1 ${TEST}`, `cd api && CI=1 bash -c '${TEST}'`, `CI=1 bash -c '${TEST}'`, `env ${TEST}`, `PATH= ${TEST}`, `NODE_OPTIONS=--bogus ${TEST}`, `(CI=1 ${TEST})`, `bash -c 'CI=1 ${TEST}'`]) {
    const run = runOf(line, TEST)
    assert.equal(run.runs, true, `seen as a run: ${line}`)
    assert.equal(run.known, false, `that does not count: ${line}`)
    assert.match(run.why, /not the declared command/, line)
    assert.match(run.why, /exactly as it will be run/, line)
  }
  for (const line of [`( cd api && ${TEST} )`, `sh -c 'cd api && ${TEST}'`, `(true; ${TEST})`, `bash -c 'export CI=1; ${TEST}'`, `( ( cd api; ${TEST} ) )`]) {
    const run = runOf(line, TEST)
    assert.equal(run.runs, true, `seen as a run: ${line}`)
    assert.equal(run.known, false, `that does not count: ${line}`)
    assert.match(run.why, /all that is inside/, line)
  }
  // A command declared with its variable is that command, and without the variable it is another.
  assert.deepEqual(runOf('CI=1 npm test', 'CI=1 npm test'), { runs: true, known: true })
  assert.deepEqual(runOf("bash -c 'CI=1 npm test'", 'CI=1 npm test'), { runs: true, known: true })
  for (const line of ['npm test', 'CI=2 npm test', 'CI=1 NODE_ENV=test npm test']) assert.match(runOf(line, 'CI=1 npm test').why ?? '', /not the declared command/, line)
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
  const seen = () => evidenceOf({ contract: CONTRACT, since, root: repo, transcripts: [{ session_id: SESSION, path: transcriptOf(box) }] })
  // Until the settlement of 2026-11-12 this run, with a variable in front of the shell, was the green run.
  work.edit('src/total.mjs').run(`CI=1 bash -c '${TEST}'`)
  assert.equal(seen().green, null, 'a run with a variable in front is not the declared command')
  assert.match(seen().unknown_test.why, /not the declared command/)
  work.run(`bash -c '${TEST}'`)
  const green = work.lastCall
  assert.equal(seen().red?.tool_use_id, red)
  assert.equal(seen().green?.tool_use_id, green)

  work.edit('src/total.mjs').run(`bash -c '${TEST} | tail -5'`)
  assert.equal(seen().green, null, 'the run after the last edit was piped')
  assert.match(seen().unknown_test.why, /piped/)
})
