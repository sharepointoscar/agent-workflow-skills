/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * a lesson is recorded once and the system enforces it the next time, so a
 * banned command a lesson points at stays refused whatever goes wrong in
 * naming that lesson.
 *
 * The rules hook lets a command through when it breaks. So a fault in naming
 * the lessons behind a refusal must be caught where the refusal is written
 * (`lib/rules/verdict.mjs`): the lessons are left out, the reason goes to the
 * error log under `rules`, and the refusal stands. No input makes
 * `lessonsForNaming` throw, so the fault is put in by the test
 * (`helpers/lessons-fault.mjs`).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LESSONS_FAULT, faultLessonsNaming } from './helpers/lessons-fault.mjs'
import { ADD_ALL_LESSON, errorsOf, recordLesson, rulesHook } from './helpers/lessons.mjs'
import { sandbox } from './helpers/sandbox.mjs'

test('a person can rely on a banned command still being refused when naming its lessons fails: the refusal stands without them, and the reason goes to the error log', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  recordLesson(box, repo, ADD_ALL_LESSON)
  faultLessonsNaming(box)

  const refused = rulesHook(box, repo, 'git add -A')
  assert.ok(refused.denied, `the banned command is still refused; the rules hook logged: ${JSON.stringify(errorsOf(box, 'rules-tool'))}`)
  assert.match(refused.denied, /^Refused by the harness: this command was not run\./)
  assert.match(refused.denied, /Rule `git-add-all`/, 'by the rule the lesson points at')
  assert.doesNotMatch(refused.denied, /Lesson/, 'with no lesson named, as none could be read')
  assert.deepEqual(errorsOf(box, 'rules'), [LESSONS_FAULT], 'why the lessons were left out is in the error log, under the rules')
  assert.deepEqual(errorsOf(box, 'rules-tool'), [], 'and the rules hook itself did not break')
})
