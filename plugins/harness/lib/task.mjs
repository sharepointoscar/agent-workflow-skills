/**
 * Which task a piece of work belongs to.
 *
 * The task is the GitHub issue the branch is named for, or the feature number
 * it is named for. A branch named for neither is its own task, under its own
 * name. A detached HEAD names no task.
 */

import { createHash } from 'node:crypto'

/**
 * The work prefixes: the first part of a branch name that says what kind of
 * work the branch is. A branch names an issue only right after one of these.
 *
 * They are the conventional-commit types, and `wt`, the prefix of a branch
 * made for a worktree. `feat`, `fix`, `chore`, `docs`, `test` and `wt` were
 * ruled; the rest are the other types of that convention. This is the one
 * list: to let another prefix name an issue, add it here.
 */
export const WORK_PREFIXES = ['build', 'chore', 'ci', 'docs', 'feat', 'fix', 'perf', 'refactor', 'revert', 'style', 'test', 'wt']

const ISSUE_AFTER_PREFIX = new RegExp(`^(?:${WORK_PREFIXES.join('|')})/(\\d+)(?=[-_/]|$)`)

/**
 * The issue number in a branch name, or `null`.
 *
 * The number is the run of digits that opens the part right after a work
 * prefix and is followed by a separator or the end: `fix/121-backup` is issue
 * 121, `feat/7` is issue 7 and `wt/7-fix` is issue 7. Digits anywhere else are
 * not an issue number, so a date or a team number is never taken for one:
 * `release/2026-11`, `team/12/tidy-up`, `42-broken-total`, `feat/F013-openapi`
 * and `chore/node22` name none.
 */
export function issueFromBranch(branch) {
  const match = ISSUE_AFTER_PREFIX.exec(branch ?? '')
  return match ? Number(match[1]) : null
}

const FEATURE_AFTER_PREFIX = new RegExp(`^(?:${WORK_PREFIXES.join('|')})/(F\\d+)(?=[-_/]|$)`)

/** A feature number as it is written: a capital `F` and digits, `F013`. */
export const isFeatureNumber = (text) => /^F\d+$/.test(text)

/**
 * The feature number in a branch name, or `null`.
 *
 * A feature number is a capital `F` and digits. It is read from the same
 * place an issue number is: the part right after a work prefix, followed by a
 * separator or the end. `feat/F013-openapi-spec` and `fix/F013-typo` name the
 * feature `F013`. It is a feature, not an issue: nothing about it is asked of
 * GitHub. `feat/FND-web-stack`, `feat/f013-x` and `F013-x` name none.
 */
export function featureFromBranch(branch) {
  return FEATURE_AFTER_PREFIX.exec(branch ?? '')?.[1] ?? null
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
 * `key` is what the task is filed under: the issue number, else the feature
 * number, else the branch name. `issue` and `feature` are `null` for a task
 * that is not one. On a detached HEAD there is no branch and so no task:
 * `NoTask` is thrown, and nothing is filed.
 */
export function taskFor({ branch }) {
  if (!branch) throw new NoTask(DETACHED)
  const issue = issueFromBranch(branch)
  const feature = issue === null ? featureFromBranch(branch) : null
  return { key: issue !== null ? String(issue) : (feature ?? branch), issue, feature, branch }
}

/** The two forms of the line that names a task, as they are shown to a person. */
export const TASK_LINE_FORMS =
  'HARNESS-TASK <owner>/<repo>#<issue>, or HARNESS-TASK <owner>/<repo>@<branch> for work with no issue (the host may stand in front, for a repository the agent is not in: HARNESS-TASK <host>/<owner>/<repo>#<issue>; a repository with no remote is named by its folder alone: HARNESS-TASK <repo>#<issue>)'

const NAME = '[A-Za-z0-9_][A-Za-z0-9._-]*'
const TASK_LINE = new RegExp(`^HARNESS-TASK\\s+(${NAME}(?:/${NAME}){0,2})(?:#([1-9]\\d{0,8})|@([^\\s-]\\S*))$`)
const QUOTED_MAX = 200

/** A surrogate with no partner: a string that holds one is not text, and cannot be written as UTF-8. */
const LONE_SURROGATE = /[\uD800-\uDFFF]/u

/**
 * Whether git lets a branch have this name: the rules of
 * `git check-ref-format --branch`, without asking git.
 *
 * No control character, space, `~`, `^`, `:`, `?`, `*`, `[` or `\`; no `..`,
 * `//` or `@{`; no `/` or `-` at the start, no `/` or `.` at the end; no part
 * between slashes that starts with a dot or ends in `.lock`; not `@` or
 * `HEAD` alone; and text, with no lone surrogate.
 *
 * The branch of a `HARNESS-TASK` line is checked with this. Work is filed
 * under the name of its branch, and a name no branch can have is the branch of
 * no work.
 */
export function isBranchName(name) {
  if (typeof name !== 'string' || !name || name === '@' || name === 'HEAD') return false
  if (/[\u0000- \u007f~^:?*[\\]/.test(name) || LONE_SURROGATE.test(name)) return false
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) return false
  if (name.includes('..') || name.includes('//') || name.includes('@{')) return false
  return name.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'))
}

/**
 * The task named by the `HARNESS-TASK` line of a prompt or brief.
 *
 * The line is the first line of the text that is not blank, and nothing
 * further down is ever read: a brief may talk about the line without being
 * filed by it. It has two forms.
 *
 *   HARNESS-TASK <owner>/<repo>#<issue>    the work belongs to that issue
 *   HARNESS-TASK <owner>/<repo>@<branch>   work with no issue: filed as that
 *                                          branch is, by its name or by the
 *                                          issue its name holds
 *
 * `<owner>/<repo>` is the repository as its remote names it, in any letter
 * case. A repository with no remote is named by its folder alone:
 * `HARNESS-TASK <repo>#<issue>`. Backticks or asterisks around the line are
 * ignored.
 *
 * The host is not written as a rule: it is the host of the checkout the agent
 * worked in. It may stand in front of the owner, as the name alone
 * (`HARNESS-TASK <host>/<owner>/<repo>#<issue>`), for a repository the agent
 * is not in. Three names are always host, owner and name.
 *
 * Returns `{ repo, issue }` or `{ repo, branch }`, with `host`, in lower
 * case, in front when the line gives one; `null` when the first line is not
 * a task line; `{ malformed }`, holding the line, when it starts with
 * `HARNESS-TASK` and is in neither form.
 */
export function parseTaskLine(text) {
  if (typeof text !== 'string') return null
  const first = text.split('\n').map((line) => line.trim()).find(Boolean) ?? ''
  const line = first.replace(/^[`*]+|[`*]+$/g, '').trim()
  if (!/^HARNESS-TASK(?:\s|$)/.test(line)) return null
  const match = TASK_LINE.exec(line)
  // A branch git lets no branch have names no work, so such a line is in neither form.
  if (!match || (match[3] !== undefined && !isBranchName(match[3]))) return { malformed: line.length > QUOTED_MAX ? `${line.slice(0, QUOTED_MAX)}…` : line }
  const names = match[1].split('/')
  const where = names.length === 3 ? { host: names[0].toLowerCase(), repo: names.slice(1).join('/') } : { repo: match[1] }
  return match[2] ? { ...where, issue: Number(match[2]) } : { ...where, branch: match[3] }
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
 *
 * A name that is not text, because it holds a lone surrogate, cannot be
 * percent-encoded at all. It is handled like a name that is too long: its
 * nearest text is encoded, and it ends in `%%` and a hash of the name as it
 * is. So every name gives a file name, and it still shares a file with no
 * other name.
 */
export function fileSafe(name) {
  return safeName(name, false)
}

function safeName(name, isFolder) {
  const isText = !LONE_SURROGATE.test(name)
  const encoded = encodeURIComponent(isText ? name : name.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')).replace(/\*/g, '%2A')
  const dotted = /^\.+$/.test(encoded) ? encoded.replace(/\./g, '%2E') : encoded
  const safe = isFolder ? dotted.replace(/\.(?=json)/gi, '%2E') : dotted
  if (isText && safe.length <= NAME_MAX) return safe
  // Hashed as UTF-16 when it is not text: as UTF-8, every lone surrogate would hash alike.
  const hash = createHash('sha256').update(isText ? name : Buffer.from(name, 'utf16le')).digest('hex').slice(0, HASH_LENGTH)
  return `${safe.slice(0, NAME_MAX - HASH_LENGTH - 2)}%%${hash}`
}

/**
 * The folders a repository's receipts and state are kept in, outermost first,
 * given its name from `repoContext()`.
 *
 * A repository with a remote is `host/owner/name` and gets a folder for each,
 * so the same owner and name on two hosts, and the same name under two
 * owners, never share a file. A repository with no remote is named for its
 * folder and keeps that one folder. `owner/name` with no host gets two: that
 * is work filed by a `HARNESS-TASK` line whose host nothing told. Of more
 * than three parts the first is the host, the last the name and what is
 * between them the owner, so no name gives more than three folders.
 *
 * Each folder is made safe the way a file name is. On top of that a folder
 * never holds `.json`, which every file of a task does (the file, its lock,
 * its temporary file): the folder of the repository `acme/7.json` can then
 * never be the file of task 7 of a repository with no remote in a folder
 * called `acme`.
 */
export function repoFolders(repoName) {
  const parts = String(repoName).split('/').filter(Boolean)
  const names = parts.length > 2 ? [parts[0], parts.slice(1, -1).join('/'), parts.at(-1)] : parts.length ? parts : [String(repoName)]
  return names.map((name) => safeName(name, true))
}
