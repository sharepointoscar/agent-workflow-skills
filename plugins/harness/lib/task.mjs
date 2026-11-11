/**
 * Which task a piece of work belongs to.
 *
 * The task is the GitHub issue the branch is named for. A branch named for no
 * issue is its own task, under its own name. A detached HEAD names no task.
 */

import { createHash } from 'node:crypto'

/**
 * The work prefixes: the first part of a branch name that says what kind of
 * work the branch is. A branch names an issue only right after one of these.
 *
 * They are the conventional-commit types. `feat`, `fix`, `chore`, `docs` and
 * `test` were ruled; the rest are the other types of that convention. This is
 * the one list: to let another prefix name an issue, add it here.
 */
export const WORK_PREFIXES = ['build', 'chore', 'ci', 'docs', 'feat', 'fix', 'perf', 'refactor', 'revert', 'style', 'test']

const ISSUE_AFTER_PREFIX = new RegExp(`^(?:${WORK_PREFIXES.join('|')})/(\\d+)(?=[-_/]|$)`)

/**
 * The issue number in a branch name, or `null`.
 *
 * The number is the run of digits that opens the part right after a work
 * prefix and is followed by a separator or the end: `fix/121-backup` is issue
 * 121 and `feat/7` is issue 7. Digits anywhere else are not an issue number,
 * so a date or a team number is never taken for one: `release/2026-11`,
 * `team/12/tidy-up`, `42-broken-total`, `wt/7-receipt`, `feat/F013-openapi`
 * and `chore/node22` name none.
 */
export function issueFromBranch(branch) {
  const match = ISSUE_AFTER_PREFIX.exec(branch ?? '')
  return match ? Number(match[1]) : null
}

/**
 * Thrown when work cannot be filed because nothing names its task. It is a
 * reason, not a fault: a hook logs it and writes nothing.
 */
export class NoTask extends Error {
  name = 'NoTask'
}

/** What is said, and logged, when HEAD is on no branch and no `HARNESS-TASK` line names the task. */
export const DETACHED = 'HEAD is on no branch (a detached HEAD), so nothing here names a task, and the work is not filed under a commit. Work done here is filed only when its prompt or brief starts with a HARNESS-TASK line.'

/**
 * The task for a repository context from `repoContext()`.
 *
 * `key` is what the task is filed under: the issue number, or the branch
 * name. On a detached HEAD there is no branch and so no task: `NoTask` is
 * thrown, and nothing is filed.
 */
export function taskFor({ branch }) {
  if (!branch) throw new NoTask(DETACHED)
  const issue = issueFromBranch(branch)
  return { key: issue === null ? branch : String(issue), issue, branch }
}

/**
 * The longest file name made from a name. A file name may hold 255 bytes; this
 * leaves room for `.json` and for what the lock and the temporary file beside
 * a receipt add to it.
 */
const NAME_MAX = 200
const HASH_LENGTH = 16

/**
 * A name made safe to use as one file or directory name.
 *
 * Percent-encoded, so it is reversible and two different names never share a
 * file: `feat/x` becomes `feat%2Fx` and cannot collide with a branch called
 * `feat-x`. A name made only of dots is encoded too, so it can never climb out
 * of the directory it is filed in.
 *
 * A name whose encoding is too long for one file name keeps its start, which a
 * person can still read, and ends in `%%` and a hash of the whole name, so two
 * long names never share a file either. No encoding holds `%%`, so a shortened
 * name is never the name of something else.
 */
export function fileSafe(name) {
  return safeName(name, false)
}

function safeName(name, isFolder) {
  const encoded = encodeURIComponent(name).replace(/\*/g, '%2A')
  const dotted = /^\.+$/.test(encoded) ? encoded.replace(/\./g, '%2E') : encoded
  const safe = isFolder ? dotted.replace(/\.(?=json)/gi, '%2E') : dotted
  if (safe.length <= NAME_MAX) return safe
  const hash = createHash('sha256').update(name).digest('hex').slice(0, HASH_LENGTH)
  return `${safe.slice(0, NAME_MAX - HASH_LENGTH - 2)}%%${hash}`
}

/**
 * The folders a repository's receipts and state are kept in, outermost first,
 * given its name from `repoContext()`.
 *
 * A repository with a remote is `owner/name` and gets a folder for the owner
 * and one inside it for the name, so two repositories of the same name under
 * two owners never share a file. A repository with no remote is named for its
 * folder and keeps that one folder. What is before the last slash is the
 * owner, so no name gives more than two folders.
 *
 * Each folder is made safe the way a file name is. On top of that a folder
 * never holds `.json`, which every file of a task does (the file, its lock,
 * its temporary file): the folder of the repository `acme/7.json` can then
 * never be the file of task 7 of a repository with no remote in a folder
 * called `acme`.
 */
export function repoFolders(repoName) {
  const parts = String(repoName).split('/').filter(Boolean)
  const names = parts.length > 1 ? [parts.slice(0, -1).join('/'), parts.at(-1)] : [parts[0] ?? String(repoName)]
  return names.map((name) => safeName(name, true))
}
