/**
 * #13 · [Task] The work has a recorded shape: passed tasks are frozen and
 * only failed tasks rerun — two running tasks never own the same file.
 *
 * How to test, step 5 (negative): an agent edits a file owned by a task
 * still running in another worktree. The edit is refused. No two tasks of a
 * graph are declared owning the same file, and a task does not start while
 * a running task of another graph of the repository owns one of its files.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { BUILDER, ORCHESTRATOR, callGraph, graphFile, node, tryEdit, worktree } from './helpers/graph.mjs'
import { sandbox } from './helpers/sandbox.mjs'
import { existsSync } from 'node:fs'

const SHAPE = [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })]

test('a person can trust that a running task is the only one changing its files: an edit to them from another worktree is refused, while each task edits its own', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  const w13 = worktree(box, repo, 13)
  const w14 = worktree(box, repo, 14)
  for (const issue of [13, 14]) assert.equal(callGraph(box, repo, 'start', { node: issue }).isError, false)

  const refused = [
    { cwd: w14, tool: 'Edit', path: join(w14, 'src/total/index.mjs') },
    { cwd: w14, tool: 'Bash', command: 'echo 1 > src/total/extra.mjs' },
    { cwd: repo, tool: 'Write', path: join(repo, 'test/total.test.mjs'), sessionId: ORCHESTRATOR },
  ]
  for (const attempt of refused) {
    const answer = tryEdit(box, { sessionId: BUILDER, ...attempt })
    assert.equal(answer.status, 0, answer.stderr)
    assert.ok(answer.denied, `${attempt.tool} ${attempt.path ?? attempt.command} is refused`)
    assert.match(answer.denied, /is owned by #13 · "The total is shown", which is running/)
    assert.match(answer.denied, /two running tasks never own the same file/)
  }

  const own = [
    { cwd: w13, tool: 'Edit', path: join(w13, 'src/total/index.mjs') },
    { cwd: w13, tool: 'Bash', command: 'echo 1 > test/total.test.mjs' },
    { cwd: w14, tool: 'Write', path: join(w14, 'src/basket/index.mjs') },
  ]
  for (const attempt of own) {
    const answer = tryEdit(box, { sessionId: BUILDER, ...attempt })
    assert.equal(answer.status, 0, answer.stderr)
    assert.equal(answer.stdout, '', `${attempt.tool} ${attempt.path ?? attempt.command} goes ahead in the task's own worktree: ${answer.stdout}`)
  }
})

test('a person can rely on no two tasks of a graph owning the same file: a declaration in which two tasks own files that can be the same is refused, and one whose files cannot meet is taken', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  const overlapping = [
    [['src/**'], ['src/basket/**'], /"src\/\*\*" of #13 and "src\/basket\/\*\*" of #14 can match the same file/],
    [['src/*.mjs'], ['src/total.mjs'], /"src\/\*\.mjs" of #13 and "src\/total\.mjs" of #14 can match the same file/],
    [['README.md'], ['README.md'], /"README\.md" of #13 and "README\.md" of #14 can match the same file/],
    [['docs/'], ['docs/guide.md'], /"docs\/?" of #13 and "docs\/guide\.md" of #14 can match the same file/],
    [['test/*.test.mjs'], ['test/total.test.mjs'], /can match the same file/],
    [['src/*/index.mjs'], ['src/basket/**'], /can match the same file/],
  ]
  for (const [a, b, said] of overlapping) {
    const answer = callGraph(box, repo, 'declare', { nodes: [node(13, 'total', { files: a }), node(14, 'basket', { files: b })] })
    assert.equal(answer.isError, true, `${a} and ${b}: ${answer.text}`)
    assert.match(answer.text, said)
    assert.match(answer.text, /Two tasks never own the same file/)
    assert.match(answer.text, /Nothing was declared\./)
    assert.equal(existsSync(graphFile(box, 'shop', '6')), false)
  }
  const apart = callGraph(box, repo, 'declare', { nodes: [node(13, 'total', { files: ['src/a/*.mjs', 'docs/a.md'] }), node(14, 'basket', { files: ['src/b/*.mjs', 'docs/b.md'] })] })
  assert.equal(apart.isError, false, apart.text)
})

test('a person can trust that two bodies of work never run on the same file: a task does not start while a running task of another graph of the repository owns one of its files', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: SHAPE }).isError, false)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)

  const other = join(box.root, 'shop-7')
  box.git(repo, 'worktree', 'add', '-q', '-b', 'feat/7-refunds', other)
  const declared = callGraph(box, other, 'declare', { nodes: [node(21, 'refund', { files: ['src/total/refund.mjs', 'src/refund/**'] }), node(22, 'receipt')] })
  assert.equal(declared.isError, false, declared.text)
  const blocked = callGraph(box, other, 'start', { node: 21 })
  assert.equal(blocked.isError, true, blocked.text)
  assert.match(blocked.text, /#21 · "The refund is shown" cannot start: "src\/total\/refund\.mjs" of #21 and "src\/total\/\*\*" of #13 · "The total is shown" of the task graph of issue #6 can match the same file, and #13 is running/)
  assert.match(blocked.text, /Nothing was started\./)
  const free = callGraph(box, other, 'start', { node: 22 })
  assert.equal(free.isError, false, `a task whose files no running task owns starts: ${free.text}`)
})
