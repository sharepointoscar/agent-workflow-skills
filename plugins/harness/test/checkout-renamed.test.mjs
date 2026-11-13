/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label. Renaming the branch, switching it or
 * detaching HEAD does not give an agent a fresh round count, and a checkout
 * that changes task goes to a person.
 *
 * How to test, step 1: at the round limit, rename the branch to `scratch`,
 * then edit. The edit is held, and the message names the task the checkout
 * was filed under and `scratch`. Checking out a branch named for another
 * issue in the same checkout is the same change of task, and is held too.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { atTheLimit, built, edit, roundsErrors, roundsFile } from './helpers/rounds.mjs'

test('a person keeps a task at its round limit when its branch is renamed: the next change is held, naming the task the checkout was filed under and the branch HEAD names now, and the count is not started over', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const before = readFileSync(roundsFile(box), 'utf8')
  box.git(repo, 'branch', '-m', 'scratch')
  builder.t.branch = 'scratch'

  const renamed = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(renamed.held, 'the change is held for a person')
  assert.equal(renamed.ran, false, 'with nobody there, it is not made')
  assert.match(renamed.held, /issue #19 in shop/, `the task the checkout was filed under is named: ${renamed.held}`)
  assert.match(renamed.held, /branch scratch/, 'and the branch HEAD names now')
  assert.match(renamed.held, /To an agent reading this in place of a result/, 'an agent reading it in place of a result is told not to work around it')
  assert.equal(readFileSync(roundsFile(box), 'utf8'), before, "the task's rounds are as they were")
  assert.equal(existsSync(roundsFile(box, 'shop', 'scratch')), false, 'and no count was started under the new name')
  assert.equal(box.git(repo, 'status', '--porcelain'), '', 'nothing was changed')
  assert.deepEqual(roundsErrors(box), [])
})

test('a person keeps a task at its round limit when a branch for another issue is checked out in its checkout: the next change is held, naming both tasks', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const before = readFileSync(roundsFile(box), 'utf8')
  box.git(repo, 'checkout', '-q', '-b', 'feat/21-start-over')
  builder.t.branch = 'feat/21-start-over'

  const switched = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(switched.held, 'the change is held for a person')
  assert.match(switched.held, /issue #19 in shop/, `the task the checkout was filed under is named: ${switched.held}`)
  assert.match(switched.held, /issue #21\b/, 'and the task HEAD names now')
  assert.equal(readFileSync(roundsFile(box), 'utf8'), before, "the task's rounds are as they were")
  assert.equal(existsSync(roundsFile(box, 'shop', '21')), false, 'and no count was started for the other issue')
  assert.deepEqual(roundsErrors(box), [])
})

// QA ruling 1: the move prompt tells the person what approving it releases.
test('a person asked to move a checkout to another task is told what they release: how many rounds the task it leaves has used against its limit, and that the task it moves to starts with none', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  box.git(repo, 'checkout', '-q', '-b', 'feat/21-start-over')
  builder.t.branch = 'feat/21-start-over'
  const atLimit = edit(box, builder, 'src/total.mjs', { person: 'absent' }).held
  assert.ok(atLimit, 'the change is held for a person')
  assert.match(atLimit, /issue #19 has used 2 of its limit of 2 rounds of repair/, `the rounds the task it leaves has used are named, against its limit: ${atLimit}`)
  assert.match(atLimit, /issue #21 has used none/, 'and the task it moves to starts with none')
  assert.equal(existsSync(roundsFile(box, 'shop', '21')), false, 'saying so starts no count for it')
})

test('a person asked to move a checkout far from any limit is told the same: the task it leaves has used none of its rounds, and nor has the task it moves to', (t) => {
  const { box, repo, builder } = built(t)
  box.git(repo, 'branch', '-m', 'scratch')
  builder.t.branch = 'scratch'
  const held = edit(box, builder, 'src/total.mjs', { person: 'absent' }).held
  assert.match(held ?? '', /issue #19 has used none of its limit of 2 rounds of repair/, `the rounds of the task it leaves: ${held}`)
  assert.match(held, /branch scratch has used none/, 'and of the task it moves to')
  assert.deepEqual(roundsErrors(box), [])
})

test('a person is asked before a checkout goes on under another task even far from any limit: the first change after a rename is held, and a new name for the same issue is not', (t) => {
  const { box, repo, builder } = built(t)
  box.git(repo, 'branch', '-m', 'fix/19-same-issue')
  builder.t.branch = 'fix/19-same-issue'
  assert.equal(edit(box, builder, 'src/total.mjs', { person: 'absent' }).held, null, 'a branch named again for the same issue is the same task')

  box.git(repo, 'branch', '-m', 'scratch')
  builder.t.branch = 'scratch'
  const renamed = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(renamed.held, 'a name for no issue is another task, and the change is held')
  assert.match(renamed.held, /issue #19 in shop/)
  assert.match(renamed.held, /branch scratch/)
  assert.deepEqual(roundsErrors(box), [])
})
