/**
 * #21 · [Task] A person's approval counts only for the pass or the graph
 * they approved — an approval to reopen a task counts only for the pass they
 * saw, and an approval to close a graph counts only for that graph. A copied
 * approval counts for nothing.
 *
 * A reopen names the commit the task passed on, and a close names the body
 * of work the graph is filed under. The server refuses any other, so a
 * person is never asked about one, and a reopen or a close counts only when
 * the call a person approved names that pass, or that graph. Both are read
 * from the transcript every time; nothing is stored as approved.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BUILDER, callGraph, graphFile, node, readGraphFile, reVerify, tryEdit, verified, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const SHAPE = [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })]
const REASON = 'The total must round to whole cents'

/** The graph of issue #6 declared in `shop`, #13 started, verified and passed in its own worktree. */
function passed(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  const { commit } = verified(box, w13, 'total')
  assert.equal(callGraph(box, repo, 'pass', { node: 13 }).isError, false)
  return { box, repo, w13, commit }
}

const editTotal = (box, w13) => tryEdit(box, { sessionId: BUILDER, cwd: w13, tool: 'Edit', path: join(w13, 'src/total/index.mjs') })

/** A person changes or adds `file` in `dir` with an editor, outside any agent: no hook sees it. */
function personWrites(dir, file, text) {
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  writeFileSync(join(dir, file), text)
}

/** A script that writes the graph of `task` in `repo` as `change` leaves it, past the hook. */
function scriptWrites(box, repo, task, change) {
  const graph = readGraphFile(box, repo, task)
  change(graph)
  writeFileSync(graphFile(box, repo, task), JSON.stringify(graph, null, 2))
}

test('a person is never asked to approve a reopen of a pass the task did not pass on, or a close of another graph: the server refuses each and names the one it would take', (t) => {
  const { box, repo, w13, commit } = passed(t)
  const elsewhere = box.git(repo, 'rev-parse', 'HEAD')
  assert.notEqual(elsewhere, commit, 'the commit of the checkout is not the one #13 passed on')

  for (const wrong of [elsewhere, commit.slice(0, 7)]) {
    const answer = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit: wrong, pass: 1, graph: 'shop#6', revision: 1 })
    assert.equal(answer.held, null, `a reopen naming ${wrong} is not held for a person`)
    assert.equal(answer.isError, true, answer.text)
    assert.match(answer.text, new RegExp(`#13 · "The total is shown" was not reopened: \`commit\` names "${wrong}", and it passed on commit ${commit}\\.`))
    assert.match(answer.text, /Nothing was reopened\./)
  }
  const unnamed = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, pass: 1, graph: 'shop#6', revision: 1 })
  assert.equal(unnamed.held, null, 'a reopen naming no commit is not held for a person')
  assert.equal(unnamed.isError, true, unnamed.text)
  assert.match(unnamed.text, /The reopen tool needs `commit`/)

  const other = callGraph(box, repo, 'close', { graph: 'shop#7', revision: 1 })
  assert.equal(other.held, null, 'a close naming another graph is not held for a person')
  assert.equal(other.isError, true, other.text)
  assert.match(other.text, /The task graph of issue #6 in shop was not closed: `graph` names "shop#7", and this graph is filed under "shop#6"\./)
  assert.match(other.text, /Nothing was closed\./)
  const none = callGraph(box, repo, 'close', { revision: 1 })
  assert.equal(none.held, null, 'a close naming no graph is not held for a person')
  assert.equal(none.isError, true, none.text)
  assert.match(none.text, /The close tool needs `graph`/)

  const shown = callGraph(box, repo, 'show', {}).text
  assert.match(shown, /^Task graph of issue #6 in shop: 3 tasks, declared .+, filed under "shop#6"\./, 'the graph is open, and show names it as the close tool takes it')
  assert.match(shown, new RegExp(`#13 · "The total is shown": passed\\n  passed on commit ${commit},`), 'show names the commit #13 passed on in full, as the reopen tool takes it')
  assert.doesNotMatch(shown, /a reopen was recorded|Not closed/, 'a refused call records nothing')
  assert.equal(readGraphFile(box, 'shop', '6').nodes[0].runs[0].reopens.length, 0)
  assert.ok(editTotal(box, w13).denied, 'its files stay frozen')
})

test('a person can trust that approving a reopen reopens the pass they saw alone: the approved reopen of a task\'s first pass, copied by a script onto its second pass, leaves it passed and frozen, and show says why', (t) => {
  const { box, repo, w13, commit: first } = passed(t)
  const reopened = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit: first, pass: 1, graph: 'shop#6', revision: 1 })
  assert.equal(reopened.isError, false, reopened.text)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false, 'the reopened task runs again')
  personWrites(w13, 'src/total/index.mjs', 'export const total = (cents) => Math.round(cents)\n')
  box.git(w13, 'add', 'src/total/index.mjs')
  box.git(w13, 'commit', '-q', '-m', 'the total rounds to whole cents')
  const second = box.git(w13, 'rev-parse', 'HEAD')
  reVerify(box, w13, 'total')
  const again = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(again.isError, false, again.text)
  const runs = readGraphFile(box, 'shop', '6').nodes[0].runs
  assert.equal(runs.length, 2, 'its second run is a run of its own')
  assert.equal(runs[1].passes[0].commit, second, 'its second run passed on the new commit')
  assert.equal(runs[0].reopens[0].commit, first)
  assert.ok(editTotal(box, w13).denied, 'its second pass freezes it')

  // The stamp as it was approved, then with the commit of the second pass written on it: the record is not what is trusted.
  const stamp = runs[0].reopens[0]
  for (const copy of [stamp, { ...stamp, commit: second }]) {
    scriptWrites(box, 'shop', '6', (graph) => {
      graph.nodes[0].runs[1].reopens = [copy]
    })
    const shown = callGraph(box, repo, 'show', {}).text
    assert.match(shown, /#13 · "The total is shown": passed\n/, shown)
    assert.match(shown, new RegExp(`a reopen was recorded at ${stamp.at}, and it does not count: the tool call ${reopened.toolUseId} a person approved reopened its pass on commit ${first.slice(0, 7)}, not the pass on commit ${second.slice(0, 7)} that stands for it now`))
    assert.ok(editTotal(box, w13).denied, 'a reopen approved for its first pass does not reopen its second')
    const start = callGraph(box, repo, 'start', { node: 13 })
    assert.equal(start.isError, true, start.text)
    assert.match(start.text, new RegExp(`passed on commit ${second.slice(0, 7)}, so it does not run again`))
  }
})

test('a person can trust that approving a close closes the graph they saw alone: the approved close of one body of work, copied by a script onto another graph, leaves that graph open, its passed task frozen, and show says why', (t) => {
  const { box, repo } = passed(t)
  const coupons = worktree(box, repo, 7, 'coupons')
  assert.equal(callGraph(box, coupons, 'declare', { nodes: [node(23, 'coupon')] }).isError, false)
  const w23 = worktree(box, repo, 23)
  assert.equal(callGraph(box, coupons, 'start', { node: 23 }).isError, false)
  verified(box, w23, 'coupon')
  assert.equal(callGraph(box, coupons, 'pass', { node: 23 }).isError, false)
  const editCoupon = () => tryEdit(box, { sessionId: BUILDER, cwd: w23, tool: 'Edit', path: join(w23, 'src/coupon/index.mjs') })
  assert.ok(editCoupon().denied, 'the passed task of the second graph is frozen')
  assert.match(callGraph(box, coupons, 'show', {}).text, /^Task graph of issue #7 in shop: 1 task, declared .+, filed under "shop#7"\./)

  const closed = callGraph(box, repo, 'close', { graph: 'shop#6', revision: 1 })
  assert.equal(closed.isError, false, closed.text)
  assert.match(closed.held, /filed under "shop#6"/)
  const stamp = readGraphFile(box, 'shop', '6').closed
  assert.equal(stamp.graph, 'shop#6')

  // The stamp as it was approved, then with the other graph's name written on it: the record is not what is trusted.
  for (const copy of [stamp, { ...stamp, graph: 'shop#7' }]) {
    scriptWrites(box, 'shop', '7', (graph) => {
      graph.closed = copy
      graph.closes = [copy]
    })
    const shown = callGraph(box, coupons, 'show', {}).text
    assert.match(shown, /^Task graph of issue #7 in shop: 1 task/, `the graph is still open:\n${shown}`)
    assert.match(shown, new RegExp(`Not closed: a close was recorded at ${stamp.at}, and it does not count: the tool call ${closed.toolUseId} a person approved closed the graph filed under "shop#6", not the one filed under "shop#7"\\.`))
    assert.match(shown, /#23 · "The coupon is shown": passed/)
    assert.ok(editCoupon().denied, 'a close approved for another graph does not end this one\'s freeze')
  }

  const redeclared = callGraph(box, coupons, 'declare', { nodes: [node(23, 'coupon')] })
  assert.equal(redeclared.isError, false, redeclared.text)
  const kept = readGraphFile(box, 'shop', '7')
  assert.equal(kept.earlier.length, 0, 'no new graph replaces the open one')
  assert.equal(kept.nodes[0].runs.length, 1, 'the pass of #23 stays in the graph that is open')
})
