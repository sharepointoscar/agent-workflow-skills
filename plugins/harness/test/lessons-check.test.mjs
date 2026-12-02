/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * How to test, step 2: record a lesson with a required check as its
 * artifact, then try to pass the task without that check. The turn that
 * reports it passed is sent back, and what sends it back names the lesson.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, OTHER_SESSION, Work, agreedCheck } from './helpers/check.mjs'
import { recordLesson } from './helpers/lessons.mjs'

const VERIFIED = 'Every agreed check passed. The task is verified.'

const EMPTY_BASKET_LESSON = {
  failure: 'A task was reported verified while nobody had opened the empty basket, and the total there read NaN.',
  class: 'a pass reported without its acceptance check',
  layer: 'loop: required check',
  artifact: { kind: 'check', check: 'empty-basket' },
  reproduction: { message: VERIFIED },
}

test('a person who recorded a lesson with a required check as its artifact has the task refused a pass without that check, and the refusal names the lesson', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.run(CONTRACT.test_command, { ok: false }).edit('src/total.mjs').run(CONTRACT.test_command).run(CONTRACT.suite_command)
  work.commit()

  const recorded = recordLesson(box, repo, EMPTY_BASKET_LESSON)
  assert.equal(recorded.held, null)
  assert.match(recorded.text, /^Lesson `lesson-1` recorded/)

  const { sentBack } = work.stop(VERIFIED)
  assert.ok(sentBack, 'a pass without the check is sent back')
  assert.match(sentBack, /State: needs_review/)
  assert.match(sentBack, /"empty-basket" \(no agent has recorded a result for it; lesson `lesson-1` requires it/, `the check the lesson requires names the lesson: ${sentBack}`)
  assert.ok(sentBack.includes(EMPTY_BASKET_LESSON.failure), 'with its failure, word for word')
  assert.match(sentBack, /"total-shown" \(no agent has recorded a result for it\)/, 'a check no lesson points at names none')
})

test('a person who recorded a lesson with a required check as its artifact sees the lesson named too when a different agent ran that check and it failed', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.run(CONTRACT.test_command, { ok: false }).edit('src/total.mjs').run(CONTRACT.test_command).run(CONTRACT.suite_command)
  work.commit()
  recordLesson(box, repo, EMPTY_BASKET_LESSON)

  const other = new Work(box, repo, { sessionId: OTHER_SESSION, prompt: 'verify the agreed checks' })
  other.run('node scripts/open-basket.mjs --items 0', { result: 'total NaN' })
  const failed = other.call('verify', { check: 'empty-basket', result: 'fail', evidence: other.lastCall })
  assert.equal(failed.isError, false, failed.text)

  const { sentBack } = work.stop(VERIFIED)
  assert.ok(sentBack, 'a pass over a failed check is sent back')
  assert.match(sentBack, /The acceptance check "empty-basket" failed when a different agent ran it [^\n]*\. Lesson `lesson-1` requires it: /, `the failed check names the lesson: ${sentBack}`)
  assert.ok(sentBack.includes(EMPTY_BASKET_LESSON.failure), 'with its failure, word for word')
})
