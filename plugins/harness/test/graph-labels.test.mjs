/**
 * #13 · [Task] The work has a recorded shape: passed tasks are frozen and
 * only failed tasks rerun — code decides what a label unlocks: the agent
 * labels its change, and a table in the plugin, written before the run, says
 * which checks the task must show before it passes.
 *
 * How to test, step 4: label a change with a label that requires a second
 * opinion, then try to mark the node passed with tests only. The pass is
 * refused, naming the missing check.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Work } from './helpers/check.mjs'
import { BUILDER, REVIEWER, VERIFIER, built, callGraph, node, readGraphFile, verified, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const SHAPE = [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })]

/** The graph declared in `shop`, and #13 started in its own worktree. */
function started(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  return { box, repo, w13 }
}

test('a person can trust that a security change does not pass on tests alone: labelled security, a verified task is refused its pass until a second opinion is recorded, and the refusal names the missing check', (t) => {
  const { box, repo, w13 } = started(t)
  const labelled = callGraph(box, w13, 'label', { node: 13, label: 'security' }, { sessionId: BUILDER })
  assert.equal(labelled.isError, false, labelled.text)
  assert.match(labelled.text, /#13 · "The total is shown" is labelled security: it passes only once it shows verified and second-opinion/)
  const { verifier, builder } = verified(box, w13, 'total')

  const testsOnly = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(testsOnly.isError, true, testsOnly.text)
  assert.match(testsOnly.text, /#13 · "The total is shown" cannot pass: its label security requires second-opinion/)
  assert.match(testsOnly.text, /none is recorded/)
  assert.match(testsOnly.text, /Nothing was recorded\./)
  assert.deepEqual(readGraphFile(box, 'shop', '6').nodes[0].runs[0].passes, [])

  const refused = [
    [{ sessionId: BUILDER }, builder.lastCall, /built the work of issue #13/],
    [{ sessionId: VERIFIER }, verifier.lastCall, /verified the check of issue #13/],
    [{ sessionId: REVIEWER }, builder.lastCall, /is not a tool call of this agent that ran and came back/],
  ]
  for (const [who, evidence, said] of refused) {
    const answer = callGraph(box, w13, 'review', { node: 13, result: 'pass', evidence }, who)
    assert.equal(answer.isError, true, answer.text)
    assert.match(answer.text, said)
  }

  const reviewer = new Work(box, w13, { sessionId: REVIEWER, branch: 'wt/13-work', prompt: 'give a second opinion' })
  reviewer.run('node --test test/total.test.mjs', { result: 'ok' })
  const reviewed = callGraph(box, w13, 'review', { node: 13, result: 'pass', evidence: reviewer.lastCall, note: 'Read the diff and ran the test' }, { sessionId: REVIEWER })
  assert.equal(reviewed.isError, false, reviewed.text)
  assert.match(reviewed.text, /second opinion on #13 · "The total is shown" recorded as pass on commit [0-9a-f]{7}/)

  const passed = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(passed.isError, false, passed.text)
  const recorded = readGraphFile(box, 'shop', '6').nodes[0].runs[0].passes[0]
  assert.equal(recorded.label, 'security')
  assert.deepEqual(recorded.checks, ['verified', 'second-opinion'], 'the pass records the checks its label required')
})

test('a person can rely on a label only ever asking for more: a label that requires less, a label the plugin does not know, and a new label on a passed task are each refused', (t) => {
  const { box, repo, w13 } = started(t)
  assert.equal(callGraph(box, w13, 'label', { node: 13, label: 'data' }, { sessionId: BUILDER }).isError, false)
  const less = callGraph(box, w13, 'label', { node: 13, label: 'code' }, { sessionId: BUILDER })
  assert.equal(less.isError, true, less.text)
  assert.match(less.text, /a label is only made stricter/)
  const unknown = callGraph(box, w13, 'label', { node: 13, label: 'trivial' }, { sessionId: BUILDER })
  assert.equal(unknown.isError, true, unknown.text)
  assert.match(unknown.text, /"trivial" is not a label the harness knows/)
  assert.equal(readGraphFile(box, 'shop', '6').nodes[0].label, 'data')
  assert.deepEqual(readGraphFile(box, 'shop', '6').nodes[0].labels.map((each) => each.label), ['code', 'data'], 'every label it was given is kept')

  const w14 = worktree(box, repo, 14)
  assert.equal(callGraph(box, repo, 'start', { node: 14 }).isError, false)
  verified(box, w14, 'basket')
  assert.equal(callGraph(box, repo, 'pass', { node: 14 }).isError, false, 'a task labelled code passes on its verified check alone')
  const late = callGraph(box, w14, 'label', { node: 14, label: 'security' }, { sessionId: BUILDER })
  assert.equal(late.isError, true, late.text)
  assert.match(late.text, /#14 · "The basket is shown" passed on commit [0-9a-f]{7}, so its label stays as it passed/)
})

test('a person can trust that tests alone are not a verified check: a task whose builder is done and that no other agent verified is refused its pass', (t) => {
  const { box, repo, w13 } = started(t)
  built(box, w13, 'total')
  const early = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(early.isError, true, early.text)
  assert.match(early.text, /the check of issue #13 is needs_review, not verified/)
})
