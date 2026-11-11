/**
 * What git knows about the place a session is working in.
 *
 * Git is always run without a shell, with the arguments as an array, so
 * nothing read from a transcript or a branch name is ever re-parsed as a
 * command.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'

const DEFAULT_WAIT_MS = 5000

/** How long one git call may take: `HARNESS_GIT_TIMEOUT_MS`, or five seconds. */
function waitMs() {
  const asked = Number(process.env.HARNESS_GIT_TIMEOUT_MS)
  return Number.isFinite(asked) && asked > 0 ? asked : DEFAULT_WAIT_MS
}

/**
 * Run git in `cwd` and return `{ status, stdout, stderr }`.
 *
 * Throws when git gave no answer at all: it is not installed, it did not
 * finish in time, or it was killed. Silence is never read as an answer, or a
 * stalled machine would file work under the wrong task. Messages are asked
 * for in English so they can be told apart.
 */
function run(cwd, args) {
  const wait = waitMs()
  const done = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: wait, env: { ...process.env, LC_ALL: 'C' } })
  if (done.error?.code === 'ENOENT') throw new Error('git could not be started: it is not on PATH')
  if (done.error?.code === 'ETIMEDOUT') throw new Error(`git ${args[0]} did not answer within ${wait} ms`)
  if (done.error) throw new Error(`git ${args[0]} could not be run: ${done.error.message}`)
  if (done.signal) throw new Error(`git ${args[0]} was stopped by ${done.signal}`)
  return { status: done.status, stdout: done.stdout.replace(/\r?\n$/, ''), stderr: done.stderr.trim() }
}

/**
 * Run git in `cwd`. Returns its output without the trailing newline, or `null`
 * when git exits non-zero (which is how git answers "no" to most questions).
 * Throws when git gave no answer at all.
 */
export function git(cwd, ...args) {
  const { status, stdout } = run(cwd, args)
  return status === 0 ? stdout : null
}

/**
 * The top of the work tree `cwd` is in, or `null` when it is in none. Any
 * other failure is thrown with git's own reason: a repository git refuses to
 * read is not the same as a folder outside git.
 */
function workTreeRoot(cwd) {
  const { status, stdout, stderr } = run(cwd, ['rev-parse', '--show-toplevel'])
  if (status === 0) return stdout || null
  if (/not a git repository|must be run in a work tree/i.test(stderr)) return null
  throw new Error(`git rev-parse failed: ${stderr.split('\n')[0] || `exit ${status}`}`)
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
 * `name` is what the repository is filed under, and is the same for every
 * worktree of it: `owner/name` as its `origin` remote has it, or, when it has
 * no remote with a host, the folder that holds the shared git directory.
 * `remote` is the `owner/name` alone, or `null`. `branch` is `null` on a
 * detached HEAD, and `head` is `null` before the first commit.
 */
export function repoContext(cwd) {
  if (!cwd || !existsSync(cwd)) return null
  const root = workTreeRoot(cwd)
  if (!root) return null

  const remote = remoteSlug(git(cwd, 'config', '--get', 'remote.origin.url'))
  const commonDir = resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir') ?? '.git')
  const folder = basename(commonDir) === '.git' ? basename(dirname(commonDir)) : basename(commonDir).replace(/\.git$/, '')

  return {
    root,
    name: remote ?? folder,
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
