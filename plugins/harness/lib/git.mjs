/**
 * What git knows about the place a session is working in.
 *
 * Git is always run without a shell, with the arguments as an array, so
 * nothing read from a transcript or a branch name is ever re-parsed as a
 * command.
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'

/**
 * Run git in `cwd`. Returns its output without the trailing newline, or `null`
 * when git exits non-zero (which is how git answers "no" to most questions).
 * Throws only when git itself cannot be started.
 */
export function git(cwd, ...args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).replace(/\r?\n$/, '')
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('git could not be started: it is not on PATH')
    return null
  }
}

/** `owner/name` from a remote URL that has a host, otherwise `null`. */
export function remoteSlug(url) {
  if (!url) return null
  const path = /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i.exec(url)?.[1] ?? /^[^/@\s]+@[^:/\s]+:(.+)$/.exec(url)?.[1]
  if (!path) return null
  const parts = path.replace(/\/+$/, '').replace(/\.git$/, '').split('/').filter(Boolean)
  return parts.length >= 2 ? parts.slice(-2).join('/') : null
}

/**
 * The repository `cwd` is inside, or `null` when it is not inside a work tree.
 *
 * `name` is the same for every worktree of one repository: the remote's name
 * when there is an `origin`, otherwise the folder that holds the shared git
 * directory. `branch` is `null` on a detached HEAD, and `head` is `null` before
 * the first commit.
 */
export function repoContext(cwd) {
  if (!cwd || !existsSync(cwd)) return null
  const root = git(cwd, 'rev-parse', '--show-toplevel')
  if (!root) return null

  const remote = remoteSlug(git(cwd, 'config', '--get', 'remote.origin.url'))
  const commonDir = resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir') ?? '.git')
  const folder = basename(commonDir) === '.git' ? basename(dirname(commonDir)) : basename(commonDir).replace(/\.git$/, '')

  return {
    root,
    name: remote ? remote.split('/')[1] : folder,
    remote,
    branch: git(cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD'),
    head: git(cwd, 'rev-parse', '--verify', '--quiet', 'HEAD'),
  }
}

/**
 * The commit to go back to in order to undo the branch: where it left its base.
 *
 * The base is the remote's default branch when one is recorded, then `main` or
 * `master`, remote before local. The current branch is never its own base.
 */
export function rollbackPoint(cwd, branch) {
  const candidates = [git(cwd, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'), 'origin/main', 'origin/master', 'main', 'master']
  for (const base of new Set(candidates.filter(Boolean))) {
    if (base === branch) continue
    if (git(cwd, 'rev-parse', '--verify', '--quiet', `${base}^{commit}`) === null) continue
    const sha = git(cwd, 'merge-base', 'HEAD', base)
    if (sha) return { sha, basis: `merge-base with ${base}` }
  }
  return { sha: null, basis: 'no base branch found' }
}

/** How many files differ from HEAD, untracked ones included; `null` when git cannot say. */
export function uncommittedCount(cwd) {
  const out = git(cwd, 'status', '--porcelain')
  if (out === null) return null
  return out === '' ? 0 : out.split('\n').length
}
