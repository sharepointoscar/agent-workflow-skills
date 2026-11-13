/**
 * #15 · [Task] Each lesson becomes a constraint on the layer that owns it —
 * when something goes wrong, a person records the lesson once, and the
 * system turns it into a constraint on the layer that owns it, so the same
 * class of failure is stopped by the system next time.
 *
 * Ruling 1: a refusal by the task graph names the lesson behind it, as a
 * refusal by a rule or a check does, so the agent reads which failure the
 * graph is there to stop. Only the lesson's own gate or rule is named: a
 * lesson about the gate of another label is not.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { BUILDER, built, callGraph, node, verified, worktree } from './helpers/graph.mjs'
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

const DATA_LESSON = {
  failure: 'A schema change passed with no second opinion.',
  class: 'a schema change without a second opinion',
  layer: 'graph: split or gate rule',
  artifact: { kind: 'graph', label: 'data', check: 'second-opinion' },
  reproduction: { label: 'data' },
}

const VERIFIED_LESSON = {
  failure: 'A task passed on its builder saying the tests were green.',
  class: 'a pass on the builder’s word',
  layer: 'graph: split or gate rule',
  artifact: { kind: 'graph', label: 'code', check: 'verified' },
  reproduction: { label: 'code' },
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

/** The graph declared in `shop`, and #13 started in its own worktree. */
function started(box) {
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  return { repo, w13 }
}

test("a person can rely on a security change refused its pass for want of a second opinion naming the lesson behind that gate, and not a lesson about another label's gate", (t) => {
  const box = sandbox(t)
  const { repo, w13 } = started(box)
  recordLesson(box, repo, SECURITY_LESSON)
  recordLesson(box, repo, DATA_LESSON)
  assert.equal(callGraph(box, w13, 'label', { node: 13, label: 'security' }, { sessionId: BUILDER }).isError, false)
  verified(box, w13, 'total')

  const refused = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(refused.isError, true, refused.text)
  assert.match(refused.text, /cannot pass: its label security requires second-opinion/)
  assert.ok(refused.text.includes(`Lesson \`lesson-1\` requires it: "${SECURITY_LESSON.failure}"`), `the refusal names the lesson behind the gate: ${refused.text}`)
  assert.doesNotMatch(refused.text, /lesson-2/, 'a lesson about the gate of the data label is not named')
  assert.match(refused.text, /Nothing was recorded\./)
})

test('a person can rely on a task refused its pass because its check is not verified naming the lesson behind the verified gate of its label', (t) => {
  const box = sandbox(t)
  const { repo, w13 } = started(box)
  recordLesson(box, repo, VERIFIED_LESSON)
  built(box, w13, 'total')

  const refused = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(refused.isError, true, refused.text)
  assert.match(refused.text, /the check of issue #13 is needs_review, not verified/)
  assert.ok(refused.text.includes(`Lesson \`lesson-1\` requires it: "${VERIFIED_LESSON.failure}"`), `the refusal names the lesson behind the gate: ${refused.text}`)
})

test('a person can rely on a graph refused because two of its tasks can own the same file naming the lesson behind that rule', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  recordLesson(box, repo, SPLIT_LESSON)

  const refused = callGraph(box, repo, 'declare', { nodes: OVERLAPPING })
  assert.equal(refused.isError, true, refused.text)
  assert.match(refused.text, /"src\/\*\*" of #13 and "src\/basket\/\*\*" of #14 can match the same file/)
  assert.ok(refused.text.includes(`Lesson \`lesson-1\` requires it: "${SPLIT_LESSON.failure}"`), `the refusal names the lesson behind the rule: ${refused.text}`)
  assert.match(refused.text, /Nothing was declared\./)

  const other = callGraph(box, repo, 'declare', { nodes: [node(13, 'total', { depends_on: [99] })] })
  assert.equal(other.isError, true, other.text)
  assert.doesNotMatch(other.text, /lesson-1/, 'a graph refused for another reason does not name the lesson')
})

test('a person can rely on a task kept from starting because a running task of another graph owns one of its files naming the lesson behind that rule', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  recordLesson(box, repo, SPLIT_LESSON)
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)

  const other = join(box.root, 'shop-7')
  box.git(repo, 'worktree', 'add', '-q', '-b', 'feat/7-refunds', other)
  assert.equal(callGraph(box, other, 'declare', { nodes: [node(21, 'refund', { files: ['src/total/refund.mjs', 'src/refund/**'] }), node(22, 'receipt')] }).isError, false)
  const blocked = callGraph(box, other, 'start', { node: 21 })
  assert.equal(blocked.isError, true, blocked.text)
  assert.match(blocked.text, /cannot start: "src\/total\/refund\.mjs" of #21 and "src\/total\/\*\*" of #13/)
  assert.ok(blocked.text.includes(`Lesson \`lesson-1\` requires it: "${SPLIT_LESSON.failure}"`), `the refusal names the lesson behind the rule: ${blocked.text}`)
  assert.match(blocked.text, /Nothing was started\./)
})
