/**
 * Where the nodes of a task graph stand now, and which node owns a file.
 *
 * What a node's runs record (`lib/graph.mjs`) is read against git here: a
 * node is found by the checkout of its branch, and a file an agent is about
 * to change is matched against the files the nodes of every open graph of
 * its repository own.
 */

import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { inFiles } from './check.mjs'
import { changedSince } from './check-tree.mjs'
import { git, repoContext, workTreeOf } from './git.mjs'
import { graphView, graphsOf, recordedState, standingPass } from './graph.mjs'
import { issueFromBranch } from './task.mjs'

/**
 * Every checkout of the repository `root` is part of: `{ path, head, branch }`
 * each, as `git worktree list` gives them, or `[]` when git cannot say.
 */
export function checkoutsOf(root) {
  const out = root ? git(root, 'worktree', 'list', '--porcelain') : null
  if (!out) return []
  return out.split(/\n\n+/).map((block) => {
    const entry = { path: null, head: null, branch: null }
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) entry.path = line.slice('worktree '.length)
      else if (line.startsWith('HEAD ')) entry.head = line.slice('HEAD '.length)
      else if (line.startsWith('branch refs/heads/')) entry.branch = line.slice('branch refs/heads/'.length)
    }
    return entry
  }).filter((entry) => entry.path)
}

/** The checkout of the repository `root` is part of that has `branch` checked out, or `null`. */
export function checkoutOf(root, branch) {
  return checkoutsOf(root).find((entry) => entry.branch === branch)?.path ?? null
}

/**
 * The files `node` owns that changed after the commit of the pass that
 * stands for it: `{ changed, lost }`. They are read in the checkout of the
 * branch it passed on, committed or not, and new files git does not ignore;
 * with no such checkout, on that branch. `lost` says the commit it passed on
 * is not in the repository any more, so nothing can be compared with it. A
 * branch that is gone leaves nothing to compare, and nothing is said to have
 * changed. `root` is any checkout of the repository.
 */
export function changedAfterPass(node, root) {
  const passed = standingPass(node)
  const none = { changed: [], lost: false }
  if (!passed?.commit || !passed.branch || !root) return none
  if (git(root, 'cat-file', '-e', `${passed.commit}^{commit}`) === null) return { changed: [], lost: true }
  const checkout = checkoutOf(root, passed.branch)
  let files
  if (checkout) files = changedSince(checkout, passed.commit)
  else {
    const branch = `refs/heads/${passed.branch}`
    if (git(root, 'rev-parse', '--verify', '--quiet', branch) === null) return none
    const out = git(root, 'diff', '--name-only', '--no-renames', '-z', passed.commit, branch)
    files = out === null ? null : out.split('\0').filter(Boolean)
  }
  if (files === null) return { changed: [], lost: true }
  return { changed: files.filter((file) => inFiles(node.files, file)).sort(), lost: false }
}

/**
 * Where `node` stands now: `{ state, changed, lost }`. It is the state its
 * runs record (see the top of `lib/graph.mjs`), except that a passed node a
 * file of which changed after the commit it passed on, or whose commit is
 * gone, is `needs_review`: its check reruns before it passes again. `root`
 * is any checkout of the repository; without one, the recorded state stands.
 */
export function liveStatus(node, root) {
  const state = recordedState(node)
  if (state !== 'passed') return { state, changed: [], lost: false }
  const after = changedAfterPass(node, root)
  return { state: after.changed.length || after.lost ? 'needs_review' : 'passed', ...after }
}

/** The state of `node` now, as `liveStatus()` reads it. */
export const liveState = (node, root) => liveStatus(node, root).state

/** Whether a node in `state` has passed, whether or not its files changed since: its label and its files are then as it passed. */
export const hasPassed = (state) => state === 'passed' || state === 'needs_review'

/** `graphView()` with every node as it is now, in the repository of the checkout `root`. */
export const liveView = (record, root) => graphView(record, (node) => liveStatus(node, root))

/**
 * `path` as the file system names it, with every link on the way resolved:
 * the part of it that is there is resolved, and the rest, a file that does
 * not exist yet, is put back on. Git names the top of a checkout this way,
 * so a path is only compared with one named the same way.
 */
export function realOf(path) {
  let there = path
  const rest = []
  while (!existsSync(there)) {
    const up = dirname(there)
    if (up === there) return path
    rest.unshift(basename(there))
    there = up
  }
  try {
    return join(realpathSync(there), ...rest)
  } catch {
    return path
  }
}

/** The checkout that holds `path`, a file that may not exist yet: the nearest folder above it that is there, and its work tree. */
function checkoutHolding(path) {
  let there = path
  while (!existsSync(there)) {
    const up = dirname(there)
    if (up === there) return null
    there = up
  }
  return workTreeOf(there)
}

/**
 * The nodes of the open graphs of the repository that holds `path` that own
 * it: `{ record, node, state, changed, lost, pass, file, ctx, ownCheckout }`
 * each (`state`, `changed` and `lost` as `liveStatus()` gives them), where
 * `file` is the path from the top of the repository and `ownCheckout` says
 * whether the checkout that holds `path` is on a branch named for the issue
 * of the node, where its own work is done. `cache` keeps what git said of each checkout,
 * for the paths of one call. `[]` when the path is in no repository or the
 * repository has no graph.
 */
export function ownersOf(home, path, cache = new Map()) {
  const at = isAbsolute(path) ? path : null
  if (!at) return []
  const checkout = checkoutHolding(at)
  if (!checkout) return []
  if (!cache.has(checkout)) {
    const ctx = repoContext(checkout)
    cache.set(checkout, ctx ? { ctx, graphs: graphsOf(home, ctx.name).filter((found) => found.record && !found.record.closed), root: realOf(ctx.root), issue: ctx.branch ? issueFromBranch(ctx.branch) : null } : null)
  }
  const known = cache.get(checkout)
  if (!known || !known.graphs.length) return []
  const file = relative(known.root, realOf(resolve(at)))
  if (!file || file === '..' || file.startsWith(`..${sep}`) || isAbsolute(file)) return []
  const posix = file.split(sep).join('/')
  const owners = []
  for (const { record } of known.graphs) {
    for (const node of record.nodes) {
      if (inFiles(node.files, posix)) owners.push({ record, node, ...liveStatus(node, known.ctx.root), pass: standingPass(node), file: posix, ctx: known.ctx, ownCheckout: known.issue === node.issue })
    }
  }
  return owners
}
