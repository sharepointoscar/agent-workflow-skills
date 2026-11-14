/**
 * #21 · [Task] A person's approval counts only for the pass or the graph
 * they approved — when a person approves reopening a task or closing a
 * graph, the approval counts for that one pass or that one declaration of
 * the graph, and a copied approval counts for nothing.
 *
 * A task that passed is reopened only by a person, so it must not be run
 * again by declaring its issue into a second graph of the same repository
 * while the first is open. Declaring refuses an issue another open graph of
 * the repository holds, whatever its state there, names that graph's body of
 * work, and says a person closes it first. A closed graph holds nothing, a
 * graph of another repository holds nothing here, and a graph declared again
 * for its own body of work is not another graph. Two open graphs that share
 * a task, as an older file can leave them, are each refused it until a
 * person closes the other.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { GRAPH_PREFIX, callGraph, graphFile, node, readGraphFile, verified, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'

/** The graph of issue #6 declared in `shop` with the one task #13, started, verified and passed in its own worktree. */
function passed(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  verified(box, w13, 'total')
  assert.equal(callGraph(box, repo, 'pass', { node: 13 }).isError, false)
  return { box, repo }
}

const held = (tasks, graph = 'shop#6', label = 'issue #6') => `${tasks} of the task graph of ${label} in shop, filed under "${graph}", which is open.`
const closeFirst = (graph = 'shop#6') => `A person closes the graph filed under "${graph}" first, with the ${GRAPH_PREFIX}close tool, which is held for their approval. Nothing was declared.`

test('a person can trust that a task that passed is not run again by declaring it into a second graph of the repository: the declaration is refused, names the open graph that has it and says a person closes that graph first, and nothing is written', (t) => {
  const { box, repo } = passed(t)
  const before = readFileSync(graphFile(box, 'shop', '6'), 'utf8')
  const coupons = worktree(box, repo, 7, 'coupons')

  for (const nodes of [[node(13, 'total')], [node(21, 'refund'), node(13, 'total')]]) {
    const declared = callGraph(box, coupons, 'declare', { nodes })
    assert.equal(declared.held, null, 'declaring is not held for a person')
    assert.equal(declared.isError, true, declared.text)
    assert.ok(declared.text.includes(held('#13 · "The total is shown" is a task')), declared.text)
    assert.ok(declared.text.includes(closeFirst()), declared.text)
    assert.doesNotMatch(declared.text, /#21/, 'only the task the open graph has is named')
    assert.equal(existsSync(graphFile(box, 'shop', '7')), false, 'no second graph was written')
  }
  assert.equal(readFileSync(graphFile(box, 'shop', '6'), 'utf8'), before, 'the open graph is left as it was')
  const shown = callGraph(box, coupons, 'show', {})
  assert.match(shown.text, /^No task graph is declared for issue #7 in shop\./, shown.text)

  // Declared first without it, then declared again with it: the second graph keeps what it had.
  assert.equal(callGraph(box, coupons, 'declare', { nodes: [node(21, 'refund')] }).isError, false)
  const first = readFileSync(graphFile(box, 'shop', '7'), 'utf8')
  const again = callGraph(box, coupons, 'declare', { nodes: [node(21, 'refund'), node(13, 'total')] })
  assert.equal(again.isError, true, again.text)
  assert.ok(again.text.includes(held('#13 · "The total is shown" is a task')), again.text)
  assert.ok(again.text.includes(closeFirst()), again.text)
  assert.equal(readFileSync(graphFile(box, 'shop', '7'), 'utf8'), first, 'the graph declared again is left as it was')
})

test('a person can trust that a task waiting in one open graph is not declared into another: every task the open graph has is named, and nothing is written', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total'), node(14, 'basket')] }).isError, false)
  const coupons = worktree(box, repo, 7, 'coupons')
  const declared = callGraph(box, coupons, 'declare', { nodes: [node(13, 'total'), node(14, 'basket')] })
  assert.equal(declared.isError, true, declared.text)
  assert.ok(declared.text.includes(held('#13 · "The total is shown" and #14 · "The basket is shown" are tasks')), declared.text)
  assert.ok(declared.text.includes(closeFirst()), declared.text)
  assert.equal(existsSync(graphFile(box, 'shop', '7')), false, 'no second graph was written')
})

test('a person who closed a graph can declare its tasks into another graph of the repository: a closed graph holds no task, and the task can start there', (t) => {
  const { box, repo } = passed(t)
  assert.equal(callGraph(box, repo, 'close', { graph: 'shop#6', revision: 1 }).isError, false)
  const coupons = worktree(box, repo, 7, 'coupons')
  const declared = callGraph(box, coupons, 'declare', { nodes: [node(13, 'total')] })
  assert.equal(declared.isError, false, declared.text)
  assert.match(declared.text, /^Task graph declared for issue #7 in shop: 1 task\./)
  assert.deepEqual(readGraphFile(box, 'shop', '7').nodes.map((each) => each.issue), [13])
  const started = callGraph(box, coupons, 'start', { node: 13 })
  assert.equal(started.isError, false, started.text)
})

test('a person can declare a task into a graph of one repository while a graph of another repository, filed under the same issue number, has it open', (t) => {
  const { box } = passed(t)
  const cart = box.repo('cart', 'feat/6-cart')
  const declared = callGraph(box, cart, 'declare', { nodes: [node(13, 'total')] })
  assert.equal(declared.isError, false, declared.text)
  assert.match(declared.text, /^Task graph declared for issue #6 in cart: 1 task\./)
  assert.equal(existsSync(graphFile(box, 'cart', '6')), true)
})

test('a person can declare the graph of a body of work again, with the tasks it has, while it is open: its own graph is not another graph that holds them', (t) => {
  const { box, repo } = passed(t)
  const same = callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] })
  assert.equal(same.isError, false, same.text)
  assert.match(same.text, /is already this one: nothing changed\./)
  const more = callGraph(box, repo, 'declare', { nodes: [node(13, 'total'), node(14, 'basket')] })
  assert.equal(more.isError, false, more.text)
  assert.match(more.text, /^Task graph declared again for issue #6 in shop: 2 tasks\./)
  assert.equal(readGraphFile(box, 'shop', '6').nodes[0].runs.length, 1, 'the pass of #13 is kept')

  // Closed, then declared again for the same body of work: the graph it closed is kept in its own file, and holds nothing.
  assert.equal(callGraph(box, repo, 'close', { graph: 'shop#6', revision: readGraphFile(box, 'shop', '6').declared.revision }).isError, false)
  const next = callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] })
  assert.equal(next.isError, false, next.text)
  assert.equal(readGraphFile(box, 'shop', '6').earlier.length, 1)
})

test('a person whose two open graphs of a repository both have a task, as an older file can leave them, is refused declaring either again until a person closes the other, and a third graph is refused it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  const coupons = worktree(box, repo, 7, 'coupons')
  assert.equal(callGraph(box, coupons, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  // As a version before this one could leave it: the graph of issue #6 has #13 too, and is open.
  const seven = readGraphFile(box, 'shop', '7')
  writeFileSync(graphFile(box, 'shop', '6'), JSON.stringify({ ...seven, task: '6', issue: 6, branch: 'feat/6-shop' }, null, 2), { mode: 0o600 })
  const files = () => [readFileSync(graphFile(box, 'shop', '6'), 'utf8'), readFileSync(graphFile(box, 'shop', '7'), 'utf8')]
  const before = files()

  const same = callGraph(box, coupons, 'declare', { nodes: [node(13, 'total')] })
  assert.equal(same.isError, true, same.text)
  assert.ok(same.text.includes(held('#13 · "The total is shown" is a task')), same.text)
  assert.ok(same.text.includes(closeFirst()), same.text)
  const back = callGraph(box, repo, 'declare', { nodes: [node(13, 'total'), node(14, 'basket')] })
  assert.equal(back.isError, true, back.text)
  assert.ok(back.text.includes(held('#13 · "The total is shown" is a task', 'shop#7', 'issue #7')), back.text)
  assert.ok(back.text.includes(closeFirst('shop#7')), back.text)
  assert.doesNotMatch(back.text, /#14/, 'only the task the other open graph has is named')
  assert.deepEqual(files(), before, 'neither graph is changed')

  const stall = worktree(box, repo, 8, 'stall')
  const third = callGraph(box, stall, 'declare', { nodes: [node(13, 'total')] })
  assert.equal(third.isError, true, third.text)
  assert.ok(third.text.includes(held('#13 · "The total is shown" is a task')), third.text)
  assert.equal(existsSync(graphFile(box, 'shop', '8')), false)

  // A person closes the graph of issue #7: the graph of issue #6 is declared again.
  assert.equal(callGraph(box, coupons, 'close', { graph: 'shop#7', revision: seven.declared.revision }).isError, false)
  const again = callGraph(box, repo, 'declare', { nodes: [node(13, 'total'), node(14, 'basket')] })
  assert.equal(again.isError, false, again.text)
  assert.match(again.text, /^Task graph declared again for issue #6 in shop: 2 tasks\./)
})
