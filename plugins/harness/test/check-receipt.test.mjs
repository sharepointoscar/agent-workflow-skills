/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * The proof is kept where a person reads how a task was produced: the receipt
 * of #7 · [Task] Every finished task leaves a receipt of how it was produced
 * (a person can compare two runs of the same task count for count) stores
 * the result of the check, and its summary says it in one line, with a line
 * for each acceptance check.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox, stopPayload } from './helpers/sandbox.mjs'
import { CONTRACT, OTHER_SESSION, SESSION, Work, agreedCheck, transcriptOf } from './helpers/check.mjs'
import { mergeReceipt } from '../lib/receipt.mjs'
import { renderSummary } from '../lib/summary.mjs'

const TEST = CONTRACT.test_command
const SUITE = CONTRACT.suite_command
const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

/** End the session's turn the way Claude Code does, and return the receipt the hook wrote. */
function receiptAfterStop(box, repo, sessionId = SESSION) {
  const run = box.hook(stopPayload({ sessionId, transcriptPath: transcriptOf(box, sessionId), cwd: repo }), PATIENT)
  assert.equal(run.status, 0, run.stderr)
  const files = box.receiptFiles()
  assert.equal(files.length, 1, `one receipt was written: ${files.join(', ')}`)
  return box.readReceipt(files[0])
}

test('a person reads the proof on the receipt of the task: the state of the check, the red run, the green run and the suite run with their exit codes, and each acceptance check as pass, fail or unverified', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const builder = new Work(box, repo)
  builder.run(TEST, { ok: false })
  const red = builder.lastCall
  builder.edit('src/total.mjs').run(TEST)
  const green = builder.lastCall
  builder.run(SUITE)
  const suite = builder.lastCall
  const commit = builder.commit()
  const other = new Work(box, repo, { sessionId: OTHER_SESSION })
  other.run('node scripts/open-basket.mjs --items 2', { result: 'total 12.50' })
  assert.equal(other.call('verify', { check: 'total-shown', result: 'pass', evidence: other.lastCall }).isError, false)

  const receipt = receiptAfterStop(box, repo)
  assert.equal(receipt.check.schema, 'harness-check-result/1')
  assert.equal(receipt.check.state, 'needs_review')
  assert.deepEqual([receipt.check.red_run.tool_use_id, receipt.check.red_run.exit], [red, 1])
  assert.deepEqual([receipt.check.green_run.tool_use_id, receipt.check.green_run.exit], [green, 0])
  assert.deepEqual([receipt.check.suite_run.tool_use_id, receipt.check.suite_run.exit], [suite, 0])
  assert.deepEqual(receipt.check.checks.map((check) => [check.id, check.result, check.commit]), [['total-shown', 'pass', commit], ['empty-basket', 'unverified', null]])
  assert.ok(!JSON.stringify(receipt.check).includes('open-basket'), 'like the rest of the receipt, it holds no command line')

  const shown = box.command(repo, ['--offline'], PATIENT)
  assert.equal(shown.status, 0, shown.stderr)
  assert.ok(
    shown.stdout.includes(['- Check: needs_review, red run exit 1, green run exit 0, suite run exit 0', '    1. "total-shown": pass', '    2. "empty-basket": unverified', '- Retries:'].join('\n')),
    `the summary says the check after the tests, one line per acceptance check:\n${shown.stdout}`,
  )
})

test('a person reads on the receipt what the proof still lacks: a run that was not seen says so, and a task with no declared check says none was declared', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  new Work(box, repo).edit('src/total.mjs').run(TEST)
  const receipt = receiptAfterStop(box, repo)
  assert.equal(receipt.check.state, 'blocked')
  assert.equal(receipt.check.red_run, null)
  assert.match(renderSummary(receipt), /^- Check: blocked, red run not seen, green run exit 0, suite run not seen\n {4}1\. "total-shown": unverified\n {4}2\. "empty-basket": unverified$/m)

  const none = sandbox(t)
  const bare = none.repo('shop', 'feat/15-other')
  new Work(none, bare, { branch: 'feat/15-other' }).edit('src/total.mjs')
  const plain = receiptAfterStop(none, bare)
  assert.equal(plain.check, null)
  assert.match(renderSummary(plain), /^- Check: none declared$/m)

  const { check, ...older } = plain
  assert.doesNotMatch(renderSummary(older), /^- Check:/m, 'a receipt written before the check was kept says nothing of it')
})

test('a person keeps the proof a receipt already holds when a later stop cannot work it out: the check is carried over, and a new result replaces it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  new Work(box, repo).run(TEST, { ok: false })
  const first = receiptAfterStop(box, repo)
  assert.equal(first.check.state, 'building')

  const again = { ctx: { root: repo, name: first.repo, remote: first.remote, branch: first.branch, head: first.accepted_commit, host: first.host }, task: { key: first.task, issue: first.issue, feature: first.feature }, runs: [], rules: first.rules, rollback: { sha: first.rollback_commit, basis: first.rollback_basis }, uncommitted: 0, now: new Date().toISOString() }
  assert.deepEqual(mergeReceipt(first, again).check, first.check, 'a stop that hands no check keeps the one the receipt has')
  assert.equal(mergeReceipt(first, { ...again, check: { ...first.check, state: 'needs_review' } }).check.state, 'needs_review')
  assert.equal(mergeReceipt(null, again).check, null)
})
