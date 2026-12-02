/**
 * #21 · [Task] A person's approval counts only for the pass or the graph
 * they approved — an approval to close a graph counts only for that graph.
 *
 * In a repository with a remote, the graph is filed under
 * `<host>/<owner>/<name>#<issue>`. The name a close must carry, the one the
 * person reads at the prompt, the one recorded with the close and the one
 * show prints are that one spelling. It is how a `HARNESS-TASK` line that
 * names its host spells the task, and the task the checkout is filed under.
 * A spelling without the host, as an agent writes a line for a repository it
 * is in, is refused, and the refusal names the spelling to send.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { GRAPH_TOOLS } from '../lib/graph-tools.mjs'
import { lineText } from '../lib/state-place.mjs'
import { parseTaskLine } from '../lib/task.mjs'
import { Work } from './helpers/check.mjs'
import { checkoutRecord } from './helpers/checkout.mjs'
import { BUILDER, ORCHESTRATOR, callGraph, editPayload, node, readGraphFile, tryEdit, verified, worktree } from './helpers/graph.mjs'
import { runRoundsHook } from './helpers/rounds.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const REPOSITORY = 'github.com/acme/shop'
const NAME = `${REPOSITORY}#6`
const SHAPE = [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })]

test('a person approving the close of a graph in a repository with a remote reads the one name the close carries, show prints and the close records: the HARNESS-TASK spelling with its host, of the task the checkout is filed under', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  box.git(repo, 'remote', 'add', 'origin', `https://${REPOSITORY}.git`)
  // The orchestrator's brief opens with the line as an agent writes it for a repository it is in: no host.
  new Work(box, repo, { sessionId: ORCHESTRATOR, branch: 'feat/6-shop', prompt: 'HARNESS-TASK acme/shop#6' })
  // Its first change files the checkout under the task the line names.
  assert.equal(runRoundsHook(box, editPayload(box, { cwd: repo, sessionId: ORCHESTRATOR, path: join(repo, 'src', 'shop.mjs') })).held, null)

  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  verified(box, w13, 'total')
  const passed = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(passed.isError, false, passed.text)
  const editTotal = () => tryEdit(box, { sessionId: BUILDER, cwd: w13, tool: 'Edit', path: join(w13, 'src/total/index.mjs') })
  assert.ok(editTotal().denied, 'the passed task is frozen')

  const record = readGraphFile(box, REPOSITORY, '6')
  assert.equal(record.repo, REPOSITORY, 'the graph is filed under the repository as its remote names it, host first')

  const shown = callGraph(box, repo, 'show', {}).text
  assert.match(shown, new RegExp(`^Task graph of issue #6 in ${REPOSITORY}: 3 tasks, declared .+, filed under "${NAME}"\\.`), `show prints the name the close takes:\n${shown}`)

  // The close tool says what to send, and its example is the spelling the code produces for this repository.
  const close = GRAPH_TOOLS.find((tool) => tool.name === 'close')
  assert.ok(close.inputSchema.properties.graph.description.includes(NAME), close.inputSchema.properties.graph.description)

  for (const spelled of ['shop#6', 'acme/shop#6', `${REPOSITORY}#7`, `github.ibm.com/acme/shop#6`]) {
    const answer = callGraph(box, repo, 'close', { graph: spelled, revision: 1 })
    assert.equal(answer.held, null, `a close naming ${spelled} is not put to a person`)
    assert.equal(answer.isError, true, answer.text)
    assert.ok(answer.text.includes(`\`graph\` names "${spelled}", and this graph is filed under "${NAME}".`), `the refusal names the spelling to send: ${answer.text}`)
  }
  assert.ok(editTotal().denied, 'a refused close ends no freeze')

  const closed = callGraph(box, repo, 'close', { graph: NAME, revision: 1 })
  assert.equal(closed.isError, false, closed.text)
  assert.ok(closed.held.includes(`close the task graph of issue #6 in ${REPOSITORY}, filed under "${NAME}"`), `the person reads the name the close carries:\n${closed.held}`)
  assert.ok(closed.held.includes(`Your approval counts for the graph filed under "${NAME}" alone.`), closed.held)
  assert.equal(readGraphFile(box, REPOSITORY, '6').closed.graph, NAME, 'the close is recorded with that name')
  assert.equal(editTotal().stdout, '', 'the close a person approved counts: its tasks refuse no edit')
  assert.doesNotMatch(callGraph(box, repo, 'show', {}).text, /Not closed/)

  // The same spelling as a HARNESS-TASK line that names its host, and as the task the checkout is filed under.
  const line = parseTaskLine(`HARNESS-TASK ${NAME}`)
  assert.deepEqual(line, { host: 'github.com', repo: 'acme/shop', issue: 6 }, 'the name is a HARNESS-TASK line in its form with a host')
  assert.equal(lineText(line), `HARNESS-TASK ${NAME}`)
  const filed = checkoutRecord(box, repo)
  assert.ok(filed, 'the checkout of the orchestrator is filed')
  assert.equal(filed.task.key, '6')
  assert.equal(`${record.repo}#${filed.task.issue}`, NAME, 'the checkout is filed under the task the graph is named for')
})
