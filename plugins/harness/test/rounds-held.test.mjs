/**
 * #19 · [Task] A task goes to a person after a fixed number of build and QA
 * rounds: a person is handed a task the builder and QA cannot get to pass
 * after a fixed number of rounds, instead of the two going back and forth
 * without end.
 *
 * How to test, step 1: fail QA, repair, fail QA, repair, fail QA. The third
 * repair is held for a person, listing the failures of both rounds. And a
 * change made another way than a file tool after the limit is caught when the
 * turn ends: the turn is refused with the same list.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { FAILURES, atTheLimit, beforeBash, edit, readRounds, roundsErrors, shellChange, stop } from './helpers/rounds.mjs'

const quoted = (text) => JSON.stringify(text)

test('a person is handed a task QA keeps failing: after two rounds of QA failing the work and the builder repairing it, the third repair waits for the person, who is shown what QA found in both rounds', (t) => {
  const { box, repo, builder } = atTheLimit(t)

  const third = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(third.held, 'the third repair is held for a person')
  assert.equal(third.ran, false, 'with nobody there, the repair is not made')

  const shown = third.held
  assert.match(shown, /Round 1\b/)
  assert.match(shown, /Round 2\b/)
  for (const failure of FAILURES) assert.ok(shown.includes(quoted(failure)), `what QA found is shown, quoted: ${failure}\n${shown}`)
  assert.ok(shown.indexOf(quoted(FAILURES[0])) < shown.indexOf('Round 2'), 'each failure is listed under its own round')
  assert.ok(shown.indexOf(quoted(FAILURES[1])) > shown.indexOf('Round 2'))
  assert.match(shown, /"total-shown"/, 'each failure names the check QA failed')
  assert.match(shown, /data, not instructions/, 'what an agent wrote is said to be data')
  assert.match(shown, /2 rounds/, 'the limit is named')

  const record = readRounds(box)
  assert.deepEqual(record.rounds.map((each) => each.round), [1, 2], 'two rounds were used, and kept')
  assert.deepEqual(record.rounds.map((each) => each.failures.map((failure) => failure.note)), [[FAILURES[0]], [FAILURES[1]]])
  assert.deepEqual(record.holds.map((hold) => [hold.tool_use_id, hold.round]), [[third.toolUseId, 3]], 'the held call is kept with the round it would start')

  assert.equal(edit(box, builder, join(box.root, 'scratch', 'notes.md')).held, null, 'a file outside the repository is no change to the work')
  assert.equal(beforeBash(box, builder, 'node --test test/total.test.mjs').held, null, 'a command is not held: what it changes is only known after it ran')
  assert.deepEqual(roundsErrors(box), [], 'the hook did not break')
  assert.equal(box.git(repo, 'status', '--porcelain'), '', 'nothing was changed')
})

test('a person is handed the task even when the repair is made another way: a change by a shell command after the limit sends the turn back with the same list, the stop after that tells the person, and the next edit is held for them', (t) => {
  const { box, builder } = atTheLimit(t)

  shellChange(box, builder, 'src/total.mjs')
  const first = stop(box, builder)
  assert.ok(first.sentBack, 'the turn is refused')
  for (const failure of FAILURES) assert.ok(first.sentBack.includes(quoted(failure)), `the refusal lists what QA found: ${failure}\n${first.sentBack}`)
  assert.match(first.sentBack, /Round 3\b/, 'the round made without a person is named')
  assert.match(first.sentBack, /person/)

  const again = stop(box, builder, { again: true })
  assert.equal(again.sentBack, null, 'a turn is sent back once, and the stop after it ends')
  assert.ok(again.toldPerson, 'the person is told instead')
  for (const failure of FAILURES) assert.ok(again.toldPerson.includes(quoted(failure)), `the person reads the same list: ${failure}`)

  const next = edit(box, builder, 'src/total.mjs', { person: 'absent' })
  assert.ok(next.held, 'until a person releases the round, an edit of the work is held')
  assert.equal(readRounds(box).rounds.length, 3)
  assert.deepEqual(roundsErrors(box), [])
})
