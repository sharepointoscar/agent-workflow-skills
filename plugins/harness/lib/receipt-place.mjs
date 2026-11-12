/**
 * Where work is filed: the folder of a repository's tasks, and the task a
 * `HARNESS-TASK` line names. The receipt and the state of a task are filed
 * the same way, so both ask here: the receipt (`receipt.mjs`,
 * `hooks/receipt.mjs`) and the state (`state.mjs`, `state-place.mjs`).
 */

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { branchTip, repoContext, workTreeOf } from './git.mjs'
import { foldersHolding, harnessHome } from './home.mjs'
import { issueFromBranch, repoFolders, taskFor } from './task.mjs'

/** The disk as it is: the names of the folders in a folder, as they were made, and whether a path is a file. */
const DISK = {
  foldersIn(dir) {
    try {
      return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch {
      return []
    }
  },
  isFile(path) {
    try {
      return statSync(path).isFile()
    } catch {
      return false
    }
  },
}

/** The folders in `dir` called `folder` in any letter case, as `disk` spells them: the one spelled like `folder` first, then the others by name. */
function spelledAs(dir, folder, disk) {
  const wanted = folder.toLowerCase()
  const names = disk.foldersIn(dir).filter((name) => name.toLowerCase() === wanted)
  return [...names.filter((name) => name === folder), ...names.filter((name) => name !== folder).sort()]
}

/** Every folder there is that `folders` lead to from `dir` in any letter case, the one spelled like them first at each level. */
function heldUnder(dir, folders, disk) {
  if (!folders.length) return [dir]
  return spelledAs(dir, folders[0], disk).flatMap((name) => heldUnder(join(dir, name), folders.slice(1), disk))
}

/**
 * The folder the files of a repository's tasks are kept in under
 * `<home>/<kind>/`, `kind` being `receipts` or `state`, given the
 * repository's name from `repoContext()` or as a `HARNESS-TASK` line spells
 * it. `file` is the name of the task's file, when one task is asked about.
 *
 * A repository with an owner is filed in lower case, host, owner and name:
 * GitHub treats `Acme/Shop` and `acme/shop` as one repository, so they are
 * one task and one file, however a remote or a line spells them. A
 * repository with no remote is named for its folder on this machine, and
 * keeps that folder's spelling.
 *
 * A folder made in mixed case, before names were folded, is still the
 * repository's. On a disk that tells letter case apart there can be more
 * than one such folder, and a lower-case one beside them, so every folder
 * the lower-case names lead to in any letter case is looked at, the
 * lower-case spelling first:
 *
 * 1. The one that holds `file` is taken: a task filed before is found where
 *    it is, whatever else has been made since. When more than one holds it,
 *    the lower-case one is read, and the other is left as it is.
 * 2. Else the first of them: a new task is added to the folder the
 *    repository already has, and nothing is filed beside it.
 * 3. With none, a new folder is made in lower case, under the folders that
 *    are there in any letter case.
 *
 * The names are read from the disk as they were made, so this is the same
 * on a disk that tells letter case apart and on one that does not. `disk`
 * stands in for the disk in a test of the first kind run on the second.
 */
export function taskFolder(home, kind, repoName, file = null, disk = DISK) {
  const name = String(repoName)
  const hasOwner = name.split('/').filter(Boolean).length > 1
  if (!hasOwner) return join(home, kind, ...repoFolders(name))
  const base = join(home, kind)
  const folders = repoFolders(name.toLowerCase())
  const held = heldUnder(base, folders, disk)
  const holding = file === null ? undefined : held.find((dir) => disk.isFile(join(dir, file)))
  return holding ?? held[0] ?? folders.reduce((dir, folder) => join(dir, spelledAs(dir, folder, disk)[0] ?? folder), base)
}

/** How many checkouts are looked at to find the repository a line names. */
export const MAX_CHECKOUTS = 24

/** The repository of `ctx` seen as its branch `branch`, which is not the one checked out there. */
export function notCheckedOut(ctx, branch) {
  return { ...ctx, branch, head: branchTip(ctx.root, branch), left: true }
}

/**
 * Where the work named by a `HARNESS-TASK` line is filed.
 *
 * The line names a repository, not a directory, so the checkout is looked for
 * among `dirs`, the directories the agent can be seen to have worked in, the
 * most telling first: the first one that is a checkout of the repository the
 * line names, in any letter case. Its branch and commit go with the filing.
 * Among several, one whose branch names the line's issue, or is the line's
 * branch, is taken first.
 *
 * The host is the checkout's: a line names owner and name, and the remote of
 * the checkout says which host that is. A line that names a host itself is
 * matched only by a checkout on that host.
 *
 * When none is found the work is still filed, under the names as the line
 * spells them, with no checkout (`root: null`). It is filed under the host
 * the line names; a line that names none leaves the host unknown here, and
 * `withHost()` looks for it. For a branch that is not checked out anywhere
 * the agent worked, the commit is the branch's.
 *
 * `contextOf` gives the repository of a work tree: a caller that asks about
 * many agents passes one that remembers. What is returned says it was
 * `named` by a line, and holds the `line`.
 */
export function byLine(line, dirs, { contextOf = repoContext } = {}) {
  const roots = [...new Set(dirs.map(workTreeOf).filter(Boolean))].slice(0, MAX_CHECKOUTS)
  const named = line.repo.toLowerCase()
  const isNamed = (ctx) => ctx && (ctx.remote ?? ctx.name).toLowerCase() === named && (line.host === undefined || ctx.host === line.host)
  const same = roots.map(contextOf).filter(isNamed)
  const unfound = {
    root: null,
    name: line.host ? `${line.host}/${line.repo}` : line.repo,
    host: line.host ?? null,
    remote: line.repo.includes('/') ? line.repo : null,
    branch: null,
    head: null,
  }
  if (line.issue !== undefined) {
    const ctx = same.find((c) => issueFromBranch(c.branch) === line.issue) ?? same[0] ?? unfound
    return { ctx, task: { key: String(line.issue), issue: line.issue, feature: null, branch: ctx.branch }, named: true, line }
  }
  const task = taskFor({ branch: line.branch })
  const ctx = same.find((c) => c.branch === line.branch) ?? (same[0] ? notCheckedOut(same[0], line.branch) : unfound)
  return { ctx, task, named: true, line }
}

/** Whether nothing told the host of the repository a line names: it names an owner and a name, no host, and no checkout was found. */
export const hostUnknown = (ctx) => ctx.root === null && ctx.host === null && ctx.remote !== null

/** Whether two filings are for one task of one owner and name, whatever the host and the letter case. */
export const isSameTask = (a, b) => a.ctx.remote !== null && b.ctx.remote !== null && a.ctx.remote.toLowerCase() === b.ctx.remote.toLowerCase() && a.task.key === b.task.key

/**
 * A filing whose host nothing told, filed under the host that can be found
 * for it. One task must not end up in two files, so the host is looked for:
 *
 * 1. Among `others`, what the other agents of the session are filed under in
 *    the same hook run: the host they found for the same repository and task,
 *    by a checkout or by a line that names it, when they found one and the
 *    same. A session started elsewhere is then filed with the subagent it
 *    sent into a checkout.
 * 2. In the harness home: the one host that already holds that owner and
 *    name under `kind` (`receipts` or `state`), when exactly one does. The
 *    filing then says the host was `lookedUp`.
 *
 * With neither, or when more than one host is found, the filing is returned
 * as it is: none is guessed, and the work is filed by owner and name alone.
 */
export function withHost(filing, others, kind) {
  if (!hostUnknown(filing.ctx)) return filing
  const found = others.filter((other) => other.ctx.host !== null && isSameTask(other, filing))
  const hosts = new Set(found.map((other) => other.ctx.host))
  if (hosts.size > 1) return filing
  if (hosts.size === 1) return { ...filing, ctx: (found.find((other) => other.ctx.root !== null && !other.ctx.left) ?? found[0]).ctx }

  const held = foldersHolding(harnessHome(), kind, filing.ctx.remote).filter((folder) => folder.host !== null)
  if (held.length !== 1) return filing
  return { ...filing, ctx: { ...filing.ctx, name: held[0].name, host: held[0].host, remote: held[0].remote, lookedUp: true } }
}
