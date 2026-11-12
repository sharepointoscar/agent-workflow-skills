/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label, and a checkout that changes task goes to a
 * person.
 *
 * How to test, step 3: a person approves the held edit. It runs, the record
 * names the new task, and the old task's rounds are unchanged. Only a
 * person's approval of that one held call, once, at the prompt, moves the
 * checkout: what the transcript records of the call is what counts, as it is
 * for a released round.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DECIDED } from './helpers/check.mjs'
import { checkoutRecord } from './helpers/checkout.mjs'
import { atTheLimit, edit, readRounds, roundsErrors, roundsFile, stop } from './helpers/rounds.mjs'

test('a person who approves the held change moves the checkout to the task HEAD names: the change goes ahead, the checkout is filed under the new task, and the old task keeps its rounds as they were', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const before = readFileSync(roundsFile(box), 'utf8')
  box.git(repo, 'branch', '-m', 'scratch')
  builder.t.branch = 'scratch'

  const moved = edit(box, builder, 'src/total.mjs', { person: 'approves' })
  assert.ok(moved.held, 'the change is held for a person, who approves it')
  assert.equal(moved.ran, true, 'and it is made')

  const next = edit(box, builder, 'test/total.test.mjs', { person: 'absent' })
  assert.equal(next.held, null, "the checkout is the new task's now: its next change is not held")
  const record = checkoutRecord(box, repo)
  assert.ok(record, 'the checkout has a record')
  assert.equal(record.task.key, 'scratch', 'the record names the task HEAD names')
  assert.deepEqual(record.moves.map((move) => [move.from.key, move.to.key, move.tool_use_id]), [['19', 'scratch', moved.toolUseId]], 'the move is kept with the call the person approved')
  assert.equal(readFileSync(roundsFile(box), 'utf8'), before, "the old task's rounds are as they were")
  assert.equal(stop(box, builder).sentBack, null, 'the turn ends: the new task has no round past a limit')
  assert.equal(readFileSync(roundsFile(box), 'utf8'), before, 'and still are once the turn has ended')
  assert.deepEqual(roundsErrors(box), [])
})

test("a person can rely on only their own approval of the held change moving the checkout: declining it, nobody being there, an approval for longer than the one call, or the permission mode moves nothing, and the next change is held again", (t) => {
  for (const [how, options] of [
    ['declined', { person: 'declines' }],
    ['nobody there', { person: 'absent' }],
    ['an approval for longer than the one call', { person: 'approves', decided: DECIDED.ALWAYS }],
    ['let through by the permission mode', { person: 'approves', decided: DECIDED.MODE }],
  ]) {
    const { box, repo, builder } = atTheLimit(t)
    box.git(repo, 'branch', '-m', 'scratch')
    builder.t.branch = 'scratch'
    edit(box, builder, 'src/total.mjs', options)
    assert.equal(checkoutRecord(box, repo)?.task.key, '19', `${how}: the checkout is still filed under its task`)
    assert.deepEqual(checkoutRecord(box, repo).moves, [], `${how}: nothing was moved`)
    assert.ok(edit(box, builder, 'src/total.mjs', { person: 'absent' }).held, `${how}: the next change is held again`)
    assert.deepEqual(roundsErrors(box), [])
  }
})

test('a person who approves a held change on a detached HEAD keeps the work under the task the checkout was filed under: the change goes ahead as its next round, released by them, and the turn ends', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  box.git(repo, 'checkout', '-q', '--detach')
  builder.t.branch = 'HEAD'

  const third = edit(box, builder, 'src/total.mjs', { person: 'approves' })
  assert.ok(third.held, 'the change is held for a person, who approves it')
  assert.equal(third.ran, true, 'and it is made')
  assert.equal(checkoutRecord(box, repo)?.task.key, '19', 'a detached HEAD names no task: the checkout keeps its own')
  assert.equal(edit(box, builder, 'test/total.test.mjs', { person: 'absent' }).held, null, 'the rest of the round goes on without asking again')
  assert.equal(stop(box, builder).sentBack, null, 'the person released the round with the change, so the turn is not refused')
  assert.deepEqual(readRounds(box).releases.map((release) => [release.round, release.tool_use_id]), [[3, third.toolUseId]], 'the approval is round 3 of the task, released')
  assert.deepEqual(roundsErrors(box), [])
})
