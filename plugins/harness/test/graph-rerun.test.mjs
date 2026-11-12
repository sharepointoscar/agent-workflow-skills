/**
 * #13 · [Task] The work has a recorded shape: passed tasks are frozen and
 * only failed tasks rerun — only a failed task runs again, with its
 * feedback, and a passed task keeps the commit it passed on.
 *
 * How to test, step 3: mark one task failed, then ask what runs next. Only
 * the failed task is listed, and the passed task's recorded commit is
 * unchanged.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { callGraph, canStart, node, readGraphFile, verified, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const SHAPE = [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })]
const FEEDBACK = 'The basket total is off by one'

test('a person can see that only the failed task runs next, with the feedback it failed with, while the passed task keeps the commit it passed on', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  const w13 = worktree(box, repo, 13)
  worktree(box, repo, 14)
  for (const issue of [13, 14]) assert.equal(callGraph(box, repo, 'start', { node: issue }).isError, false)
  const { commit } = verified(box, w13, 'total')
  assert.equal(callGraph(box, repo, 'pass', { node: 13 }).isError, false)
  const passedNode = readGraphFile(box, 'shop', '6').nodes[0]
  assert.equal(passedNode.runs[0].passes[0].commit, commit)

  const failed = callGraph(box, repo, 'fail', { node: 14, feedback: FEEDBACK })
  assert.equal(failed.isError, false, failed.text)
  assert.match(failed.text, /#14 · "The basket is shown" failed\./)

  const next = callGraph(box, repo, 'show')
  assert.deepEqual(canStart(next.text), [14], `only the failed task runs next:\n${next.text}`)
  assert.match(next.text, /#14 · "The basket is shown": failed/)
  assert.match(next.text, new RegExp(`feedback "${FEEDBACK}"`))
  assert.match(next.text, new RegExp(`#13 · "The total is shown": passed\\n  passed on commit ${commit.slice(0, 7)}`))
  assert.deepEqual(readGraphFile(box, 'shop', '6').nodes[0], passedNode, 'the passed task is as it passed')

  const again = callGraph(box, repo, 'start', { node: 13 })
  assert.equal(again.isError, true, 'a passed task is not run again')
  assert.match(again.text, /passed on commit [0-9a-f]{7}, so it does not run again/)

  const rerun = callGraph(box, repo, 'start', { node: 14 })
  assert.equal(rerun.isError, false, rerun.text)
  assert.match(rerun.text, new RegExp(`It runs again, with the feedback it failed with: "${FEEDBACK}"`))
  const stored = readGraphFile(box, 'shop', '6')
  assert.equal(stored.nodes[1].runs.length, 2, 'the rerun is a run of its own')
  assert.equal(stored.nodes[1].runs[0].failed.feedback, FEEDBACK, 'the failed run is kept')
  assert.equal(stored.nodes[1].runs[1].feedback, FEEDBACK, 'the rerun carries the feedback')
  assert.deepEqual(stored.nodes[0], passedNode, 'the passed task still keeps its recorded commit')
  assert.deepEqual(canStart(callGraph(box, repo, 'show').text), [], 'nothing else runs while #14 runs again')
})

test('a person can rely on fail meaning a run that failed: a passed task, a task that has not started and a fail with no feedback are each refused', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  verified(box, w13, 'total')
  assert.equal(callGraph(box, repo, 'pass', { node: 13 }).isError, false)
  const before = readGraphFile(box, 'shop', '6')

  const refusals = [
    [{ node: 13, feedback: FEEDBACK }, /#13 · "The total is shown" passed on commit [0-9a-f]{7}, so it cannot fail: only a person reopens it/],
    [{ node: 15, feedback: FEEDBACK }, /#15 · "The checkout is shown" has not started, so it cannot fail/],
    [{ node: 14 }, /The fail tool needs `feedback`/],
    [{ node: 14, feedback: '   ' }, /`feedback` is what the task is to do differently when it runs again/],
  ]
  for (const [args, said] of refusals) {
    const answer = callGraph(box, repo, 'fail', args)
    assert.equal(answer.isError, true, `${JSON.stringify(args)}: ${answer.text}`)
    assert.match(answer.text, said)
    assert.match(answer.text, /Nothing was recorded\./)
  }
  assert.deepEqual(readGraphFile(box, 'shop', '6').nodes, before.nodes, 'nothing was recorded')
})
