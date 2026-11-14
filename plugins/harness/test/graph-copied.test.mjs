/**
 * #21 · [Task] A person's approval counts only for the pass or the graph
 * they approved — a copied approval counts for nothing.
 *
 * Copies the tests of the builder do not make: a close approved in one
 * repository, copied onto a graph of another repository filed under the same
 * issue number; and a reopen approved for a task's first pass, with its
 * second pass moved by a script into the run that holds the approval. A
 * script writes the graph file past every hook, so the record is not what is
 * trusted: the call a person approved, read from the transcript, is.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUILDER, callGraph, graphFile, node, readGraphFile, tryEdit, verified, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'

/** The graph of `repo`'s branch with the one task `issue`, called `name`, passed in its own worktree. */
function passedIn(box, repo, issue, name) {
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(issue, name)] }).isError, false)
  const dir = worktree(box, repo, issue)
  assert.equal(callGraph(box, repo, 'start', { node: issue }).isError, false)
  verified(box, dir, name)
  const passed = callGraph(box, repo, 'pass', { node: issue })
  assert.equal(passed.isError, false, passed.text)
  return dir
}

test('a person can trust that approving the close of a graph in one repository closes no graph of another repository filed under the same issue number: the approved close, copied by a script onto it, leaves that graph open, its passed task frozen, and show says why', (t) => {
  const box = sandbox(t)
  const shop = box.repo('shop', 'feat/6-shop')
  const cart = box.repo('cart', 'feat/6-cart')
  passedIn(box, shop, 13, 'total')
  const w33 = passedIn(box, cart, 33, 'cart')
  const editCart = () => tryEdit(box, { sessionId: BUILDER, cwd: w33, tool: 'Edit', path: join(w33, 'src/cart/index.mjs') })
  assert.ok(editCart().denied, 'the passed task of the other repository is frozen')

  const closed = callGraph(box, shop, 'close', { graph: 'shop#6' })
  assert.equal(closed.isError, false, closed.text)
  const stamp = readGraphFile(box, 'shop', '6').closed

  // The stamp as it was approved, then with the other repository's graph named on it.
  for (const copy of [stamp, { ...stamp, graph: 'cart#6' }]) {
    const graph = readGraphFile(box, 'cart', '6')
    graph.closed = copy
    graph.closes = [copy]
    writeFileSync(graphFile(box, 'cart', '6'), JSON.stringify(graph, null, 2))
    const shown = callGraph(box, cart, 'show', {}).text
    assert.match(shown, /^Task graph of issue #6 in cart: 1 task, declared .+, filed under "cart#6"\./, `the graph is still open:\n${shown}`)
    assert.ok(shown.includes(`Not closed: a close was recorded at ${stamp.at}, and it does not count: the tool call ${closed.toolUseId} a person approved closed the graph filed under "shop#6", not the one filed under "cart#6".`), shown)
    assert.match(shown, /#33 · "The cart is shown": passed/)
    assert.ok(editCart().denied, 'a close approved in another repository does not end this one\'s freeze')
  }
})
