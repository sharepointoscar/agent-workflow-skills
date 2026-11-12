/**
 * #13 · [Task] The work has a recorded shape: passed tasks are frozen and
 * only failed tasks rerun — a verification belongs to the commit it was made
 * on (scope added by Bear, 2026-11-11).
 *
 * How to test, step 7: a person changes a file owned by a verified node. It
 * shows needs review, naming the file and the commit it was verified on.
 *
 * How to test, step 8 (negative): reporting the node verified again without
 * rerunning its checks is refused. Once they rerun, it passes again on the
 * new commit, and the earlier pass is kept as history.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BUILDER, callGraph, canStart, node, readGraphFile, reVerify, tryEdit, verified, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'

const SHAPE = [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })]

/** The graph declared in `shop`, #13 started, verified and passed in its own worktree. */
function passed(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  const { commit } = verified(box, w13, 'total')
  const answer = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(answer.isError, false, answer.text)
  return { box, repo, w13, commit, pass: readGraphFile(box, 'shop', '6').nodes[0].runs[0].passes[0] }
}

/** A person changes or adds `file` in `dir` with an editor, outside any agent: no hook sees it. */
function personWrites(dir, file, text) {
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  writeFileSync(join(dir, file), text)
}

test('a person can see when a passed task needs review: a file it owns changed after the commit it passed on, and it says which file and which commit', (t) => {
  const { box, repo, w13, commit, pass } = passed(t)
  const short = commit.slice(0, 7)
  assert.match(callGraph(box, repo, 'show', {}).text, /#13 · "The total is shown": passed/)

  personWrites(w13, 'src/total/index.mjs', 'export const total = (items) => items.length\n')
  const uncommitted = callGraph(box, repo, 'show', {}).text
  assert.match(uncommitted, /#13 · "The total is shown": needs_review/)
  assert.match(uncommitted, new RegExp(`"src/total/index\\.mjs" changed after commit ${short}, which it passed on`))
  assert.match(uncommitted, /its check reruns before it passes again/)
  assert.deepEqual(canStart(uncommitted), [14], 'a task that waits on it does not start while it needs review')

  box.git(w13, 'add', 'src/total/index.mjs')
  box.git(w13, 'commit', '-q', '-m', 'a person changes the total')
  personWrites(w13, 'test/total.test.mjs', '// a person adds a note\n')
  const committed = callGraph(box, repo, 'show', {}).text
  assert.match(committed, /#13 · "The total is shown": needs_review/)
  assert.match(committed, new RegExp(`"src/total/index\\.mjs" and "test/total\\.test\\.mjs" changed after commit ${short}, which it passed on`))

  const agent = tryEdit(box, { sessionId: BUILDER, cwd: w13, tool: 'Edit', path: join(w13, 'src/total/index.mjs') })
  assert.ok(agent.denied, 'an agent still cannot change the files of a task that needs review')
  assert.match(agent.denied, /is owned by #13 · "The total is shown"/)
  assert.match(agent.denied, /needs review/)

  const kept = readGraphFile(box, 'shop', '6').nodes[0].runs[0].passes
  assert.deepEqual(kept, [pass], 'the pass is kept as it was recorded')
})

test('a person can trust that a task that needs review passes again only once its checks rerun: a pass reported without them is refused, and the rerun passes on the new commit with the earlier pass kept', (t) => {
  const { box, repo, w13, commit, pass } = passed(t)
  personWrites(w13, 'src/total/index.mjs', 'export const total = (items) => items.length\n')
  box.git(w13, 'add', 'src/total/index.mjs')
  box.git(w13, 'commit', '-q', '-m', 'a person changes the total')
  const head = box.git(w13, 'rev-parse', 'HEAD')

  const again = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(again.isError, true, again.text)
  assert.match(again.text, /#13 · "The total is shown" cannot pass: the check of issue #13 is \w+, not verified/)
  assert.match(again.text, /Nothing was recorded\./)
  assert.equal(readGraphFile(box, 'shop', '6').nodes[0].runs[0].passes.length, 1)

  reVerify(box, w13, 'total')
  const rerun = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(rerun.isError, false, rerun.text)
  assert.match(rerun.text, new RegExp(`passed again on commit ${head.slice(0, 7)}`))
  const passes = readGraphFile(box, 'shop', '6').nodes[0].runs[0].passes
  assert.equal(passes.length, 2)
  assert.deepEqual(passes[0], pass, 'the earlier pass is kept as history')
  assert.equal(passes[0].commit, commit)
  assert.equal(passes[1].commit, head)
  assert.match(callGraph(box, repo, 'show', {}).text, new RegExp(`#13 · "The total is shown": passed\\n  passed on commit ${head.slice(0, 7)}`))
})
