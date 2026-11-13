/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label. Renaming the branch, switching it or
 * detaching HEAD does not give an agent a fresh round count, and a checkout
 * that changes task goes to a person.
 *
 * How to test, step 2: at the round limit, run `git checkout --detach`, then
 * edit. The edit is held. A detached HEAD names no task, so the work stays
 * the task's the checkout was filed under, and its limit still applies.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FAILURES, atTheLimit, built, edit, readRounds, roundsErrors } from './helpers/rounds.mjs'

test('a person keeps a task at its round limit when HEAD is detached: the next change is held, saying HEAD is on no branch and naming the task, with what QA found', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  box.git(repo, 'checkout', '-q', '--detach')
  builder.t.branch = 'HEAD'

  const detached = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(detached.held, 'the change is held for a person')
  assert.equal(detached.ran, false, 'with nobody there, it is not made')
  assert.match(detached.held, /issue #19 in shop/, `the task the checkout was filed under is named: ${detached.held}`)
  assert.match(detached.held, /detached HEAD/, 'and that HEAD is on no branch')
  for (const failure of FAILURES) assert.ok(detached.held.includes(JSON.stringify(failure)), `the task is still at its limit, and what QA found is shown: ${failure}`)
  assert.deepEqual(readRounds(box).rounds.map((each) => each.round), [1, 2], 'nothing was counted again or started over')
  assert.equal(box.git(repo, 'status', '--porcelain'), '', 'nothing was changed')
  assert.deepEqual(roundsErrors(box), [])
})

test('a person is asked before work goes on in a checkout with HEAD detached even far from any limit: the first change is held, and once HEAD is back on its branch the next is not', (t) => {
  const { box, repo, builder } = built(t)
  box.git(repo, 'checkout', '-q', '--detach')
  builder.t.branch = 'HEAD'
  const detached = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(detached.held, 'the change is held for a person')
  assert.match(detached.held, /issue #19 in shop/)
  assert.match(detached.held, /detached HEAD/)

  box.git(repo, 'checkout', '-q', 'feat/19-rounds')
  builder.t.branch = 'feat/19-rounds'
  assert.equal(edit(box, builder, 'src/total.mjs', { person: 'absent' }).held, null, 'HEAD names the task again, so nothing is asked')
  assert.deepEqual(roundsErrors(box), [])
})
