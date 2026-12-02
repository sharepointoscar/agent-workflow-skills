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
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { leaveTicket } from '../lib/state-tickets.mjs'
import { BUILDER, GRAPH_PREFIX, GRAPH_SERVER, callGraph, graphFile, node, readGraphFile, tryEdit, verified, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'
import { INITIALIZE, INITIALIZED, serve } from './helpers/state-server.mjs'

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
    const answer = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, pass: wrong, graph: 'shop#6', revision: 1 })
    assert.equal(answer.held, null, `a reopen naming pass ${JSON.stringify(wrong)} is not held for a person`)
    assert.equal(answer.isError, true, answer.text)
    assert.ok(answer.text.includes(`#13 · "The total is shown" was not reopened: \`pass\` names ${said}, and the pass that stands for it, on commit ${commit.slice(0, 7)}, is pass 1. A reopen names the number of the pass it reopens, as the ${GRAPH_PREFIX}show tool names it.`), answer.text)
    assert.match(answer.text, /Nothing was reopened\./)
  }
  const unnamed = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, graph: 'shop#6', revision: 1 })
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

test('a person is never asked to approve a reopen in another graph than the one the task is in, or in another declaration of it: the server refuses each and names the one it would take, and takes no ticket held for another', (t) => {
  const { box, repo, w13, commit } = passed(t)
  const reopen = (args) => callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, pass: 1, ...args })
  const reopens = () => readGraphFile(box, 'shop', '6').nodes[0].runs[0].reopens.length

  for (const [wrong, said] of [['shop#7', '"shop#7"'], ['cart#6', '"cart#6"'], [6, 'a number']]) {
    const answer = reopen({ graph: wrong, revision: 1 })
    assert.equal(answer.held, null, `a reopen naming the graph ${JSON.stringify(wrong)} is not held for a person`)
    assert.equal(answer.isError, true, answer.text)
    assert.ok(answer.text.includes(`#13 · "The total is shown" was not reopened: \`graph\` names ${said}, and its task graph is filed under "shop#6". A reopen names the body of work the graph of its task is filed under, as the first line of the ${GRAPH_PREFIX}show tool names it.`), answer.text)
    assert.match(answer.text, /Nothing was reopened\./)
  }
  for (const [wrong, said] of [[2, '2'], [0, '0'], ['1', '"1"'], [1.5, 'a number']]) {
    const answer = reopen({ graph: 'shop#6', revision: wrong })
    assert.equal(answer.held, null, `a reopen naming revision ${JSON.stringify(wrong)} is not held for a person`)
    assert.equal(answer.isError, true, answer.text)
    assert.ok(answer.text.includes(`#13 · "The total is shown" was not reopened: \`revision\` names ${said}, and its task graph was declared at revision 1. A reopen names the revision the graph of its task was declared at, as the first line of the ${GRAPH_PREFIX}show tool names it.`), answer.text)
  }
  for (const [args, missing] of [[{ revision: 1 }, 'graph'], [{ graph: 'shop#6' }, 'revision']]) {
    const answer = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, pass: 1, ...args })
    assert.equal(answer.held, null, `a reopen naming no ${missing} is not held for a person`)
    assert.equal(answer.isError, true, answer.text)
    assert.match(answer.text, new RegExp(`The reopen tool needs \`${missing}\``))
  }

  // By hand: a ticket held for another graph file, or for another declaration, and the graph server run with it.
  const file = graphFile(box, 'shop', '6')
  const held = { held: 'reopen', file, node: 13, reason: REASON, commit, pass: 1, revision: 1 }
  for (const [ticket, what] of [[{ ...held, file: graphFile(box, 'shop', '7') }, 'another graph file'], [{ ...held, revision: 2 }, 'another revision'], [{ ...held, file: undefined }, 'no graph file'], [{ ...held, revision: undefined }, 'no revision']]) {
    const id = `toolu_forged_${what.replaceAll(' ', '_')}`
    leaveTicket(box.harnessHome, id, { tool: `${GRAPH_PREFIX}reopen`, session_id: BUILDER, agent_id: null, agent_type: null, transcript_path: null, cwd: repo, ...ticket })
    const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'reopen', arguments: { node: 13, reason: REASON, commit, pass: 1, graph: 'shop#6', revision: 1 }, _meta: { 'claudecode/toolUseId': id, progressToken: 2 } } }
    const result = serve(box, repo, [INITIALIZE, INITIALIZED, call], { server: GRAPH_SERVER, env: { HARNESS_GIT_TIMEOUT_MS: '60000' } }).answer(2).result
    assert.equal(result.isError, true, `a ticket held for ${what} reopens nothing`)
    assert.ok(result.content[0].text.includes('was not reopened: a reopen is held for a person\'s approval at the prompt, and this call was not held there for this task, this reason and its pass 1, on commit'), result.content[0].text)
  }
  assert.equal(reopens(), 0, 'a refused reopen records nothing')
  assert.ok(editIn(box, w13, 'total').denied, 'its files stay frozen')

  // Declared again, with a task added: the graph is at a declaration of its own, and a reopen names that one.
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total'), node(14, 'basket')] }).isError, false)
  const at = readGraphFile(box, 'shop', '6').declared.revision
  assert.ok(Number.isInteger(at) && at > 1, `the graph declared again is at a revision of its own: ${at}`)
  const stale = reopen({ graph: 'shop#6', revision: 1 })
  assert.equal(stale.held, null, 'a reopen naming the declaration before is not held for a person')
  assert.ok(stale.text.includes(`\`revision\` names 1, and its task graph was declared at revision ${at}.`), stale.text)
  const current = reopen({ graph: 'shop#6', revision: at })
  assert.equal(current.isError, false, current.text)
  assert.ok(current.held.includes(`filed under "shop#6" as declared at revision ${at}. It passed its check on commit ${commit}`), current.held)
})

test('a person can trust that approving a reopen reopens the pass they saw alone, even when the task passes again on the same commit: the approved reopen of its first pass, copied by a script onto its second, leaves it passed and frozen, and show says why', (t) => {
  const { box, repo, w13, commit } = passed(t)
  const reopened = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, pass: 1, graph: 'shop#6', revision: 1 })
  assert.equal(reopened.isError, false, reopened.text)
  assert.match(reopened.held, /, its pass 1, so its files are frozen/)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false, 'the reopened task runs again')
  // Nothing changes, so its check is still verified on the commit it passed on, and it passes there again.
  const again = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(again.isError, false, again.text)
  const record = readGraphFile(box, 'shop', '6')
  const runs = record.nodes[0].runs
  assert.equal(runs.length, 2, 'its second run is a run of its own')
  assert.equal(runs[1].passes[0].commit, commit, 'it passed again on the same commit')
  assert.equal(runs[0].reopens[0].pass, 1)
  assert.match(callGraph(box, repo, 'show', {}).text, new RegExp(`#13 · "The total is shown": passed\\n  passed on commit ${commit}, [^\\n]+, as pass 2\\n`), 'show numbers the second pass, on the same commit, 2')
  const editTotal = () => editIn(box, w13, 'total')
  assert.ok(editTotal().denied, 'its second pass freezes it')

  // The stamp as it was approved, then with the number of the second pass written on it, then the second pass moved into the run that holds it.
  const stamp = runs[0].reopens[0]
  const copies = [
    (graph) => { graph.nodes[0].runs[1].reopens = [stamp] },
    (graph) => { graph.nodes[0].runs[1].reopens = [{ ...stamp, pass: 2 }] },
    (graph) => {
      const [first, second] = graph.nodes[0].runs
      first.passes.push(...second.passes)
      graph.nodes[0].runs = [first]
    },
  ]
  for (const copy of copies) {
    const graph = structuredClone(record)
    copy(graph)
    writeFileSync(graphFile(box, 'shop', '6'), JSON.stringify(graph, null, 2))
    const shown = callGraph(box, repo, 'show', {}).text
    assert.match(shown, /#13 · "The total is shown": passed\n/, shown)
    assert.ok(shown.includes(`a reopen was recorded at ${stamp.at}, and it does not count: the tool call ${reopened.toolUseId} a person approved reopened its pass 1 on commit ${commit.slice(0, 7)}, not its pass 2 on that commit, which stands for it now`), shown)
    assert.ok(editTotal().denied, 'a reopen approved for its first pass does not reopen its second')
    const start = callGraph(box, repo, 'start', { node: 13 })
    assert.equal(start.isError, true, start.text)
    assert.match(start.text, new RegExp(`passed on commit ${commit.slice(0, 7)}, so it does not run again`))
  }
})

test('a person can trust that approving a reopen reopens the task in the graph they saw alone: the approved reopen of a task\'s pass, copied by a script onto that task passing on the same commit as pass 1 in the next graph of the body of work, or in another graph of the repository, leaves it passed, and show says why', (t) => {
  const { box, repo, w13, commit } = passed(t)
  const reopened = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, pass: 1, graph: 'shop#6', revision: 1 })
  assert.equal(reopened.isError, false, reopened.text)
  const stamp = readGraphFile(box, 'shop', '6').nodes[0].runs[0].reopens[0]
  const editTotal = () => editIn(box, w13, 'total')

  // The next graph of the same body of work: the first closed, the task declared again, started and passed on the same commit, as pass 1 of that graph.
  assert.equal(callGraph(box, repo, 'close', { graph: 'shop#6', revision: 1 }).isError, false)
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  assert.equal(callGraph(box, repo, 'pass', { node: 13 }).isError, false)
  const next = readGraphFile(box, 'shop', '6')
  const at = next.declared.revision
  assert.equal(next.earlier.length, 1, 'the closed graph is kept beside the next one')
  assert.equal(next.nodes[0].runs[0].passes[0].commit, commit, 'it passed on the same commit in the next graph')
  assert.match(callGraph(box, repo, 'show', {}).text, new RegExp(`#13 · "The total is shown": passed\\n  passed on commit ${commit}, [^\\n]+, as pass 1\\n`), 'its passes in the next graph are counted from 1 again')
  assert.ok(editTotal().denied, 'its pass in the next graph freezes it')
  for (const copy of [stamp, { ...stamp, revision: at }]) {
    const graph = structuredClone(next)
    graph.nodes[0].runs[0].reopens = [copy]
    writeFileSync(graphFile(box, 'shop', '6'), JSON.stringify(graph, null, 2))
    const shown = callGraph(box, repo, 'show', {}).text
    assert.match(shown, /#13 · "The total is shown": passed\n/, shown)
    assert.ok(shown.includes(`a reopen was recorded at ${stamp.at}, and it does not count: the tool call ${reopened.toolUseId} a person approved reopened a task of the graph filed under "shop#6" as declared at revision 1, not as declared at revision ${at}, which is this one`), shown)
    assert.ok(editTotal().denied, 'a reopen approved in the graph before does not reopen it in this one')
    const start = callGraph(box, repo, 'start', { node: 13 })
    assert.equal(start.isError, true, start.text)
    assert.match(start.text, new RegExp(`passed on commit ${commit.slice(0, 7)}, so it does not run again`))
  }
  writeFileSync(graphFile(box, 'shop', '6'), JSON.stringify(next, null, 2))
  // A task is in one open graph of a repository at a time, as Bear ruled on 2026-11-14 for #21 · A person's approval counts only for the pass or the graph they approved: a person closes the graph of shop#6 before another graph of the repository declares #13.
  assert.equal(callGraph(box, repo, 'close', { graph: 'shop#6', revision: at }).isError, false)

  // Another graph of the same repository, filed under another body of work, that has the task too and passes it on the same commit, as pass 1.
  const coupons = worktree(box, repo, 7, 'coupons')
  assert.equal(callGraph(box, coupons, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  assert.equal(callGraph(box, coupons, 'start', { node: 13 }).isError, false)
  assert.equal(callGraph(box, coupons, 'pass', { node: 13 }).isError, false)
  const other = readGraphFile(box, 'shop', '7')
  assert.equal(other.nodes[0].runs[0].passes[0].commit, commit, 'it passed on the same commit in the other graph')
  for (const copy of [stamp, { ...stamp, graph: 'shop#7', revision: other.declared.revision }]) {
    const graph = structuredClone(other)
    graph.nodes[0].runs[0].reopens = [copy]
    writeFileSync(graphFile(box, 'shop', '7'), JSON.stringify(graph, null, 2))
    const shown = callGraph(box, coupons, 'show', {}).text
    assert.match(shown, /#13 · "The total is shown": passed\n/, shown)
    assert.ok(shown.includes(`a reopen was recorded at ${stamp.at}, and it does not count: the tool call ${reopened.toolUseId} a person approved reopened a task of the graph filed under "shop#6", not of the one filed under "shop#7"`), shown)
    const start = callGraph(box, coupons, 'start', { node: 13 })
    assert.equal(start.isError, true, start.text)
    assert.match(start.text, new RegExp(`passed on commit ${commit.slice(0, 7)}, so it does not run again`))
  }
})

test('a person can trust that approving a close closes the graph declaration they saw alone: the approved close of a body of work\'s first graph, copied by a script onto the next graph declared for it under the same name, leaves that graph open, its passed task frozen, and show says why', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  const closed = callGraph(box, repo, 'close', { graph: 'shop#6', revision: 1 })
  assert.equal(closed.isError, false, closed.text)
  assert.match(closed.held, /It is the graph as declared at revision 1, /)

  // The next graph of the same body of work: the same file, the same name, a declaration of its own.
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(14, 'basket')] }).isError, false)
  const w14 = worktree(box, repo, 14)
  assert.equal(callGraph(box, repo, 'start', { node: 14 }).isError, false)
  verified(box, w14, 'basket')
  assert.equal(callGraph(box, repo, 'pass', { node: 14 }).isError, false)
  const editBasket = () => editIn(box, w14, 'basket')
  assert.ok(editBasket().denied, 'the passed task of the next graph is frozen')
  const record = readGraphFile(box, 'shop', '6')
  assert.equal(record.earlier.length, 1, 'the closed graph is kept beside the next one')
  const at = record.declared.revision
  assert.ok(at > 1, `the next graph is declared at a revision of its own: ${at}`)
  const stamp = record.earlier[0].closed
  assert.equal(stamp.revision, 1)

  // The stamp as it was approved, then with the next graph's revision written on it: the record is not what is trusted.
  for (const copy of [stamp, { ...stamp, revision: at }]) {
    const graph = structuredClone(record)
    graph.closed = copy
    graph.closes = [copy]
    writeFileSync(graphFile(box, 'shop', '6'), JSON.stringify(graph, null, 2))
    const shown = callGraph(box, repo, 'show', {}).text
    assert.match(shown, new RegExp(`^Task graph of issue #6 in shop: 1 task, declared \\S+ at revision ${at}, filed under "shop#6"\\.`), `the graph is still open:\n${shown}`)
    assert.ok(shown.includes(`Not closed: a close was recorded at ${stamp.at}, and it does not count: the tool call ${closed.toolUseId} a person approved closed the graph filed under "shop#6" as declared at revision 1, not as declared at revision ${at}, which is this one.`), shown)
    assert.match(shown, /#14 · "The basket is shown": passed/)
    assert.ok(editBasket().denied, 'a close approved for the graph before does not end this one\'s freeze')
  }

  const redeclared = callGraph(box, repo, 'declare', { nodes: [node(14, 'basket')] })
  assert.equal(redeclared.isError, false, redeclared.text)
  const kept = readGraphFile(box, 'shop', '6')
  assert.equal(kept.earlier.length, 1, 'no new graph replaces the open one')
  assert.equal(kept.nodes[0].runs.length, 1, 'the pass of #14 stays in the graph that is open')
})
