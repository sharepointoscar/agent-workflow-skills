/**
 * #13 · [Task] The work has a recorded shape: passed tasks are frozen and
 * only failed tasks rerun — once a task passes its check, a later agent
 * cannot reopen its files.
 *
 * How to test, step 2: mark one task passed, then have an agent edit a file
 * that task owns. The edit is refused, and the message names the task and
 * its issue. A task passes only from the verified check of its issue (#14),
 * never on an agent's word, and files no task owns stay free to edit.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { Work, agreedCheck } from './helpers/check.mjs'
import { BUILDER, callGraph, canStart, node, nodeContract, readGraphFile, tryEdit, verified, worktree } from './helpers/graph.mjs'

const SHAPE = [node(13, 'total'), node(14, 'basket'), node(15, 'checkout', { depends_on: [13, 14] })]
const short = (sha) => sha.slice(0, 7)

/** The graph declared in `shop`, and #13 started in its own worktree. */
function started(t) {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  const declared = callGraph(box, repo, 'declare', { nodes: SHAPE })
  assert.equal(declared.isError, false, declared.text)
  const w13 = worktree(box, repo, 13)
  const start = callGraph(box, repo, 'start', { node: 13 })
  assert.equal(start.isError, false, start.text)
  assert.match(start.text, /#13 · "The total is shown" is running\./)
  return { box, repo, w13 }
}

test('a person can trust that a task passes only on the verified check of its issue: before the check is verified, the pass is refused and nothing is recorded', (t) => {
  const { box, repo, w13 } = started(t)
  const unchecked = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(unchecked.isError, true, unchecked.text)
  assert.match(unchecked.text, /#13 · "The total is shown" cannot pass: no check is declared for issue #13/)

  agreedCheck(box, w13, nodeContract('total'), { sessionId: BUILDER })
  new Work(box, w13, { sessionId: BUILDER, branch: 'wt/13-work' }).run(nodeContract('total').test_command, { ok: false })
  const early = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(early.isError, true, early.text)
  assert.match(early.text, /#13 · "The total is shown" cannot pass: the check of issue #13 is building, not verified/)
  assert.match(early.text, /Nothing was recorded\./)
  assert.deepEqual(readGraphFile(box, 'shop', '6').nodes[0].runs[0].passes, [])

  const waiting = callGraph(box, repo, 'pass', { node: 14 })
  assert.equal(waiting.isError, true, waiting.text)
  assert.match(waiting.text, /#14 · "The basket is shown" has not started/)
})

test('a person can count on a passed task staying as it passed: an edit to a file it owns is refused in every checkout of the repository, naming the task and its issue', (t) => {
  const { box, repo, w13 } = started(t)
  const { commit } = verified(box, w13, 'total')

  const passed = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(passed.isError, false, passed.text)
  assert.match(passed.text, new RegExp(`#13 · "The total is shown" passed on commit ${short(commit)}`))
  const recorded = readGraphFile(box, 'shop', '6').nodes[0].runs[0].passes[0]
  assert.equal(recorded.commit, commit, 'the pass records the commit the check was verified on')
  assert.equal(recorded.clean, true, 'and that the tree was clean')

  const shown = callGraph(box, repo, 'show')
  assert.match(shown.text, /#13 · "The total is shown": passed/)
  assert.deepEqual(canStart(shown.text), [14], `#15 still waits for #14:\n${shown.text}`)

  const w14 = worktree(box, repo, 14)
  const attempts = [
    { cwd: repo, tool: 'Edit', path: join(repo, 'src/total/index.mjs') },
    { cwd: w14, tool: 'Write', path: join(w14, 'src/total/new.mjs') },
    { cwd: w14, tool: 'Bash', command: 'echo 1 > src/total/index.mjs' },
    { cwd: w13, tool: 'MultiEdit', path: join(w13, 'test/total.test.mjs') },
    { cwd: w13, tool: 'NotebookEdit', path: join(w13, 'src/total/sheet.ipynb') },
  ]
  for (const attempt of attempts) {
    const answer = tryEdit(box, { ...attempt, sessionId: BUILDER })
    assert.equal(answer.status, 0, answer.stderr)
    assert.ok(answer.denied, `${attempt.tool} ${attempt.path ?? attempt.command} is refused`)
    assert.match(answer.denied, /is owned by #13 · "The total is shown"/, 'the refusal names the task and its issue')
    assert.match(answer.denied, new RegExp(`passed its check on commit ${short(commit)}`))
    assert.match(answer.denied, /only a person reopens it/)
  }
})

test('a person can count on a passed task staying frozen when an agent spells the path of its file in other letter case, on a disk that does not tell case apart', (t) => {
  const { box, repo, w13 } = started(t)
  verified(box, w13, 'total')
  assert.equal(callGraph(box, repo, 'pass', { node: 13 }).isError, false)
  // Where the disk tells case apart, SRC/total/index.mjs is another, new file that no task owns, and letting it through is right.
  if (!existsSync(join(w13, 'SRC/total/index.mjs'))) return t.skip('this disk tells letter case apart, so the other spelling names another file')

  const attempts = [
    { cwd: w13, tool: 'Edit', path: join(w13, 'SRC/total/index.mjs') },
    { cwd: w13, tool: 'Write', path: join(w13, 'src/Total/index.mjs') },
    { cwd: w13, tool: 'Bash', command: 'echo x >> SRC/total/index.mjs' },
  ]
  for (const attempt of attempts) {
    const answer = tryEdit(box, { ...attempt, sessionId: BUILDER })
    assert.equal(answer.status, 0, answer.stderr)
    assert.ok(answer.denied, `${attempt.tool} ${attempt.path ?? attempt.command} changes a frozen file, and is refused`)
    assert.match(answer.denied, /is owned by #13 · "The total is shown"/)
  }
})

test('a person can keep working on everything else: files no task owns, files of a task that has not started, and commands that only read stay free', (t) => {
  const { box, repo, w13 } = started(t)
  verified(box, w13, 'total')
  assert.equal(callGraph(box, repo, 'pass', { node: 13 }).isError, false)
  const w14 = worktree(box, repo, 14)
  const free = [
    { cwd: repo, tool: 'Edit', path: join(repo, 'README.md') },
    { cwd: repo, tool: 'Write', path: join(repo, 'note.txt') },
    { cwd: w14, tool: 'Edit', path: join(w14, 'src/basket/index.mjs') },
    { cwd: w14, tool: 'Bash', command: 'cat src/total/index.mjs && ls src' },
    { cwd: w14, tool: 'Bash', command: 'echo 1 > src/totals.txt' },
  ]
  for (const attempt of free) {
    const answer = tryEdit(box, { ...attempt, sessionId: BUILDER })
    assert.equal(answer.status, 0, answer.stderr)
    assert.equal(answer.stdout, '', `${attempt.tool} ${attempt.path ?? attempt.command} goes ahead: ${answer.stdout}`)
  }
})
