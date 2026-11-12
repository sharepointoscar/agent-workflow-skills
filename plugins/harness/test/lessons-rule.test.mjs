/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * How to test, step 1: record a lesson for a banned command with a hook rule
 * as its artifact, then attempt the command. It is refused, and the refusal
 * names the lesson.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { ADD_ALL_LESSON, errorsOf, recordLesson, rulesHook } from './helpers/lessons.mjs'

test('a person who recorded a lesson against a banned command has the command refused, and the refusal names the lesson', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')

  const recorded = recordLesson(box, repo, ADD_ALL_LESSON)
  assert.equal(recorded.held, null, 'a lesson whose reproduction its constraint stops is not put to a person')
  assert.match(recorded.text, /^Lesson `lesson-1` recorded/)
  assert.match(recorded.text, /stopped/, 'the answer says the reproduction is stopped')

  const refused = rulesHook(box, repo, 'git add -A')
  assert.ok(refused.denied, 'the banned command is refused')
  assert.match(refused.denied, /Rule `git-add-all`/, 'by the rule the lesson points at')
  assert.match(refused.denied, /Lesson `lesson-1`/, 'and the refusal names the lesson')
  assert.ok(refused.denied.includes(ADD_ALL_LESSON.failure), `with its failure, word for word: ${refused.denied}`)

  const other = rulesHook(box, repo, 'gh pr merge 5 --squash')
  assert.ok(other.denied, 'a rule no lesson points at still refuses')
  assert.doesNotMatch(other.denied, /Lesson/, 'and names no lesson')
  assert.deepEqual(errorsOf(box, 'rules-tool'), [])
})
