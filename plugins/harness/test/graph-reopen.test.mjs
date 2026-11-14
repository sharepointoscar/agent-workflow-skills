/**
 * #13 · [Task] The work has a recorded shape: passed tasks are frozen and
 * only failed tasks rerun — only a person can reopen a passed node, and only
 * a person ends the freeze of a body of work by closing its graph.
 *
 * A reopen, and a close, is held at the person's approval prompt, and counts
 * only when the transcript shows a person approved that one call there, as
 * an agreement to a check does (#14): `decision` "accept", a `source` that
 * starts with "user" and is not "user_reject", and `grantScope` "once".
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { leaveTicket } from '../lib/state-tickets.mjs'
import { DECIDED } from './helpers/check.mjs'
import { BUILDER, GRAPH_PREFIX, GRAPH_SERVER, callGraph, canStart, graphFile, node, readGraphFile, tryEdit, verified, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'
import { INITIALIZE, INITIALIZED, serve } from './helpers/state-server.mjs'

const SHAPE = [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })]
const REASON = 'The total must round to whole cents'

/** The graph declared in `shop`, #13 started, verified and passed in its own worktree. */
function passed(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  const { commit } = verified(box, w13, 'total')
  assert.equal(callGraph(box, repo, 'pass', { node: 13 }).isError, false)
  return { box, repo, w13, commit, pass: readGraphFile(box, 'shop', '6').nodes[0].runs[0].passes[0] }
}

const editTotal = (box, w13) => tryEdit(box, { sessionId: BUILDER, cwd: w13, tool: 'Edit', path: join(w13, 'src/total/index.mjs') })

test('a person can reopen a passed task, and it then runs again with their reason, its earlier pass kept', (t) => {
  const { box, repo, w13, commit, pass } = passed(t)
  const reopened = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, pass: 1, graph: 'shop#6', revision: 1 })
  assert.ok(reopened.held, 'the reopen is held at the person’s approval prompt')
  assert.match(reopened.held, /An agent asks you to reopen #13 · "The total is shown" of the task graph of issue #6 in shop/)
  assert.match(reopened.held, new RegExp(`It passed its check on commit ${commit} \\(`), 'the person reads, in full, the commit of the pass they are asked to reopen')
  assert.match(reopened.held, new RegExp(`It passed its check on commit ${commit} \\([^)]+\\), its pass 1, so its files are frozen`), 'the person reads which of its passes they are asked to reopen, by its number')
  assert.match(reopened.held, new RegExp(`Your approval counts for its pass on commit ${commit.slice(0, 7)} alone`))
  assert.ok(reopened.held.includes(`Your approval counts for its pass on commit ${commit.slice(0, 7)} alone, as pass 1: once it passes again, on that commit or any other, only another approval reopens it.`), reopened.held)
  assert.match(reopened.held, /of the task graph of issue #6 in shop, filed under "shop#6" as declared at revision 1\. It passed its check/, 'the person reads which graph, and which declaration of it, the task they are asked to reopen is in')
  assert.ok(reopened.held.includes('It counts in the graph filed under "shop#6" as declared at revision 1 alone: in another graph, in a graph declared later for this body of work, or in this one once it is declared again, it reopens nothing.'), reopened.held)
  assert.match(reopened.held, new RegExp(`"${REASON}"`))
  assert.equal(reopened.isError, false, reopened.text)
  assert.match(reopened.text, /#13 · "The total is shown" is reopened/)

  const shown = callGraph(box, repo, 'show', {}).text
  assert.match(shown, /#13 · "The total is shown": reopened/)
  assert.match(shown, new RegExp(`\\n  passed on commit ${commit}, [^\\n]+, as pass 1\\n`), `show numbers the pass, as the reopen tool takes it:\n${shown}`)
  assert.deepEqual(canStart(shown), [13, 14])
  assert.equal(editTotal(box, w13).stdout, '', 'a reopened task’s files are no longer frozen')

  const started = callGraph(box, repo, 'start', { node: 13 })
  assert.equal(started.isError, false, started.text)
  assert.match(started.text, new RegExp(`It runs again, with the reason it was reopened: "${REASON}"`))
  const runs = readGraphFile(box, 'shop', '6').nodes[0].runs
  assert.equal(runs.length, 2)
  assert.deepEqual(runs[0].passes, [pass], 'the earlier pass is kept as history')
  assert.equal(runs[0].reopens.length, 1)
  assert.equal(runs[0].reopens[0].tool_use_id, reopened.toolUseId)
  assert.equal(runs[0].reopens[0].commit, commit, 'the reopen is recorded with the commit of the pass it reopened')
  assert.equal(runs[0].reopens[0].pass, 1, 'and with the number of that pass')
})

test('a person can trust that no agent reopens a passed task on its own: a reopen nobody answered, one the permission mode let through, and one approved for the whole session each leave it passed and frozen', (t) => {
  const { box, repo, w13, commit } = passed(t)
  const absent = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, pass: 1, graph: 'shop#6', revision: 1 }, { person: 'absent' })
  assert.ok(absent.held)
  assert.equal(absent.text, null, 'with nobody at the prompt, the call is never made')

  for (const [decided, said] of [
    [DECIDED.MODE, /let through by the settings/],
    [DECIDED.ALWAYS, /grantScope "session"/],
  ]) {
    const answer = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, pass: 1, graph: 'shop#6', revision: 1 }, { decided })
    assert.ok(answer.held)
    const shown = callGraph(box, repo, 'show', {}).text
    assert.match(shown, /#13 · "The total is shown": passed/)
    assert.match(shown, /a reopen was recorded at .+, and it does not count:/)
    assert.match(shown, said)
    assert.ok(editTotal(box, w13).denied, 'its files stay frozen')
    const start = callGraph(box, repo, 'start', { node: 13 })
    assert.equal(start.isError, true, start.text)
    assert.match(start.text, /passed on commit [0-9a-f]{7}, so it does not run again/)
  }

  const unheld = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit, pass: 1, graph: 'shop#6', revision: 1 }, { hook: false })
  assert.equal(unheld.isError, true, unheld.text)
  assert.match(unheld.text, /could not tell which agent made this call/)

  const waiting = callGraph(box, repo, 'reopen', { node: 14, reason: REASON, commit, pass: 1, graph: 'shop#6', revision: 1 })
  assert.equal(waiting.isError, true, waiting.text)
  assert.match(waiting.text, /#14 · "The basket is shown" has not passed, so there is nothing to reopen/)
  const blank = callGraph(box, repo, 'reopen', { node: 13, reason: '  ', commit, pass: 1, graph: 'shop#6', revision: 1 })
  assert.equal(blank.isError, true, blank.text)
  assert.match(blank.text, /`reason` is what the task is to do differently when it runs again/)
})

test('a person can trust that approving the reopen of one task reopens that task alone: the approved call put under another task, through a forged ticket and the graph server run by hand or copied into the graph file by a script, leaves that task passed and frozen', (t) => {
  const { box, repo, w13, commit: passedOn } = passed(t)
  const w14 = worktree(box, repo, 14)
  assert.equal(callGraph(box, repo, 'start', { node: 14 }).isError, false)
  verified(box, w14, 'basket')
  assert.equal(callGraph(box, repo, 'pass', { node: 14 }).isError, false)
  const approved = callGraph(box, repo, 'reopen', { node: 13, reason: REASON, commit: passedOn, pass: 1, graph: 'shop#6', revision: 1 })
  assert.equal(approved.isError, false, approved.text)
  assert.equal(editTotal(box, w13).stdout, '', 'the task the person reopened is open')
  const editBasket = () => tryEdit(box, { sessionId: BUILDER, cwd: w14, tool: 'Edit', path: join(w14, 'src/basket/index.mjs') })
  const file = graphFile(box, 'shop', '6')
  const graph = readGraphFile(box, 'shop', '6')
  const stamp = graph.nodes[0].runs[0].reopens[0]
  const commit = graph.nodes[1].runs[0].passes[0].commit

  // By hand: a ticket under the id of the call the person approved, and the graph server run with it.
  leaveTicket(box.harnessHome, approved.toolUseId, { tool: `${GRAPH_PREFIX}reopen`, session_id: stamp.session_id, agent_id: null, agent_type: null, transcript_path: stamp.transcript_path, cwd: repo, held: 'reopen', file, node: 14, reason: REASON, commit, pass: 1, revision: 1 })
  const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'reopen', arguments: { node: 14, reason: REASON, commit, pass: 1, graph: 'shop#6', revision: 1 }, _meta: { 'claudecode/toolUseId': approved.toolUseId, progressToken: 2 } } }
  serve(box, repo, [INITIALIZE, INITIALIZED, call], { server: GRAPH_SERVER, env: { HARNESS_GIT_TIMEOUT_MS: '60000' } })
  const shown = callGraph(box, repo, 'show', {}).text
  assert.match(shown, /#14 · "The basket is shown": passed/, shown)
  assert.match(shown, new RegExp(`a reopen was recorded at .+, and it does not count: the tool call ${approved.toolUseId} a person approved reopened #13, not #14`))
  assert.ok(editBasket().denied, 'the task no person reopened stays frozen')

  // By a script: the stamp of the approved reopen copied onto the other task in the graph file.
  const copied = readGraphFile(box, 'shop', '6')
  copied.nodes[1].runs[0].reopens = [{ ...stamp, commit }]
  writeFileSync(file, JSON.stringify(copied, null, 2))
  assert.ok(editBasket().denied, 'a copied stamp does not reopen it either')
  assert.match(callGraph(box, repo, 'show', {}).text, /#14 · "The basket is shown": passed/)
})

test('a person can end the freeze when the body of work is done: closing the graph is held for their approval, and once they approve, its tasks refuse nothing', (t) => {
  const { box, repo, w13 } = passed(t)
  assert.match(callGraph(box, repo, 'show', {}).text, /^Task graph of issue #6 in shop: 3 tasks, declared \S+ at revision 1, filed under "shop#6"\./, 'show names the revision the graph was declared at, as the close tool takes it')
  const byMode = callGraph(box, repo, 'close', { graph: 'shop#6', revision: 1 }, { decided: DECIDED.MODE })
  assert.ok(byMode.held, 'closing is held at the person’s approval prompt')
  assert.match(byMode.held, /An agent asks you to close the task graph of issue #6 in shop, filed under "shop#6": the body of work is done/, 'the person reads which graph they are asked to close')
  assert.match(byMode.held, /Your approval counts for the graph filed under "shop#6" alone/)
  assert.match(byMode.held, /the body of work is done\. It is the graph as declared at revision 1, \S+\./, 'the person reads which declaration of the graph they are asked to close')
  assert.ok(byMode.held.includes('Your approval counts for the graph filed under "shop#6" alone. It counts for the graph as declared at revision 1 alone: a graph declared later for this body of work, or this one declared again, takes another approval to close.'), byMode.held)
  assert.match(byMode.held, /#13 · "The total is shown": passed/)
  assert.ok(editTotal(box, w13).denied, 'a close the permission mode let through does not end the freeze')
  assert.match(callGraph(box, repo, 'show', {}).text, /a close was recorded at .+, and it does not count: .*let through by the settings/)

  const closed = callGraph(box, repo, 'close', { graph: 'shop#6', revision: 1 })
  assert.equal(closed.isError, false, closed.text)
  assert.match(closed.text, /The task graph of issue #6 in shop is closed/)
  assert.equal(editTotal(box, w13).stdout, '', 'once a person closed it, its tasks refuse no edit')
  assert.match(callGraph(box, repo, 'show', {}).text, /No task graph is declared for issue #6 in shop/)
  const kept = readGraphFile(box, 'shop', '6')
  assert.equal(kept.closes.length, 2, 'every close is kept, the one that did not count too')
  assert.equal(kept.nodes[0].runs[0].passes.length, 1, 'the work it recorded is kept')
  assert.equal(kept.closed.graph, 'shop#6', 'the close is recorded with the graph it closed')
  assert.equal(kept.closed.revision, 1, 'and with the revision that graph was declared at')
  assert.equal(kept.declared.revision, 1, 'the graph records the revision it was declared at')

  const again = callGraph(box, repo, 'declare', { nodes: SHAPE })
  assert.equal(again.isError, false, again.text)
  assert.match(again.text, /Task graph declared for issue #6 in shop/)
  assert.equal(readGraphFile(box, 'shop', '6').earlier.length, 1, 'the closed graph is kept beside the new one')
})
