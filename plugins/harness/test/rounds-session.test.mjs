/**
 * #19 · [Task] A task goes to a person after a fixed number of build and QA
 * rounds: a person is handed a task the builder and QA cannot get to pass
 * after a fixed number of rounds, instead of the two going back and forth
 * without end.
 *
 * How to test, step 3 (negative): start a new session on the same task after
 * the limit. It is still held. The count is kept by the task, the repository
 * and the issue, so a new session, a new subagent or a renamed branch starts
 * nothing over.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Work } from './helpers/check.mjs'
import { FAILURES, LATER_SESSION, atTheLimit, edit, readRounds, roundsErrors, stop } from './helpers/rounds.mjs'

test('a person keeps a task that reached the limit until they release it: a new session on it, a new subagent and a renamed branch are all still held, and shown both rounds', (t) => {
  const { box, repo } = atTheLimit(t)
  box.git(repo, 'branch', '-m', 'fix/19-start-again')

  const later = new Work(box, repo, { sessionId: LATER_SESSION, branch: 'fix/19-start-again', prompt: 'pick up the task and fix the total' })
  const fromLater = edit(box, later, 'src/total.mjs', { person: 'absent' })
  assert.ok(fromLater.held, 'a new session on the same task is still held')
  for (const failure of FAILURES.slice(0, 2)) assert.ok(fromLater.held.includes(JSON.stringify(failure)), `it is shown the rounds before it: ${failure}`)

  const helper = new Work(box, repo, { sessionId: LATER_SESSION, agentId: 'a19b2c3d4e5f6071', agentType: 'general-purpose', branch: 'fix/19-start-again', prompt: 'fix the total' })
  assert.ok(edit(box, helper, 'src/total.mjs', { person: 'absent' }).held, 'so is a new subagent')

  assert.deepEqual(readRounds(box).rounds.map((each) => each.round), [1, 2], 'nothing was counted again or started over')
  assert.deepEqual(roundsErrors(box), [])
})

test('a person can rely on the count never going down: putting the work back to the commit QA first failed counts as a change, not as a round given back', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  const first = readRounds(box).rounds[0].commit
  box.git(repo, 'reset', '-q', '--hard', first)

  const ended = stop(box, builder)
  assert.ok(ended.sentBack, 'the change back is a third round no person released, and the turn is refused')
  const rounds = readRounds(box).rounds
  assert.deepEqual(rounds.map((each) => each.round), [1, 2, 3], 'the two rounds stay, and the change back is the third')
  assert.ok(edit(box, builder, 'src/total.mjs', { person: 'absent' }).held)
  assert.deepEqual(roundsErrors(box), [])
})
