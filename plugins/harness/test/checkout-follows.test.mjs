/**
 * #20 · [Task] A checkout keeps the task it was filed under, whatever its
 * branch is renamed to: a person can trust that a task's limits and records
 * follow the work, not its label. Renaming the branch or detaching HEAD does
 * not give an agent a fresh check record or an unfiled receipt.
 *
 * Steps 1 and 2, where the other records are read: checks, task state,
 * receipts and the task graph take the task from the checkout's record, not
 * from the name of HEAD's branch, until a person moves the checkout.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { transcriptOf } from './helpers/check.mjs'
import { callGraph, editPayload, node, tryEdit, verified, worktree } from './helpers/graph.mjs'
import { sandbox, stopPayload } from './helpers/sandbox.mjs'
import { recordState } from './helpers/state-server.mjs'
import { atTheLimit, edit, runRoundsHook } from './helpers/rounds.mjs'

const PATIENT = { HARNESS_GIT_TIMEOUT_MS: '60000' }

/** The lines the receipt hook wrote to the error log: work it could file under no task is one of them. */
function receiptErrors(box) {
  const file = join(box.harnessHome, 'logs', 'errors.log')
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.hook === 'receipt') : []
}

/** End the turn of the agent of `work` the way Claude Code does, with the receipt hook. */
function receiptStop(box, work) {
  const run = box.hook(stopPayload({ sessionId: work.sessionId, transcriptPath: transcriptOf(box, work.sessionId), cwd: work.repo }), PATIENT)
  assert.equal(run.status, 0, run.stderr)
}

test("a person can rely on a renamed branch keeping its task's check and state: the check shown is the task's, and what an agent records is filed under it", (t) => {
  const { box, repo, builder } = atTheLimit(t)
  box.git(repo, 'branch', '-m', 'scratch')
  builder.t.branch = 'scratch'

  const shown = builder.call('show')
  assert.equal(shown.isError, false, shown.text)
  assert.doesNotMatch(shown.text, /No check is declared/, `the renamed checkout is not a task with no check: ${shown.text}`)
  assert.match(shown.text, /issue #19/, 'it is shown the check of the task it was filed under')

  recordState(box, repo, 'decision', 'Keep the total in cents')
  const files = box.files()
  assert.ok(files.includes('state/shop/19.json'), `what is recorded is filed under the task: ${files.join(', ')}`)
  assert.equal(files.some((file) => /scratch/.test(file)), false, `and nothing is filed under the new name: ${files.join(', ')}`)
})

test("a person can rely on a renamed branch's work staying on its task's receipt: the turn's receipt is the task's, and none is filed under the new name", (t) => {
  const { box, repo, builder } = atTheLimit(t)
  box.git(repo, 'branch', '-m', 'scratch')
  builder.t.branch = 'scratch'
  builder.run('node --test test/total.test.mjs', { ok: false })

  receiptStop(box, builder)
  const receipts = box.receiptFiles()
  assert.ok(receipts.includes('receipts/shop/19.json'), `the work is on the receipt of the task: ${receipts.join(', ')}`)
  assert.equal(receipts.some((file) => /scratch/.test(file)), false, `and no receipt is filed under the new name: ${receipts.join(', ')}`)
})

test('a person can rely on work done on a detached HEAD being on the receipt of the task the checkout was filed under: nothing done there goes unfiled', (t) => {
  const { box, repo, builder } = atTheLimit(t)
  box.git(repo, 'checkout', '-q', '--detach')
  builder.t.branch = 'HEAD'
  assert.ok(edit(box, builder, 'src/total.mjs', { person: 'approves' }).ran, 'a person approves the held change, and it is made')

  receiptStop(box, builder)
  const receipt = box.readReceipt('receipts/shop/19.json')
  assert.equal(receipt.tools.Edit, 4, `the build, both repairs and the change made with HEAD detached are all on it: ${JSON.stringify(receipt.tools)}`)
  assert.deepEqual(receiptErrors(box).map((entry) => entry.error), [], 'and the receipt hook left nothing unfiled')
})

test("a person can trust that a running task's files are changed only in its own checkout: a checkout filed under another task that renames its branch for the running task's issue is still refused, and the task's own checkout is not", (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total'), node(14, 'basket')] }).isError, false)
  const w13 = worktree(box, repo, 13)
  const w14 = worktree(box, repo, 14)
  for (const issue of [13, 14]) assert.equal(callGraph(box, repo, 'start', { node: issue }).isError, false)
  // The first change by a file tool in each worktree files it under its issue, as a builder's first edit does.
  for (const [dir, name] of [[w13, 'total'], [w14, 'basket']]) assert.equal(runRoundsHook(box, editPayload(box, { cwd: dir, path: join(dir, 'src', name, 'index.mjs') })).held, null)

  box.git(w14, 'branch', '-m', 'fix/13-take-over')
  const taken = tryEdit(box, { cwd: w14, tool: 'Edit', path: join(w14, 'src', 'total', 'index.mjs') })
  assert.equal(taken.status, 0, taken.stderr)
  assert.ok(taken.denied, `a branch named for issue 13 does not make issue 14's checkout #13's: ${taken.stdout}`)
  assert.match(taken.denied, /is owned by #13 · "The total is shown", which is running/)

  box.git(w13, 'branch', '-m', 'scratch')
  const own = tryEdit(box, { cwd: w13, tool: 'Edit', path: join(w13, 'src', 'total', 'index.mjs') })
  assert.equal(own.status, 0, own.stderr)
  assert.equal(own.denied, null, `the checkout filed under issue 13 is still its own, whatever its branch is called: ${own.denied}`)
})

test('a person can see that a passed task needs review after its branch is renamed: a change made after the pass still shows, naming the file', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  const w13 = worktree(box, repo, 13)
  // The first change by a file tool in the worktree files it under issue 13, as a builder's first edit does.
  assert.equal(runRoundsHook(box, editPayload(box, { cwd: w13, path: join(w13, 'src', 'total', 'index.mjs') })).held, null)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  const { commit } = verified(box, w13, 'total')
  const passed = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(passed.isError, false, passed.text)

  box.git(w13, 'branch', '-m', 'scratch')
  const file = join(w13, 'src', 'total', 'index.mjs')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, 'export const total = (items) => items.length\n')
  const shown = callGraph(box, repo, 'show', {}).text
  assert.match(shown, /#13 · "The total is shown": needs_review/, `the change after the pass shows: ${shown}`)
  assert.match(shown, new RegExp(`"src/total/index\\.mjs" changed after commit ${commit.slice(0, 7)}, which it passed on`))
})

// QA ruling 5: the graph finds a node's checkout by the record of the checkout, not by its branch.
test('a person can pass a task whose branch was renamed after it was verified: the graph reads its work in the checkout filed under it, and a checkout of another task that checks out its branch is not taken for it', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  assert.equal(callGraph(box, repo, 'declare', { nodes: [node(13, 'total')] }).isError, false)
  const w13 = worktree(box, repo, 13)
  assert.equal(runRoundsHook(box, editPayload(box, { cwd: w13, path: join(w13, 'src', 'total', 'index.mjs') })).held, null)
  assert.equal(callGraph(box, repo, 'start', { node: 13 }).isError, false)
  verified(box, w13, 'total')

  box.git(w13, 'branch', '-m', 'scratch')
  // The first checkout, filed under issue 6 by its first change, then checks out a new branch of the old name.
  assert.equal(runRoundsHook(box, editPayload(box, { cwd: repo, path: join(repo, 'src', 'shop.mjs') })).held, null)
  box.git(repo, 'checkout', '-q', '-b', 'wt/13-work')
  const passed = callGraph(box, repo, 'pass', { node: 13 })
  assert.equal(passed.isError, false, `the renamed checkout is still the node's: ${passed.text}`)
  assert.match(callGraph(box, repo, 'show', {}).text, /#13 · "The total is shown": passed/)
})
