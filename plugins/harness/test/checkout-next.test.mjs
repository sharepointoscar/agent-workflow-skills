/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label.
 *
 * QA ruling 7: starting the next body of work in the same checkout is held
 * once. `git checkout -b feat/<next>` in a checkout filed under the last task
 * holds the first change until a person approves, naming both tasks. Nothing
 * waives it: the old branch merged, or deleted, is something any agent can
 * bring about in one command. A person approves once for each new body of
 * work in a checkout.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkoutRecord } from './helpers/checkout.mjs'
import { BRANCH, built, edit, roundsErrors } from './helpers/rounds.mjs'

test('a person approves once for each new body of work started in a checkout: with the last task merged and its branch deleted, the first change on a branch for the next issue is held, naming both, and once approved the work goes on without asking', (t) => {
  const { box, repo, builder } = built(t)
  box.git(repo, 'checkout', '-q', 'main')
  box.git(repo, 'merge', '-q', '--ff-only', BRANCH)
  box.git(repo, 'branch', '-d', BRANCH)
  box.git(repo, 'checkout', '-q', '-b', 'feat/21-next')
  builder.t.branch = 'feat/21-next'

  const first = edit(box, builder, 'src/next.mjs', { person: 'absent' })
  assert.ok(first.held, 'the first change on the branch for the next issue is held for a person, though the last task is merged and its branch is gone')
  assert.equal(first.ran, false, 'with nobody there, it is not made')
  assert.match(first.held, /issue #19 in shop/, `the task the checkout is filed under is named: ${first.held}`)
  assert.match(first.held, /issue #21\b/, 'and the next one')
  assert.equal(checkoutRecord(box, repo)?.task.key, '19', 'until a person approves, the checkout is still the last task\'s')

  const approved = edit(box, builder, 'src/next.mjs', { person: 'approves' })
  assert.ok(approved.held, 'asked again, a person approves')
  assert.equal(approved.ran, true, 'and the change is made')
  assert.equal(edit(box, builder, 'src/next.mjs', { person: 'absent' }).held, null, 'its work goes on without asking again')
  assert.equal(checkoutRecord(box, repo)?.task.key, '21', 'and the checkout is filed under the next issue')
  assert.deepEqual(roundsErrors(box), [])
})
