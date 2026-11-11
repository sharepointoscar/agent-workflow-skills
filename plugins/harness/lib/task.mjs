/**
 * Which task a piece of work belongs to.
 *
 * The task is the GitHub issue the branch is named for. A branch named for no
 * issue is its own task, under its own name.
 */

/**
 * The issue number in a branch name, or `null`.
 *
 * The number is the run of digits that opens a path segment and is followed by
 * a separator or the end: `fix/121-backup` and `121-backup` are issue 121,
 * `wt/7-receipt` is issue 7. Digits anywhere else are not an issue number:
 * `feat/F013-openapi` and `chore/node22` name none.
 */
export function issueFromBranch(branch) {
  const match = /(?:^|\/)(\d+)(?=[-_/]|$)/.exec(branch ?? '')
  return match ? Number(match[1]) : null
}

/**
 * The task for a repository context from `repoContext()`.
 *
 * `key` is what the task is filed under: the issue number, or the branch name,
 * or `detached-<commit>` when HEAD is on no branch.
 */
export function taskFor({ branch, head }) {
  if (!branch) return { key: `detached-${(head ?? 'no-commit').slice(0, 12)}`, issue: null, branch: null }
  const issue = issueFromBranch(branch)
  return { key: issue === null ? branch : String(issue), issue, branch }
}

/**
 * A name made safe to use as one file or directory name.
 *
 * Percent-encoded, so it is reversible and two different names never share a
 * file: `feat/x` becomes `feat%2Fx` and cannot collide with a branch called
 * `feat-x`. A name made only of dots is encoded too, so it can never climb out
 * of the directory it is filed in.
 */
export function fileSafe(name) {
  const encoded = encodeURIComponent(name).replace(/\*/g, '%2A')
  return /^\.+$/.test(encoded) ? encoded.replace(/\./g, '%2E') : encoded
}
