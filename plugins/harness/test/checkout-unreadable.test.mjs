/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label.
 *
 * QA ruling 3: a record of a checkout that cannot be read is a hold naming
 * the file, never a fresh start. No agent may write into the folder, but a
 * script can without the command line naming it, and a record taken as none
 * and written over would file the checkout under whatever HEAD is called
 * now. The rounds file is read the same way: a change that finds it damaged
 * is held, naming it, at any count.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { checkoutFile } from './helpers/checkout.mjs'
import { FAILURES, atTheLimit, beforeBash, built, edit, readRounds, round, roundsErrors, roundsFile, shellChange, stop } from './helpers/rounds.mjs'

const DAMAGED = 'not json\n'

test('a person is asked before every change in a checkout whose record cannot be read: the change is held naming the file, the file is left as it is, and a renamed branch starts nothing over', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const file = checkoutFile(box, repo)
  writeFileSync(file, DAMAGED)
  box.git(repo, 'branch', '-m', 'scratch')
  builder.t.branch = 'scratch'

  const held = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(held.held, 'the change is held for a person')
  assert.equal(held.ran, false, 'with nobody there, it is not made')
  assert.match(held.held, /cannot be read/, `it says the record cannot be read: ${held.held}`)
  assert.ok(held.held.includes(basename(file)), 'and names the file')
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is left as it is')
  assert.equal(existsSync(roundsFile(box, 'shop', 'scratch')), false, 'and no count was started under the new name')

  assert.equal(edit(box, builder, 'src/total.mjs', { person: 'approves' }).ran, true, 'a person who approves lets that one change go ahead')
  assert.ok(edit(box, builder, 'src/total.mjs', { person: 'absent' }).held, 'and the next change is asked about again')
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is still as it was')
})

test('a person is told when a turn changed the work of a checkout whose record cannot be read by shell commands: the file is not written over, and the turn is sent back once, naming it', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const file = checkoutFile(box, repo)
  writeFileSync(file, DAMAGED)
  box.git(repo, 'branch', '-m', 'scratch')
  builder.t.branch = 'scratch'

  assert.equal(shellChange(box, builder, 'src/total.mjs', "sed -i '' 's/0/1/' src/total.mjs").held, null, 'a shell command is not held')
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'a command that spells out a write does not file the checkout over the damaged record')
  const ended = stop(box, builder)
  assert.ok(ended.sentBack, 'the turn is sent back')
  assert.match(ended.sentBack, /cannot read the record/)
  assert.ok(ended.sentBack.includes(basename(file)), 'naming the file')
  const again = stop(box, builder, { again: true })
  assert.equal(again.sentBack, null, 'it is sent back once')
  assert.ok(again.toldPerson?.includes(basename(file)), 'and then the person is told, naming the file')
  assert.equal(readFileSync(file, 'utf8'), DAMAGED, 'the file is still as it was')
})

test('a person is asked before a change that finds the task\'s rounds file damaged, even below its limit: the rounds are counted again from what QA recorded, and that change is held naming the file', (t) => {
  const { box, builder, qa } = built(t)
  round(box, builder, qa, FAILURES[0])
  assert.equal(beforeBash(box, builder, 'git status').denied, null, 'the round is counted, and on disk')
  writeFileSync(roundsFile(box), DAMAGED)

  const held = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(held.held, 'the change is held for a person, one round below the limit')
  assert.ok(held.held.includes(basename(roundsFile(box))), `naming the file: ${held.held}`)
  assert.deepEqual(readRounds(box).rounds.map((each) => each.round), [1], 'the rounds were counted again from what QA recorded')
  const logged = roundsErrors(box)
  assert.equal(logged.length, 1, 'one line in the error log')
  assert.match(logged[0].note, /counted again/)
  assert.equal(edit(box, builder, 'src/total.mjs', { person: 'absent' }).held, null, 'once counted again, the next change below the limit is not held')
})
