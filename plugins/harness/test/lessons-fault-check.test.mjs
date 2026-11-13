/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * a lesson is recorded once and the system enforces it the next time, so a
 * turn that reports a task done without the check a lesson requires is sent
 * back whatever goes wrong in naming that lesson.
 *
 * The Stop hook lets a turn end when it breaks. So a fault in naming the
 * lessons behind a turn sent back must be caught where the turn is judged
 * (`lib/check-stop.mjs`): the lessons are left out, the reason goes to the
 * error log under `check`, and the turn is sent back. No input makes
 * `lessonsForNaming` throw, so the fault is put in by the test
 * (`helpers/lessons-fault.mjs`).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CONTRACT, Work, agreedCheck } from './helpers/check.mjs'
import { LESSONS_FAULT, faultLessonsNaming } from './helpers/lessons-fault.mjs'
import { recordLesson } from './helpers/lessons.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const VERIFIED = 'Every agreed check passed. The task is verified.'

const EMPTY_BASKET_LESSON = {
  failure: 'A task was reported verified while nobody had opened the empty basket, and the total there read NaN.',
  class: 'a pass reported without its acceptance check',
  layer: 'loop: required check',
  artifact: { kind: 'check', check: 'empty-basket' },
  reproduction: { message: VERIFIED },
}

/** What the error log holds under `hook`: each entry whole, as the log keeps it. */
function logged(box, hook) {
  let text
  try {
    text = readFileSync(join(box.harnessHome, 'logs', 'errors.log'), 'utf8')
  } catch {
    return []
  }
  return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.hook === hook)
}

test('a person can rely on a turn that reports an unproved task verified still being sent back when naming its lessons fails: the turn is sent back without them, and the reason goes to the error log', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  agreedCheck(box, repo)
  const work = new Work(box, repo)
  work.run(CONTRACT.test_command, { ok: false }).edit('src/total.mjs').run(CONTRACT.test_command).run(CONTRACT.suite_command)
  work.commit()
  recordLesson(box, repo, EMPTY_BASKET_LESSON)
  faultLessonsNaming(box)

  const { sentBack } = work.stop(VERIFIED)
  assert.ok(sentBack, `a turn reporting the task verified without its checks is still sent back; the Stop hook logged: ${JSON.stringify(logged(box, 'check'))}`)
  assert.match(sentBack, /State: needs_review/)
  assert.match(sentBack, /"empty-basket" \(no agent has recorded a result for it\)/, `the check is still named, with what is missing: ${sentBack}`)
  assert.doesNotMatch(sentBack, /lesson-1/, 'with no lesson named, as none could be read')
  const entries = logged(box, 'check')
  assert.deepEqual(entries.map((entry) => entry.error), [LESSONS_FAULT], 'why the lessons were left out is in the error log')
  assert.equal(entries[0].note, 'a turn was sent back without naming its lessons', 'logged where the turn is judged, not as a crash of the Stop hook')
})
