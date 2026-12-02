/**
 * #7 · [Task] Every finished task leaves a receipt of how it was produced: a
 * person can compare two runs of the same task count for count.
 * #10 · [Task] A new session inherits the state of the task, not a retelling:
 * a person who opens a new session on a task in progress finds the agent
 * already knows the step, decisions, failures and pending approvals.
 *
 * Settled by the orchestrator at the default, 2026-11-11: the owner and the
 * repository in the path of a receipt and of a state are in lower case,
 * since GitHub treats `Acme/Shop` and `acme/shop` as one repository. A folder
 * written in mixed case before that is still found and read.
 *
 * Folder names are read back from the disk with `readdir`, which gives each
 * name as it was made, so these tests say the same on a disk that tells
 * letter case apart and on one that does not.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { sandbox, stopPayload } from './helpers/sandbox.mjs'
import { recordState, runHook } from './helpers/state-server.mjs'
import { Transcript, transcriptPaths } from './helpers/transcript.mjs'

const FIRST = '11111111-aaaa-4bbb-8ccc-000000000001'
const SECOND = '11111111-aaaa-4bbb-8ccc-000000000002'
const BRANCH = 'feat/41-rename-receipt'

/** A checkout in the folder `folder` whose remote spells the repository `spelled`. */
function checkout(box, folder, spelled) {
  const repo = box.repo(folder, BRANCH)
  box.git(repo, 'remote', 'add', 'origin', `https://github.com/${spelled}.git`)
  return repo
}

/** A session that did some work in `repo` stops, and its receipt is written. */
function stopIn(box, repo, sessionId) {
  const paths = transcriptPaths(join(box.projects, 'project'), sessionId)
  new Transcript({ sessionId, cwd: repo, branch: BRANCH }).prompt('rename the command').bash('git status', { result: 'clean' }).say('Done.').write(paths.main)
  const run = box.hook(stopPayload({ sessionId, transcriptPath: paths.main, cwd: repo }))
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout, '')
}

/** What the state hook hands a session starting in `cwd`, or `null`. */
function startContext(box, cwd, sessionId) {
  const run = runHook(box, { session_id: sessionId, transcript_path: join(box.projects, 'project', `${sessionId}.jsonl`), cwd, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-test-model-1' })
  assert.equal(run.status, 0, run.stderr)
  return run.stdout ? JSON.parse(run.stdout).hookSpecificOutput.additionalContext : null
}

/** Every file of `kind` under the harness home, by its path as the disk spells it. */
const filesOf = (box, kind) => box.files().filter((file) => file.startsWith(`${kind}/`) && file.endsWith('.json'))

/** Give the folder `<dir>/<from>` the name `to`, by way of a third name, so a change of letter case alone is made on any disk. */
function respell(dir, from, to) {
  renameSync(join(dir, from), join(dir, `${to}.respelled`))
  renameSync(join(dir, `${to}.respelled`), join(dir, to))
}

test('a person whose two checkouts spell the repository Acme/Shop and acme/shop finds one receipt and one state for the task, filed in lower case', async (t) => {
  const { receiptPath } = await import('../lib/receipt.mjs')
  const { statePath } = await import('../lib/state.mjs')
  const box = sandbox(t)
  const home = box.harnessHome

  for (const spelled of ['github.com/Acme/Shop', 'github.com/acme/shop', 'github.com/ACME/SHOP']) {
    assert.equal(receiptPath(home, spelled, '41'), join(home, 'receipts', 'github.com', 'acme', 'shop', '41.json'), spelled)
    assert.equal(statePath(home, spelled, '41'), join(home, 'state', 'github.com', 'acme', 'shop', '41.json'), spelled)
  }
  assert.equal(receiptPath(home, 'Acme/Shop', '41'), join(home, 'receipts', 'acme', 'shop', '41.json'), 'work filed by owner and name alone, with no host')
  assert.equal(statePath(home, 'Acme/Shop', '41'), join(home, 'state', 'acme', 'shop', '41.json'))
  assert.equal(receiptPath(home, 'Shop', '41'), join(home, 'receipts', 'Shop', '41.json'), 'a repository with no remote is named for its folder, as the folder is spelled')
  assert.equal(statePath(home, 'Shop', '41'), join(home, 'state', 'Shop', '41.json'))

  const mixed = checkout(box, 'shop-mixed', 'Acme/Shop')
  const lower = checkout(box, 'shop-lower', 'acme/shop')
  stopIn(box, mixed, FIRST)
  recordState(box, mixed, 'decision', 'Keep the old name as an alias', { sessionId: FIRST })
  stopIn(box, lower, SECOND)
  recordState(box, lower, 'step', 'Renaming the command', { sessionId: SECOND })

  assert.deepEqual(filesOf(box, 'receipts'), ['receipts/github.com/acme/shop/41.json'], 'one receipt, in lower case')
  assert.deepEqual(box.readReceipt('receipts/github.com/acme/shop/41.json').session_ids.sort(), [FIRST, SECOND], 'and it holds the work of both checkouts')
  assert.deepEqual(filesOf(box, 'state'), ['state/github.com/acme/shop/41.json'], 'one state, in lower case')
  const context = startContext(box, mixed, FIRST)
  assert.match(context, /^1\. Keep the old name as an alias$/m, 'a session in either checkout is handed what the other recorded')
  assert.match(context, /Renaming the command/)
})

test('a person whose receipts and state were filed in mixed case before still finds them: the folder is read and added to, and nothing is filed beside it', async (t) => {
  const { receiptPath } = await import('../lib/receipt.mjs')
  const { statePath } = await import('../lib/state.mjs')
  const box = sandbox(t)
  const home = box.harnessHome
  const repo = checkout(box, 'shop', 'acme/shop')
  stopIn(box, repo, FIRST)
  recordState(box, repo, 'decision', 'Keep the old name as an alias', { sessionId: FIRST })
  // As an earlier version filed them for a remote spelled Acme/Shop.
  for (const kind of ['receipts', 'state']) {
    respell(join(home, kind, 'github.com', 'acme'), 'shop', 'Shop')
    respell(join(home, kind, 'github.com'), 'acme', 'Acme')
  }
  assert.deepEqual(readdirSync(join(home, 'receipts', 'github.com')), ['Acme'])

  assert.equal(receiptPath(home, 'github.com/acme/shop', '41'), join(home, 'receipts', 'github.com', 'Acme', 'Shop', '41.json'), 'the receipt is looked for where it is')
  assert.equal(statePath(home, 'github.com/acme/shop', '41'), join(home, 'state', 'github.com', 'Acme', 'Shop', '41.json'), 'and so is the state')

  stopIn(box, repo, SECOND)
  recordState(box, repo, 'step', 'Renaming the command', { sessionId: SECOND })

  assert.deepEqual(filesOf(box, 'receipts'), ['receipts/github.com/Acme/Shop/41.json'], 'no second receipt beside it')
  assert.deepEqual(box.readReceipt('receipts/github.com/Acme/Shop/41.json').session_ids.sort(), [FIRST, SECOND], 'the earlier work is still there, with the new')
  assert.deepEqual(filesOf(box, 'state'), ['state/github.com/Acme/Shop/41.json'], 'no second state beside it')
  const state = JSON.parse(readFileSync(join(home, 'state', 'github.com', 'Acme', 'Shop', '41.json'), 'utf8'))
  assert.deepEqual(state.decisions.map((entry) => entry.text), ['Keep the old name as an alias'], 'the earlier decision is still there')
  assert.equal(state.current_step.text, 'Renaming the command')
  assert.match(startContext(box, repo, SECOND), /^1\. Keep the old name as an alias$/m, 'and a new session is handed it')
  const shown = box.command(repo, ['--offline'])
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^- Sessions: 2, /m, 'and the receipt command shows it')

  // Only a folder of the same name in other letter case is the repository's.
  const apart = join(box.root, 'apart')
  mkdirSync(join(apart, 'receipts', 'github.com', 'Acme', 'Shop'), { recursive: true })
  mkdirSync(join(apart, 'receipts', 'github.com', 'acme.other'), { recursive: true })
  assert.equal(receiptPath(apart, 'github.com/acme.other/shop', '41'), join(apart, 'receipts', 'github.com', 'acme.other', 'shop', '41.json'), 'a folder of another name is never taken for it')
})

/**
 * A disk that tells letter case apart, stood in for by the list of the files
 * on it: the disk the tests run on may be one that does not, where `Acme` and
 * `acme` cannot both be made.
 */
const diskHolding = (files) => ({
  foldersIn: (dir) => [...new Set(files.filter((file) => file.startsWith(dir + sep)).map((file) => file.slice(dir.length + 1).split(sep)).filter((parts) => parts.length > 1).map((parts) => parts[0]))],
  isFile: (path) => files.includes(path),
})

test('a person on a disk that tells letter case apart, who has a mixed-case folder from before and a lower-case one beside it, still finds every task filed in either', async (t) => {
  const { taskFolder } = await import('../lib/receipt-place.mjs')
  const { receiptPath } = await import('../lib/receipt.mjs')
  const { statePath } = await import('../lib/state.mjs')
  const box = sandbox(t)
  const home = join(box.root, 'a-harness-home-that-is-not-on-the-disk')

  for (const kind of ['receipts', 'state']) {
    const at = (...parts) => join(home, kind, 'github.com', ...parts)
    const folderOf = (task, disk) => taskFolder(home, kind, 'github.com/Acme/Shop', `${task}.json`, disk)

    // The owner is held in both spellings, by two repositories of it: the lower-case folder holds another repository only.
    let disk = diskHolding([at('Acme', 'Shop', '41.json'), at('acme', 'other', '5.json')])
    assert.equal(folderOf('41', disk), at('Acme', 'Shop'), `${kind}: the task filed in mixed case before is found where it is`)
    assert.equal(folderOf('42', disk), at('Acme', 'Shop'), `${kind}: and a new task is added to the folder the repository has, not filed beside it`)

    // Both folders are there, each holding another task of the repository.
    disk = diskHolding([at('Acme', 'Shop', '41.json'), at('acme', 'shop', '7.json')])
    assert.equal(folderOf('41', disk), at('Acme', 'Shop'), `${kind}: the task in the mixed-case folder is still found`)
    assert.equal(folderOf('7', disk), at('acme', 'shop'), `${kind}: and so is the one in the lower-case folder`)
    assert.equal(folderOf('8', disk), at('acme', 'shop'), `${kind}: a new task goes to the lower-case folder`)

    // Both hold the same task: the lower-case one is read. The other is left as it is; nothing merges the two.
    disk = diskHolding([at('Acme', 'Shop', '41.json'), at('acme', 'shop', '41.json')])
    assert.equal(folderOf('41', disk), at('acme', 'shop'), `${kind}: of two files of one task, the lower-case one is read`)
  }

  // The same on the disk itself, where it tells letter case apart; where it does not, both cannot be there and nothing can be lost.
  const real = box.harnessHome
  const legacy = join(real, 'receipts', 'github.com', 'Acme', 'Shop')
  mkdirSync(legacy, { recursive: true })
  writeFileSync(join(legacy, '41.json'), '{}\n')
  mkdirSync(join(real, 'receipts', 'github.com', 'acme', 'other'), { recursive: true })
  writeFileSync(join(real, 'receipts', 'github.com', 'acme', 'other', '5.json'), '{}\n')
  const owners = readdirSync(join(real, 'receipts', 'github.com')).sort()
  if (owners.length === 2) {
    assert.equal(receiptPath(real, 'github.com/acme/shop', '41'), join(legacy, '41.json'), 'on this disk, which tells letter case apart, the mixed-case receipt is still found')
  } else {
    assert.deepEqual(owners, ['Acme'], 'this disk does not tell letter case apart: there is one folder, and both repositories are in it')
    assert.equal(receiptPath(real, 'github.com/acme/shop', '41'), join(legacy, '41.json'))
  }
  assert.equal(statePath(real, 'github.com/acme/shop', '41'), join(real, 'state', 'github.com', 'acme', 'shop', '41.json'), 'a state nobody recorded yet is started in lower case')
})
