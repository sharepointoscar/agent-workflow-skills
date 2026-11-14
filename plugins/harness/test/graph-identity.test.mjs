/**
 * #21 · [Task] A person's approval counts only for the pass or the graph
 * they approved — an approval to reopen counts only for the one pass they
 * saw, and an approval to close only for the one graph declaration they saw.
 * A copy of either counts for nothing.
 *
 * A task can pass again on the commit it passed on before, and a body of work
 * can have a second graph filed under the same name, so a commit and a name
 * are not enough. A reopen also names its pass by its number, counted over
 * all the task's runs, and a close the revision its graph was declared at.
 * The server refuses any other, and a reopen or a close counts only when the
 * call a person approved, read from the transcript, names that very pass or
 * that very declaration.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { BUILDER, GRAPH_PREFIX, callGraph, node, readGraphFile, tryEdit, verified, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const REASON = 'The total must round to whole cents'

/** The graph of issue #6 declared in `shop` with the one task #13, started, verified and passed in its own worktree. */
function passed(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  const { commit } = verified(box, w13, 'total')
  assert.equal(callGraph(box, repo, 'pass', { node: 13 }).isError, false)
  return { box, repo, w13, commit }
}

const editIn = (box, dir, name) => tryEdit(box, { sessionId: BUILDER, cwd: dir, tool: 'Edit', path: join(dir, `src/${name}/index.mjs`) })

test('a person is never asked to approve a reopen of another pass of the task on the commit it passed on, or a close of another declaration of the graph: the server refuses each and names the one it would take', (t) => {
  const { box, repo, w13, commit } = passed(t)

  for (const [wrong, said] of [[2, '2'], [0, '0'], ['1', '"1"']]) {
    const answer = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, pass: wrong })
    assert.equal(answer.held, null, `a reopen naming pass ${JSON.stringify(wrong)} is not held for a person`)
    assert.equal(answer.isError, true, answer.text)
    assert.ok(answer.text.includes(`#13 · "The total is shown" was not reopened: \`pass\` names ${said}, and the pass that stands for it, on commit ${commit.slice(0, 7)}, is pass 1. A reopen names the number of the pass it reopens, as the ${GRAPH_PREFIX}show tool names it.`), answer.text)
    assert.match(answer.text, /Nothing was reopened\./)
  }
  const unnamed = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit })
  assert.equal(unnamed.held, null, 'a reopen naming no pass is not held for a person')
  assert.equal(unnamed.isError, true, unnamed.text)
  assert.match(unnamed.text, /The reopen tool needs `pass`/)
  assert.equal(readGraphFile(box, 'shop', '6').nodes[0].runs[0].reopens.length, 0, 'a refused reopen records nothing')
  assert.ok(editIn(box, w13, 'total').denied, 'its files stay frozen')

  for (const [wrong, said] of [[2, '2'], ['1', '"1"']]) {
    const answer = callGraph(box, repo, 'close', { graph: 'shop#6', revision: wrong })
    assert.equal(answer.held, null, `a close naming revision ${JSON.stringify(wrong)} is not held for a person`)
    assert.equal(answer.isError, true, answer.text)
    assert.ok(answer.text.includes(`The task graph of issue #6 in shop was not closed: \`revision\` names ${said}, and this graph was declared at revision 1. A close names the revision its graph was declared at, as the first line of the ${GRAPH_PREFIX}show tool names it. Nothing was closed.`), answer.text)
  }
  const none = callGraph(box, repo, 'close', { graph: 'shop#6' })
  assert.equal(none.held, null, 'a close naming no revision is not held for a person')
  assert.equal(none.isError, true, none.text)
  assert.match(none.text, /The close tool needs `revision`/)
  assert.equal(readGraphFile(box, 'shop', '6').closes.length, 0, 'a refused close records nothing')
  assert.ok(editIn(box, w13, 'total').denied, 'a refused close ends no freeze')

  // Closed, and declared again: the new graph is a declaration of its own, and the revision of the one before is refused.
  assert.equal(callGraph(box, repo, 'close', { graph: 'shop#6', revision: 1 }).isError, false)
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(14, 'basket')] }).isError, false)
  const second = readGraphFile(box, 'shop', '6')
  assert.equal(second.earlier.length, 1, 'the closed graph is kept beside the new one')
  const at = second.declared.revision
  assert.ok(Number.isInteger(at) && at > 1, `the new graph is declared at a revision of its own: ${at}`)
  assert.match(callGraph(box, repo, 'show', {}).text, new RegExp(`^Task graph of issue #6 in shop: 1 task, declared \\S+ at revision ${at}, filed under "shop#6"\\.`))
  const stale = callGraph(box, repo, 'close', { graph: 'shop#6', revision: 1 })
  assert.equal(stale.held, null, 'a close naming the revision of the graph before is not held for a person')
  assert.equal(stale.isError, true, stale.text)
  assert.ok(stale.text.includes(`\`revision\` names 1, and this graph was declared at revision ${at}.`), stale.text)
  assert.equal(readGraphFile(box, 'shop', '6').closes.length, 0, 'the new graph records no close')
})
