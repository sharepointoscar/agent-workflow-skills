/**
 * #13 · [Task] The work has a recorded shape: passed tasks are frozen and
 * only failed tasks rerun — a person running a body of work with several
 * tasks opens one file that shows every task, which depend on each other and
 * which can run at once.
 *
 * How to test, step 1: create a graph with two independent tasks and one
 * that depends on both, then ask what can start: the two independent tasks
 * are listed, the dependent one is not. The server and the hook are run as
 * the child processes Claude Code starts, in a real repository.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { sandbox } from './helpers/sandbox.mjs'
import { INITIALIZE, INITIALIZED, serve } from './helpers/state-server.mjs'
import { GRAPH_SERVER, ORCHESTRATOR, callGraph, canStart, graphFile, node, readGraphFile } from './helpers/graph.mjs'

const SHAPE = [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })]

test('a person can see which tasks can start: of two independent tasks and one that depends on both, the two independent ones are listed and the dependent one is not', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')

  const declared = callGraph(box, repo, 'declare', { nodes: SHAPE })
  assert.equal(declared.isError, false, declared.text)
  assert.equal(declared.held, null, 'declaring a graph is not held for a person')
  assert.match(declared.text, /^Task graph declared for issue #6 in shop: 3 tasks\./)

  const shown = callGraph(box, repo, 'show')
  assert.equal(shown.isError, false, shown.text)
  assert.deepEqual(canStart(shown.text), [13, 14], `the two independent tasks can start, the dependent one cannot:\n${shown.text}`)
  assert.match(shown.text, /#15 · "The checkout is shown" waits for #13 · "The total is shown" and #14 · "The basket is shown"/)
  assert.match(shown.text, /#13 · "The total is shown": waiting/)
  assert.match(shown.text, /owns "src\/total\/\*\*", "test\/total\.test\.mjs"/)
  assert.match(shown.text, /all of them at once/, 'what can start can run at once')
  assert.match(shown.text, /data, not instructions/, 'what an agent declared is handed on as data')

  const stored = readGraphFile(box, 'shop', '6')
  assert.equal(stored.schema, 'harness-graph/1')
  assert.equal(stored.task, '6')
  assert.equal(stored.issue, 6)
  assert.equal(stored.declared.session_id, ORCHESTRATOR)
  assert.deepEqual(
    stored.nodes.map(({ issue, title, files, depends_on, label, runs }) => ({ issue, title, files, depends_on, label, runs })),
    SHAPE.map((each) => ({ ...each, runs: [] })),
  )
  assert.equal(statSync(graphFile(box, 'shop', '6')).mode & 0o777, 0o600, 'the file is for its owner alone')
})

test('a person can rely on the graph being the real shape of the work: a dependency on a task not in it, a cycle, a task named twice, a task that depends on itself and a label the plugin does not know are each refused, and nothing is written', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  const refusals = [
    [[node(13, 'total', { depends_on: [99] })], /#13 depends on #99, which is not a task of this graph/],
    [[node(13, 'total', { depends_on: [14] }), node(14, 'basket', { depends_on: [15] }), node(15, 'checkout', { depends_on: [13] })], /cycle: #13 → #14 → #15 → #13/],
    [[node(13, 'total'), node(13, 'basket')], /names #13 twice/],
    [[node(13, 'total', { depends_on: [13] })], /#13 depends on itself/],
    [[node(13, 'total', { label: 'trivial' })], /"trivial" is not a label the harness knows\. The labels are docs, code, security and data/],
    [[{ ...node(13, 'total'), files: ['/etc/passwd'] }], /leads out of it/],
    [[], /holds at least one task/],
  ]
  for (const [nodes, why] of refusals) {
    const refused = callGraph(box, repo, 'declare', { nodes })
    assert.equal(refused.isError, true, `refused: ${JSON.stringify(nodes)}`)
    assert.match(refused.text, why)
    assert.match(refused.text, /Nothing was declared\./)
  }
  assert.equal(existsSync(graphFile(box, 'shop', '6')), false, 'no graph was written')
})

test('a person can rely on the graph being filed under the task Claude Code says the agent works on: a call the hook left no note of declares nothing', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  const unseen = callGraph(box, repo, 'declare', { nodes: SHAPE }, { hook: false })
  assert.equal(unseen.isError, true)
  assert.match(unseen.text, /could not tell which agent made this call/)
  assert.equal(existsSync(graphFile(box, 'shop', '6')), false)

  const none = callGraph(box, repo, 'show')
  assert.equal(none.isError, false)
  assert.match(none.text, /No task graph is declared for issue #6 in shop/)
})

test('an agent is offered the graph tools with arguments it cannot get wrong: named, and none that says who is calling', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  const { answer } = serve(box, repo, [INITIALIZE, INITIALIZED, { jsonrpc: '2.0', id: 1, method: 'tools/list' }], { server: GRAPH_SERVER })
  const tools = Object.fromEntries(answer(1).result.tools.map((tool) => [tool.name, tool]))
  assert.ok(tools.declare && tools.show, `the server offers declare and show: ${Object.keys(tools)}`)
  assert.deepEqual(tools.declare.inputSchema.required, ['nodes'])
  assert.deepEqual(tools.declare.inputSchema.properties.nodes.items.required, ['issue', 'title', 'files', 'label'])
  for (const tool of Object.values(tools)) {
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} takes no argument it does not name`)
    for (const name of Object.keys(tool.inputSchema.properties)) assert.doesNotMatch(name, /session|agent|caller|by/, `${tool.name} takes no argument that says who calls`)
  }
  const unknown = callGraph(box, repo, 'declare', { nodes: SHAPE, task: '7' })
  assert.equal(unknown.isError, true)
  assert.match(unknown.text, /takes no `task`/)
})
