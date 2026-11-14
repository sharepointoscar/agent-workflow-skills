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
import { join } from 'node:path'
import { BUILDER, callGraph, node, readGraphFile, tryEdit, verified, worktree } from './helpers/graph.mjs'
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

test('a person is never asked to approve a reopen of a pass the task did not pass on, or a close of another graph: the server refuses each and names the one it would take', (t) => {
  const { box, repo, w13, commit } = passed(t)
  const elsewhere = box.git(repo, 'rev-parse', 'HEAD')
  assert.notEqual(elsewhere, commit, 'the commit of the checkout is not the one #13 passed on')

  for (const wrong of [elsewhere, commit.slice(0, 7)]) {
    const answer = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit: wrong })
    assert.equal(answer.held, null, `a reopen naming ${wrong} is not held for a person`)
    assert.equal(answer.isError, true, answer.text)
    assert.match(answer.text, new RegExp(`#13 · "The total is shown" was not reopened: \`commit\` names "${wrong}", and it passed on commit ${commit}\\.`))
    assert.match(answer.text, /Nothing was reopened\./)
  }
  const unnamed = callGraph(box, repo, 'reopen', { node: 13, reason: REASON })
  assert.equal(unnamed.held, null, 'a reopen naming no commit is not held for a person')
  assert.equal(unnamed.isError, true, unnamed.text)
  assert.match(unnamed.text, /The reopen tool needs `commit`/)

  const other = callGraph(box, repo, 'close', { graph: 'shop#7' })
  assert.equal(other.held, null, 'a close naming another graph is not held for a person')
  assert.equal(other.isError, true, other.text)
  assert.match(other.text, /The task graph of issue #6 in shop was not closed: `graph` names "shop#7", and this graph is filed under "shop#6"\./)
  assert.match(other.text, /Nothing was closed\./)
  const none = callGraph(box, repo, 'close', {})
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
