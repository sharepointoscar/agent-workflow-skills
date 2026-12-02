/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * How to test, step 3: record a lesson with no enforcing artifact. It is
 * stored as guidance only and shown in the unenforced list. Only a person
 * accepts a lesson as guidance only: the call is held at their approval
 * prompt, and whether they approved it is read from the transcript every
 * time, never stored.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { DECIDED } from './helpers/check.mjs'
import { callLessons, listLessons, readLessonsFile } from './helpers/lessons.mjs'

const WRONG_PLACE_LESSON = {
  failure: 'The brief named the wrong worktree, and the agent edited the main checkout.',
  class: 'a brief that names the wrong place',
  layer: 'loop: required check',
  reproduction: { message: 'Built it in the main checkout.' },
}

test('a person who records a lesson with no enforcing artifact accepts it as guidance only at the approval prompt, and it is shown in the unenforced list; with nobody there it is not stored', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')

  const absent = callLessons(box, repo, 'record', WRONG_PLACE_LESSON, { person: 'absent' })
  assert.ok(absent.held, 'a lesson with no artifact is held for a person')
  assert.match(absent.held, /guidance only/)
  assert.ok(absent.held.includes(WRONG_PLACE_LESSON.failure), 'the person is shown the lesson')
  assert.match(absent.held, /nothing stops/i, 'and told that nothing will stop the failure')
  assert.equal(readLessonsFile(box), null, 'with nobody there to approve it, nothing is stored')

  const approved = callLessons(box, repo, 'record', WRONG_PLACE_LESSON)
  assert.ok(approved.held)
  assert.equal(approved.isError, false, approved.text)
  assert.match(approved.text, /^Lesson `lesson-1` recorded as guidance only/)

  const listed = listLessons(box, repo)
  const unenforced = listed.slice(listed.indexOf('Unenforced'))
  assert.notEqual(listed.indexOf('Unenforced'), -1, `the list has an unenforced part: ${listed}`)
  assert.match(unenforced, /lesson-1/)
  assert.match(unenforced, /accepted as guidance only by a person at the approval prompt/)
  assert.match(listed, /Enforced: none/, 'and it is not listed as enforced')
})

test('a person can rely on no agent accepting a lesson as guidance only: a call that was not held is refused, and one a person did not approve is listed as not accepted', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')

  const unheld = callLessons(box, repo, 'record', WRONG_PLACE_LESSON, { hook: false })
  assert.equal(unheld.isError, true, 'with the hooks off the call is refused')
  assert.equal(readLessonsFile(box), null, 'and nothing is stored')

  const byMode = callLessons(box, repo, 'record', WRONG_PLACE_LESSON, { decided: DECIDED.MODE })
  assert.equal(byMode.isError, false, byMode.text)
  const listed = listLessons(box, repo)
  assert.match(listed, /lesson-1/)
  assert.match(listed, /not accepted as guidance only: the transcript records the tool call \S+ as let through by the settings \(the permission mode\)/, `a call let through by the permission mode accepts nothing: ${listed}`)
})
