/**
 * #14 · [Task] "Done" is refused unless a test was seen failing and then
 * passing: a person is told a task is done only when the system has seen the
 * proof.
 *
 * A declared file edited before the test was ever seen failing leaves the
 * task blocked: the red run cannot be made up afterwards. The refusal says
 * exactly that and how to recover, and recovering takes a person: the check
 * is declared again, they agree to it, and the proof is counted from then.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, Work, agreedCheck, catchUp, readCheckFile } from './helpers/check.mjs'

const TEST = CONTRACT.test_command
const SUITE = CONTRACT.suite_command
const DONE = 'The task is done: the total is now the sum of the prices.'

function blocked(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.edit('src/total.mjs').run(TEST, { ok: false }).run(TEST).run(SUITE)
  return { box, repo, work }
}

test('a person is told why a task is blocked and how it is recovered: a declared file was edited before the test was seen failing, and the way back is to put the files back, declare the check again for a person to agree, and see the test fail before the change', (t) => {
  const { work } = blocked(t)
  const { sentBack } = work.stop(DONE)
  assert.match(sentBack, /State: blocked/)
  assert.match(sentBack, /The task is blocked: a declared file \("src\/total\.mjs", [^)]+\) was edited before the declared test was seen failing/)
  assert.match(sentBack, /To recover:/)
  assert.match(sentBack, /put the declared files back as they were before the change/)
  assert.match(sentBack, /declare the check again with the mcp__plugin_harness_check__declare tool/)
  assert.match(sentBack, /a person is asked to agree/)
  assert.match(sentBack, /run the declared test and see it fail/)
  assert.match(work.call('show').text, /To recover:/, 'the check says the same when it is shown')
})

test('a person recovers a blocked task by agreeing to the check again: the same check declared again is held for them, nothing changes with nobody there, and once they approve the proof is counted from that moment', (t) => {
  const { box, work } = blocked(t)
  const before = readCheckFile(box, 'shop', '14')

  const alone = work.call('declare', CONTRACT, { person: 'absent' })
  assert.ok(alone.held, 'declaring the same check again on a blocked task is held for a person')
  assert.match(alone.held, /start the check of issue #14 in shop over/)
  assert.match(alone.held, /blocked/)
  assert.deepEqual(readCheckFile(box, 'shop', '14'), before, 'with nobody there nothing changes')
  assert.ok(work.stop(DONE).sentBack, 'and "done" is still refused')

  catchUp(box)
  const again = work.call('declare', CONTRACT)
  assert.ok(again.held)
  assert.equal(again.isError, false, again.text)
  assert.match(again.text, /declared again/)
  const after = readCheckFile(box, 'shop', '14')
  assert.ok(after.declared.at > before.declared.at, 'the proof is counted from the new declaration')
  assert.equal(after.agreed.by, 'a person, at the approval prompt')
  assert.equal(after.replaced.length, 1, 'the declaration it restarts is kept')

  work.run(TEST, { ok: false }).edit('src/total.mjs').run(TEST).run(SUITE)
  assert.equal(work.stop(DONE).answer, null)
})

test('a person is not asked to agree again to a check that is not blocked: declaring the same check on a task that is building changes nothing and is not held', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.run(TEST, { ok: false }).edit('src/total.mjs')
  const same = work.call('declare', CONTRACT, { person: 'absent' })
  assert.equal(same.held, null)
  assert.match(same.text, /Already declared/)
})
