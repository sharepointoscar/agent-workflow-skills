/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * How to test, step 5 (negative): a lesson whose reproduction still succeeds
 * with the constraint in place is not accepted, and the answer says the
 * failure still reproduces. The reproduction is run against the real
 * enforcer, as it would meet it: the rule's own check and its mode, the
 * check of the task as a person agreed it, the task graph's own table.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { CONTRACT, callCheck } from './helpers/check.mjs'
import { ADD_ALL_LESSON, callLessons, readLessonsFile } from './helpers/lessons.mjs'
import { writeRootFile } from './root-owned.mjs'

/** Record `lesson` and expect it refused as still reproducing: the text of the refusal. */
function stillReproduces(box, repo, lesson) {
  const answer = callLessons(box, repo, 'record', lesson)
  assert.equal(answer.held, null, 'a lesson with an artifact is never put to a person')
  assert.equal(answer.isError, true, `the lesson is not accepted: ${answer.text}`)
  assert.match(answer.text, /^Not accepted: the failure still reproduces with the constraint in place/)
  assert.match(answer.text, /Nothing was recorded\./)
  assert.equal(readLessonsFile(box), null, 'and nothing is stored')
  return answer.text
}

test('a person can rely on a lesson whose reproduction still succeeds not being accepted: the answer says the failure still reproduces, and nothing is stored', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  const said = stillReproduces(box, repo, { ...ADD_ALL_LESSON, reproduction: { command: 'git add src/total.mjs' } })
  assert.match(said, /the rule `git-add-all` finds nothing wrong with the command `git add src\/total\.mjs`/)
})

test('a person can rely on a lesson not being accepted while its rule only warns: the reproduction runs, so the failure still reproduces', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  writeRootFile(box, { rules: { 'git-add-all': 'warn' } })
  const said = stillReproduces(box, repo, ADD_ALL_LESSON)
  assert.match(said, /the rule `git-add-all` is set to warn, so the command runs/)
})

test('a person can rely on a lesson not being accepted against a check no person agreed to: a proposal stops no pass', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/14-proof')
  callCheck(box, repo, 'declare', CONTRACT)
  const said = stillReproduces(box, repo, {
    failure: 'A task was reported verified while nobody had opened the empty basket.',
    class: 'a pass reported without its acceptance check',
    layer: 'loop: required check',
    artifact: { kind: 'check', check: 'empty-basket' },
    reproduction: { message: 'Every agreed check passed. The task is verified.' },
  })
  assert.match(said, /the check of issue #14 in shop is not agreed/)
})

test('a person can rely on a lesson not being accepted when its task-graph gate is not met by the label the failure came with', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  const said = stillReproduces(box, repo, {
    failure: 'A schema change was labelled code, so it passed with no second opinion.',
    class: 'a change labelled for less than it reaches',
    layer: 'graph: split or gate rule',
    artifact: { kind: 'graph', label: 'data', check: 'second-opinion' },
    reproduction: { label: 'code' },
  })
  assert.match(said, /a task labelled `code` needs only `verified`/)
})
