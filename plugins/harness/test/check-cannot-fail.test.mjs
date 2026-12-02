/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * A check that cannot fail is refused: a declared test that already passes
 * before the change shows nothing when it passes after it. "Done" is then
 * refused until a person agrees to a new check.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, Work, agreedCheck, callCheck, catchUp, readCheckFile } from './helpers/check.mjs'

const TEST = CONTRACT.test_command
const SUITE = CONTRACT.suite_command
const DONE = 'The task is done.'
const stateOf = (box, repo) => /state: (\w+)/.exec(callCheck(box, repo, 'show').text)?.[1]

test('a person is not told a task is done on a test that passed before the change: the check is marked as one that cannot fail, the task is blocked, and "done" is refused naming the run that showed it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.run(TEST)
  const passed = work.lastCall
  assert.equal(stateOf(box, repo), 'blocked')

  work.edit('src/total.mjs').run(TEST).run(SUITE)
  assert.equal(stateOf(box, repo), 'blocked', 'passing again after the change proves nothing')
  const { sentBack } = work.stop(DONE)
  assert.match(sentBack, /State: blocked/)
  assert.match(sentBack, new RegExp(`The declared test cannot fail: it exited 0 \\(tool call ${passed}`))
  assert.match(sentBack, /A person has to agree to a new check/)
  assert.doesNotMatch(sentBack, /No red run/, 'said once, as what it is')

  // Failing later does not make up for it: the test passed on the code as it was.
  work.run(TEST, { ok: false }).run(TEST).run(SUITE)
  assert.equal(stateOf(box, repo), 'blocked')
})

test('a person unblocks it by agreeing to a new check: an agent cannot replace the one that cannot fail without them, and once they approve a new one whose test is seen failing first, "done" is accepted', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.run(TEST).edit('src/total.mjs')
  assert.ok(work.stop(DONE).sentBack)

  const better = { ...CONTRACT, test_command: 'node --test test/total-rounding.test.mjs' }
  const alone = work.call('declare', better, { person: 'absent' })
  assert.ok(alone.held, 'the new check is held for a person')
  assert.equal(readCheckFile(box, 'shop', '14').contract.test_command, TEST)
  assert.ok(work.stop(DONE).sentBack, 'still refused')

  catchUp(box)
  assert.equal(work.call('declare', better).isError, false)
  work.run(better.test_command, { ok: false }).edit('src/total.mjs').run(better.test_command).run(SUITE)
  assert.equal(stateOf(box, repo), 'needs_review')
  assert.equal(work.stop(DONE).answer, null)
})

test('a test that fails first and passes after the change is not one that cannot fail', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(TEST).run(SUITE)
  assert.equal(stateOf(box, repo), 'needs_review')
})
