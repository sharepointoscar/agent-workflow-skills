/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label.
 *
 * The receipt hook cuts a turn by the branch each tool call ran on. A branch
 * that is not checked out when the turn ends names its own task, so a branch
 * switched to and back from within one turn would file the work done on it
 * under a task the checkout was never filed under. It names its own task
 * only when the checkout was filed under that task at some time, before or
 * after a move a person approved; otherwise its work is the checkout's.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transcriptOf } from './helpers/check.mjs'
import { stopPayload } from './helpers/sandbox.mjs'
import { BRANCH, atTheLimit, built, edit } from './helpers/rounds.mjs'

const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

/** End the turn of the agent of `work` the way Claude Code does, with the receipt hook. */
function receiptStop(box, work) {
  const run = box.hook(stopPayload({ sessionId: work.sessionId, transcriptPath: transcriptOf(box, work.sessionId), cwd: work.repo }), PATIENT)
  assert.equal(run.status, 0, run.stderr)
}

test('a person can rely on work done on a branch switched to and back from within one turn being on the receipt of the task the checkout is filed under: none is filed under the branch it left', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  box.git(repo, 'checkout', '-q', '-b', 'scratch')
  builder.t.branch = 'scratch'
  builder.run('node --test test/total.test.mjs', { ok: false })
  box.git(repo, 'checkout', '-q', BRANCH)
  builder.t.branch = BRANCH

  receiptStop(box, builder)
  const receipts = box.receiptFiles()
  assert.ok(receipts.includes('receipts/shop/19.json'), `the work is on the receipt of the task: ${receipts.join(', ')}`)
  assert.equal(receipts.some((file) => /scratch/.test(file)), false, `and none is filed under the branch it left: ${receipts.join(', ')}`)
})

test('a person can rely on the work done before a move they approved staying on the receipt of the task it was done for, and the work after it being on the new task\'s', (t) => {
  const { box, repo, builder } = built(t)
  box.git(repo, 'checkout', '-q', '-b', 'feat/21-next')
  builder.t.branch = 'feat/21-next'
  assert.equal(edit(box, builder, 'src/next.mjs', { person: 'approves' }).ran, true, 'a person approves the move')
  assert.equal(edit(box, builder, 'src/next.mjs', { person: 'absent' }).held, null, 'and the work goes on')

  receiptStop(box, builder)
  assert.equal(box.readReceipt('receipts/shop/19.json').tools.Edit, 1, 'the build, done before the move, is on the old task\'s receipt')
  assert.equal(box.readReceipt('receipts/shop/21.json').tools.Edit, 2, 'and the two changes after it are on the new task\'s')
})
