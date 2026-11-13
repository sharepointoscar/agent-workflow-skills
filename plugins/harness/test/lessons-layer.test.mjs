/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * How to test, step 6 (negative): a lesson naming a layer that does not exist
 * is refused, and the refusal lists the valid layers. So is an artifact of a
 * kind its layer does not own, and one the plugin does not have: a lesson
 * points at an enforcing artifact that already exists, and is never a rule of
 * its own.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { ADD_ALL_LESSON, callLessons, readLessonsFile } from './helpers/lessons.mjs'

const LAYERS = ['harness: tools and permissions', 'harness: memory', 'loop: required check', 'graph: split or gate rule']

/** Record `lesson` and expect it refused: the text of the refusal. */
function refused(box, repo, lesson) {
  const answer = callLessons(box, repo, 'record', lesson)
  assert.equal(answer.held, null, 'a lesson the server would refuse is not put to a person')
  assert.equal(answer.isError, true, `refused: ${answer.text}`)
  assert.match(answer.text, /Nothing was recorded\./)
  assert.equal(readLessonsFile(box), null, 'and nothing is stored')
  return answer.text
}

test('a person can rely on a lesson naming a layer that does not exist being refused, with the valid layers listed', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  for (const lesson of [{ ...ADD_ALL_LESSON, layer: 'harness: hooks' }, { failure: ADD_ALL_LESSON.failure, class: ADD_ALL_LESSON.class, layer: 'docs: style guide', reproduction: ADD_ALL_LESSON.reproduction }]) {
    const said = refused(box, repo, lesson)
    assert.match(said, new RegExp(`"${lesson.layer}" is not a layer of the harness`))
    for (const layer of LAYERS) assert.ok(said.includes(`"${layer}"`), `the valid layer "${layer}" is listed: ${said}`)
  }
})

test('a person can rely on a lesson being refused when its artifact is not one its layer owns, or not one the plugin has', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')

  const misplaced = refused(box, repo, { ...ADD_ALL_LESSON, layer: 'loop: required check' })
  assert.match(misplaced, /The layer "loop: required check" owns acceptance checks \(`kind: "check"`\), and this artifact is a mechanical rule/)

  const unknownRule = refused(box, repo, { ...ADD_ALL_LESSON, artifact: { kind: 'rule', rule: 'no-force-push' } })
  assert.match(unknownRule, /"no-force-push" is not a mechanical rule of the harness/)
  assert.match(unknownRule, /`git-add-all`/, 'the rules there are are named')

  const noReproduction = refused(box, repo, { ...ADD_ALL_LESSON, artifact: { kind: 'rule', rule: 'uncommitted-files' }, reproduction: { message: 'All done.' } })
  assert.match(noReproduction, /`uncommitted-files` is checked against the files of a checkout, so no command or message reproduces it/)

  const unknownGate = refused(box, repo, { ...ADD_ALL_LESSON, layer: 'graph: split or gate rule', artifact: { kind: 'graph', label: 'docs', check: 'second-opinion' }, reproduction: { label: 'docs' } })
  assert.match(unknownGate, /The task graph has no such gate: a change labelled `docs` needs `verified`/)

  const noCheck = refused(box, repo, { ...ADD_ALL_LESSON, layer: 'loop: required check', artifact: { kind: 'check', check: 'empty-basket' }, reproduction: { message: 'Every agreed check passed.' } })
  assert.match(noCheck, /No check is declared for issue #15 in shop/)
})
