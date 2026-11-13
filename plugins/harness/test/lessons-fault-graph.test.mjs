/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * a lesson is recorded once and the system enforces it the next time, so a
 * task-graph refusal a lesson points at holds, with its reason and what to
 * do instead, whatever goes wrong in naming that lesson.
 *
 * A fault in naming the lessons behind a refusal of the task graph is caught
 * where the sentence is made (`lessonsSaid` in `lib/graph-tools.mjs`): the
 * sentence is left out, the reason goes to the error log under `graph`, and
 * the refusal stands. No input makes `lessonsForNaming` throw, so the fault
 * is put in by the test (`helpers/lessons-fault.mjs`).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUILDER, callGraph, node, verified, worktree } from './helpers/graph.mjs'
import { LESSONS_FAULT, faultLessonsNaming } from './helpers/lessons-fault.mjs'
import { recordLesson } from './helpers/lessons.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const SHAPE = [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })]

const SECURITY_LESSON = {
  failure: 'A change to the sign-in check passed with nobody but its builder having looked at it.',
  class: 'a trust-boundary change without a second opinion',
  layer: 'graph: split or gate rule',
  artifact: { kind: 'graph', label: 'security', check: 'second-opinion' },
  reproduction: { label: 'security' },
}

/** Two tasks whose files can be the same one, as `graph-running.test.mjs` declares them. */
const OVERLAPPING = [node(13, 'total', { files: ['src/**'] }), node(14, 'basket', { files: ['src/basket/**'] })]

const SPLIT_LESSON = {
  failure: 'Two agents edited the same file at once and one overwrote the other.',
  class: 'two tasks owning one file',
  layer: 'graph: split or gate rule',
  artifact: { kind: 'graph', rule: 'never-shared' },
  reproduction: { nodes: OVERLAPPING },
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

test('a person can rely on a task-graph refusal still holding when naming its lessons fails: a pass refused by a gate and a graph refused for two tasks owning one file say why and what to do, without the lessons, and the reason goes to the error log', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  recordLesson(box, repo, SECURITY_LESSON)
  assert.equal(callGraph(box, w13, 'label', { node: 13, label: 'security' }, { sessionId: BUILDER }).isError, false)
  verified(box, w13, 'total')
  const stall = box.repo('stall', 'feat/8-stall')
  recordLesson(box, stall, SPLIT_LESSON)
  faultLessonsNaming(box)

  const pass = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(pass.isError, true, pass.text)
  assert.match(pass.text, /cannot pass: its label security requires second-opinion/, `the pass is still refused by its gate: ${pass.text}`)
  assert.match(pass.text, /records one with the mcp__plugin_harness_graph__review tool\. Nothing was recorded\./, 'with what to do instead, and that nothing was recorded')
  assert.doesNotMatch(pass.text, /lesson-1/i, 'with no lesson named, as none could be read')

  const declared = callGraph(box, stall, 'declare', { nodes: OVERLAPPING })
  assert.equal(declared.isError, true, declared.text)
  assert.match(declared.text, /"src\/\*\*" of #13 and "src\/basket\/\*\*" of #14 can match the same file/, `the graph is still refused by its rule: ${declared.text}`)
  assert.match(declared.text, /Give each file to one task\. Nothing was declared\./, 'with what to do instead, and that nothing was declared')
  assert.doesNotMatch(declared.text, /lesson-2/i, 'with no lesson named, as none could be read')

  const entries = logged(box, 'graph')
  assert.deepEqual(entries.map((entry) => entry.error), [LESSONS_FAULT, LESSONS_FAULT], `why the lessons were left out is in the error log, once for each refusal: ${JSON.stringify(entries)}`)
  assert.ok(entries.every((entry) => entry.note === 'a refusal was made without naming its lessons'), 'logged where the sentence is made, not as a crash of the graph server')
})
