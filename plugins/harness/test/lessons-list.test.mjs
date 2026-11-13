/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * How to test, step 4: list the lessons. Each row shows the failure class,
 * the owning layer, the artifact, and whether its reproduction is stopped.
 * Whether it is stopped is worked out each time the lessons are listed, from
 * the artifact as it is then, and never stored.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers/sandbox.mjs'
import { ADD_ALL_LESSON, callLessons, listLessons, recordLesson } from './helpers/lessons.mjs'
import { writeRootFile } from './root-owned.mjs'

/** The row of the lesson `id` in what `list` shows: from its first line to the next row or part. */
function rowOf(listed, id) {
  const start = listed.indexOf(`- \`${id}\``)
  assert.notEqual(start, -1, `${id} is listed: ${listed}`)
  const rest = listed.slice(start + 1)
  const end = [rest.indexOf('\n- '), rest.indexOf('\n\n')].filter((at) => at !== -1)
  return listed.slice(start, end.length ? start + 1 + Math.min(...end) : undefined)
}

/** The part of the list under `heading`, up to the next part. */
function partOf(listed, heading) {
  const start = listed.indexOf(`\n${heading}:`)
  assert.notEqual(start, -1, `the list has a part "${heading}": ${listed}`)
  const next = listed.slice(start + 1).search(/\n\n[A-Z]/)
  return listed.slice(start + 1, next === -1 ? undefined : start + 1 + next)
}

test('a person who lists the lessons sees for each one its failure class, its owning layer, its artifact and whether its reproduction is stopped', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  recordLesson(box, repo, ADD_ALL_LESSON)
  recordLesson(box, repo, {
    failure: 'A status update named issues by their numbers alone, and nobody could tell which work was meant.',
    class: 'an issue named by its number alone',
    layer: 'harness: tools and permissions',
    artifact: { kind: 'rule', rule: 'bare-issue-number' },
    reproduction: { message: 'Fixed #12 and moved on to the next one.' },
  })
  recordLesson(box, repo, {
    failure: 'A change to the sign-in check passed with nobody but its builder having looked at it.',
    class: 'a trust-boundary change without a second opinion',
    layer: 'graph: split or gate rule',
    artifact: { kind: 'graph', label: 'security', check: 'second-opinion' },
    reproduction: { label: 'security' },
  })
  const guidance = callLessons(box, repo, 'record', { failure: 'The agent guessed a value a command could have read.', class: 'a guessed value', layer: 'harness: memory', reproduction: { message: 'The id is probably 42.' } })
  assert.equal(guidance.isError, false, guidance.text)

  const listed = listLessons(box, repo)
  assert.match(listed, /^4 lessons recorded: 3 enforced, 0 not stopped now, 0 awaiting baseline, 1 unenforced \(guidance only\)\./)

  const enforced = partOf(listed, 'Enforced')
  const rule = rowOf(enforced, 'lesson-1')
  assert.ok(rule.includes(ADD_ALL_LESSON.failure))
  assert.match(rule, /Class: staging files nobody named/)
  assert.match(rule, /Layer: harness: tools and permissions/)
  assert.match(rule, /Artifact: the mechanical rule `git-add-all`/)
  assert.match(rule, /Reproduction: the command `git add \.`: stopped, the rule `git-add-all` refuses it/)

  const message = rowOf(enforced, 'lesson-2')
  assert.match(message, /Artifact: the mechanical rule `bare-issue-number`/)
  assert.match(message, /Reproduction: a turn that ends with "Fixed #12 and moved on to the next one\.": stopped, the rule `bare-issue-number` sends it back/)

  const graph = rowOf(enforced, 'lesson-3')
  assert.match(graph, /Layer: graph: split or gate rule/)
  assert.match(graph, /Artifact: the task-graph gate rule that a change labelled `security` needs `second-opinion` before its task passes/)
  assert.match(graph, /Reproduction: a task labelled `security` passing without `second-opinion`: stopped/)

  const unenforced = rowOf(partOf(listed, 'Unenforced, guidance only'), 'lesson-4')
  assert.match(unenforced, /Layer: harness: memory/)
  assert.match(unenforced, /Artifact: none/)
  assert.match(unenforced, /Reproduction: a turn that ends with "The id is probably 42\.": not run, as there is no artifact to stop it/)
})

test('a person sees a lesson as no longer stopped once its rule is set to warn in the root-owned file: whether a reproduction is stopped is worked out each time the lessons are listed', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/15-lessons')
  recordLesson(box, repo, ADD_ALL_LESSON)
  assert.match(rowOf(partOf(listLessons(box, repo), 'Enforced'), 'lesson-1'), /stopped, the rule `git-add-all` refuses it/)

  writeRootFile(box, { rules: { 'git-add-all': 'warn' } })
  const listed = listLessons(box, repo)
  assert.match(listed, /^1 lesson recorded: 0 enforced, 1 not stopped now, 0 awaiting baseline, 0 unenforced \(guidance only\)\./)
  const row = rowOf(partOf(listed, 'Not stopped now'), 'lesson-1')
  assert.match(row, /Reproduction: the command `git add \.`: not stopped, the rule `git-add-all` is set to warn, so the command runs/)
})
