/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label.
 *
 * How to test, step 5 (negative): a new checkout on a branch for a new
 * issue. Nothing is held, and the record is created. The first time the
 * harness files work for a checkout, at its first change by a file tool, it
 * records the checkout and the task HEAD names then.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { Work } from './helpers/check.mjs'
import { checkoutRecord, checkoutRecords } from './helpers/checkout.mjs'
import { sandbox } from './helpers/sandbox.mjs'
import { LATER_SESSION, atTheLimit, beforeBash, edit, roundsErrors } from './helpers/rounds.mjs'

test('a person can start a new task in a new checkout without being asked: a worktree on a branch for a new issue is not held, its first change files it under that issue, and the first checkout keeps its own', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const other = join(box.root, 'shop-21')
  box.git(repo, 'worktree', 'add', '-q', '-b', 'wt/21-gift-cards', other)
  const fresh = new Work(box, other, { sessionId: LATER_SESSION, branch: 'wt/21-gift-cards', prompt: 'build the gift cards' })

  const first = edit(box, fresh, 'src/gift.mjs', { person: 'absent' })
  assert.equal(first.held, null, `a new checkout on a branch for a new issue is not held: ${first.held}`)
  assert.equal(first.ran, true, 'and the change is made')
  const record = checkoutRecord(box, other)
  assert.ok(record, `the new checkout is recorded at its first change: ${JSON.stringify(checkoutRecords(box))}`)
  assert.deepEqual([record.task.key, record.task.issue], ['21', 21], 'under the issue its branch is named for')

  assert.equal(checkoutRecord(box, repo)?.task.key, '19', 'the first checkout is still filed under its own task')
  assert.ok(edit(box, builder, 'src/total.mjs', { person: 'absent' }).held, 'and its next change is still held at the limit')
  assert.deepEqual(roundsErrors(box), [])
})

test('a person can cut a branch for a new issue in a checkout that has not changed anything yet: a command that only looks records nothing, and the first change files the checkout under the issue HEAD names then', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'main')
  const work = new Work(box, repo, { branch: 'main', prompt: 'start the gift cards' })
  assert.equal(beforeBash(box, work, 'git status').held, null)
  assert.deepEqual(checkoutRecords(box), [], 'no change was made, so no checkout is recorded')

  box.git(repo, 'checkout', '-q', '-b', 'feat/21-gift-cards')
  work.t.branch = 'feat/21-gift-cards'
  const first = edit(box, work, 'src/gift.mjs', { person: 'absent' })
  assert.equal(first.held, null, `the first change on the new branch is not held: ${first.held}`)
  assert.equal(checkoutRecord(box, repo)?.task.key, '21', 'the checkout is filed under the issue HEAD names at its first change')
  assert.deepEqual(roundsErrors(box), [])
})
