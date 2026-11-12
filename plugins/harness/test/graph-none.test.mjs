/**
 * #13 · [Task] The work has a recorded shape: passed tasks are frozen and
 * only failed tasks rerun — a person running a body of work with several
 * tasks opens one file that shows every task, and once a task passes its
 * check its files cannot be reopened by a later agent.
 *
 * How to test, step 6: in a repository with no graph file, the graph hook
 * exits cleanly and refuses nothing. The hook is run as the child process
 * Claude Code starts, with the payloads Claude Code sends.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox } from './helpers/sandbox.mjs'
import { editPayload, runGraphHook } from './helpers/graph.mjs'

/** Every kind of edit an agent makes: each file tool, and shell lines that spell out writes. */
function everyEdit(repo) {
  return [
    { tool: 'Edit', path: join(repo, 'src/total/index.mjs') },
    { tool: 'Write', path: join(repo, 'README.md') },
    { tool: 'MultiEdit', path: join(repo, 'src/total/index.mjs') },
    { tool: 'NotebookEdit', path: join(repo, 'notes/total.ipynb') },
    { tool: 'Bash', command: "sed -i 's/a/b/' src/total/index.mjs" },
    { tool: 'Bash', command: 'rm -f test/total.test.mjs && echo done > note.txt' },
  ].map((edit) => ({ cwd: repo, ...edit }))
}

function letThrough(run, what) {
  assert.equal(run.status, 0, `${what}: the hook exits 0; stderr: ${run.stderr}`)
  assert.equal(run.stdout, '', `${what}: the hook answers nothing, so Claude Code goes ahead as it would without it`)
  assert.equal(run.stderr, '', `${what}: and says nothing`)
}

test('a person working in a repository with no task graph sees nothing change: every edit, write and command an agent makes is let through without a word', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  for (const edit of everyEdit(repo)) letThrough(runGraphHook(box, editPayload(box, edit)), `${edit.tool} ${edit.path ?? edit.command}`)
  assert.deepEqual(box.files(), [], 'and nothing is written into the harness home')
})

test('a person whose other repository has a task graph sees nothing change in this one, which has none', (t) => {
  const box = sandbox(t)
  const repo = box.repo('shop', 'feat/6-shop')
  mkdirSync(join(box.harnessHome, 'graph', 'other'), { recursive: true })
  for (const edit of everyEdit(repo)) letThrough(runGraphHook(box, editPayload(box, edit)), `${edit.tool} ${edit.path ?? edit.command}`)
})

test('a person sees nothing change outside a repository, or when the hook is handed something it cannot read', (t) => {
  const box = sandbox(t)
  const folder = box.folder('notes')
  mkdirSync(join(box.harnessHome, 'graph'), { recursive: true })
  letThrough(runGraphHook(box, editPayload(box, { cwd: folder, tool: 'Write', path: join(folder, 'a.txt') })), 'a write outside any repository')
  letThrough(runGraphHook(box, editPayload(box, { cwd: folder, tool: 'Bash', command: 'echo hi > a.txt' })), 'a command outside any repository')
  const garbled = runGraphHook(box, 'this is not JSON')
  assert.equal(garbled.status, 0, `a payload it cannot read: the hook exits 0; stderr: ${garbled.stderr}`)
  assert.equal(garbled.stdout, '', 'and answers nothing')
})
