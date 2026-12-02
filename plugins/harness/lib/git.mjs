/**
 * What git knows about the place a session is working in.
 *
 * Git is always run without a shell, with the arguments as an array, so
 * nothing read from a transcript or a branch name is ever re-parsed as a
 * command.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { shellWords, splitCommands } from './test-commands.mjs'

const DEFAULT_WAIT_MS = 5000
/** The most of one answer that is read: a listing of every file in a large checkout fits, and one larger is an answer the harness does not have. */
const ANSWER_MAX_MIB = 64

/** How long all of one hook's git calls may take together, unless `HARNESS_GIT_BUDGET_MS` says otherwise. */
const DEFAULT_BUDGET_MS = 15000

/** How long one git call may take: `HARNESS_GIT_TIMEOUT_MS`, or five seconds. */
function waitMs() {
  const asked = Number(process.env.HARNESS_GIT_TIMEOUT_MS)
  return Number.isFinite(asked) && asked > 0 ? asked : DEFAULT_WAIT_MS
}

/** The time this process's git calls have together, once a hook has started it: see `startGitBudget`. */
let budget = null

/**
 * Start the clock on the time all of this hook's git calls may take
 * together: `HARNESS_GIT_BUDGET_MS`, or fifteen seconds. Claude Code stops a
 * hook after 30 seconds, and a hook stopped before it answers decides
 * nothing. Only a hook that starts it has a budget; the others give each
 * call its own time and no more. It is checked before each call, so one
 * call may still take its own time after the budget's last moment.
 */
export function startGitBudget() {
  const asked = Number(process.env.HARNESS_GIT_BUDGET_MS)
  budget = { started: Date.now(), ms: Number.isFinite(asked) && asked > 0 ? asked : DEFAULT_BUDGET_MS }
}

/** A git call named by its command, not by the `-c` settings a caller put in front of it. */
const commandOf = (args) => args.find((arg, i) => !arg.startsWith('-') && args[i - 1] !== '-c') ?? args[0]

/**
 * Run git in `cwd` and return `{ status, stdout, stderr }`. `cwd` may also
 * be `{ cwd, env }`, with `env` the variables to add for this one call
 * (`GIT_INDEX_FILE` for an index of the caller's own). They cannot change
 * the language git answers in or let it ask for a password: those are set
 * after them.
 *
 * Throws when git gave no answer at all: it is not installed, it did not
 * finish in time, or it was killed. Silence is never read as an answer, or a
 * stalled machine would file work under the wrong task. Messages are asked
 * for in English so they can be told apart.
 *
 * Git is never let ask for a password. A remote that wants one would stop a
 * hook on a question nobody is there to answer, on the terminal or in the
 * window of a program that asks in the person's place. With prompts off and
 * no such program (an empty `GIT_ASKPASS` also keeps git from `core.askPass`
 * and `SSH_ASKPASS`), git says that it could not ask and exits. A credential
 * helper is not a prompt, and still answers. Only a call that reaches a
 * remote can want a password, so this changes nothing for one that does not.
 *
 * An answer longer than `ANSWER_MAX_MIB` is not read: git is stopped, and the
 * error thrown has the code `ENOBUFS`, so a caller can say the answer was too
 * large rather than that git failed. Once a hook's budget is spent (see
 * `startGitBudget`), git is not started, and the error thrown has the code
 * `EBUDGET`.
 */
function run(where, args) {
  const { cwd, env: added = {} } = where !== null && typeof where === 'object' ? where : { cwd: where }
  if (budget !== null && Date.now() - budget.started >= budget.ms) {
    throw Object.assign(new Error(`git ${commandOf(args)} was not asked: this hook had already spent the ${budget.ms} ms it gives git in all`), { code: 'EBUDGET' })
  }
  const wait = waitMs()
  const done = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: wait, maxBuffer: ANSWER_MAX_MIB * 1024 * 1024, env: { ...process.env, ...added, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' } })
  if (done.error?.code === 'ENOENT') throw new Error('git could not be started: it is not on PATH')
  if (done.error?.code === 'ETIMEDOUT') throw new Error(`git ${args[0]} did not answer within ${wait} ms`)
  if (done.error?.code === 'ENOBUFS') {
    throw Object.assign(new Error(`git ${commandOf(args)} said more than the ${ANSWER_MAX_MIB} MiB the harness reads of one answer`), { code: 'ENOBUFS' })
  }
  if (done.error) throw new Error(`git ${args[0]} could not be run: ${done.error.message}`)
  if (done.signal) throw new Error(`git ${args[0]} was stopped by ${done.signal}`)
  return { status: done.status, stdout: done.stdout.replace(/\r?\n$/, ''), stderr: done.stderr.trim() }
}

/**
 * Run git in `cwd`. Returns its output without the trailing newline, or `null`
 * when git exits non-zero (which is how git answers "no" to most questions).
 * Throws when git gave no answer at all. `cwd` may be `{ cwd, env }`: see `run`.
 */
export function git(cwd, ...args) {
  const { status, stdout } = run(cwd, args)
  return status === 0 ? stdout : null
}

/**
 * Run git in `cwd` and keep what it says when it answers "no": `{ out, said }`.
 * `out` is what `git()` gives. `said` is what git wrote to its error output
 * when `out` is `null`, and `''` when it wrote nothing or `out` is an answer.
 * It is git's text as it came, which may hold whatever a remote sent along:
 * the caller cuts and cleans what it shows of it. Throws when git gave no
 * answer at all, as `git()` does.
 */
export function gitOrWhy(cwd, ...args) {
  const { status, stdout, stderr } = run(cwd, args)
  return status === 0 ? { out: stdout, said: '' } : { out: null, said: stderr }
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

/**
 * The host and the `owner/name` of a remote URL that has a host, as
 * `{ host, slug }`, otherwise `null`.
 *
 * The host is the name alone, in lower case: what stands in front of it in
 * the URL (a user name, a password, a token) and the port after it are not
 * part of it and are never kept.
 */
export function remoteOf(url) {
  if (!url) return null
  const parsed = /^[a-z][a-z0-9+.-]*:\/\/([^/]+)\/(.+)$/i.exec(url) ?? /^([^/@\s]+@[^:/\s]+):(.+)$/.exec(url)
  if (!parsed) return null
  const host = parsed[1].slice(parsed[1].lastIndexOf('@') + 1).replace(/:\d*$/, '').toLowerCase()
  const parts = parsed[2].replace(/\/+$/, '').replace(/\.git$/, '').split('/').filter(Boolean)
  return host && parts.length >= 2 ? { host, slug: parts.slice(-2).join('/') } : null
}

/** `owner/name` from a remote URL that has a host, otherwise `null`. */
export function remoteSlug(url) {
  return remoteOf(url)?.slug ?? null
}

/**
 * The repository `cwd` is inside, or `null` when it is not inside a work tree.
 *
 * `name` is what the repository is filed under, and is the same for every
 * worktree of it: `host/owner/name` as its `origin` remote has it, or, when
 * it has no remote with a host, the folder that holds the shared git
 * directory. `host` is the host alone and `remote` the `owner/name` alone;
 * both are `null` without such a remote. `branch` is `null` on a detached
 * HEAD, and `head` is `null` before the first commit.
 */
export function repoContext(cwd) {
  if (!cwd || !existsSync(cwd)) return null
  const root = workTreeRoot(cwd)
  if (!root) return null

  const remote = remoteOf(git(cwd, 'config', '--get', 'remote.origin.url'))
  const commonDir = resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir') ?? '.git')
  const folder = basename(commonDir) === '.git' ? basename(dirname(commonDir)) : basename(commonDir).replace(/\.git$/, '')

  return {
    root,
    name: remote ? `${remote.host}/${remote.slug}` : folder,
    host: remote?.host ?? null,
    remote: remote?.slug ?? null,
    branch: git(cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD'),
    head: git(cwd, 'rev-parse', '--verify', '--quiet', 'HEAD'),
  }
}

/**
 * The commit to go back to in order to undo the branch: where it left its base.
 *
 * The base is the remote's default branch when one is recorded, then `main` or
 * `master`, remote before local. The current branch is never its own base.
 * `tip` is the commit the branch is at, for a branch that is not the one
 * checked out.
 */
export function rollbackPoint(cwd, branch, tip = 'HEAD') {
  const candidates = [git(cwd, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'), 'origin/main', 'origin/master', 'main', 'master']
  for (const base of new Set(candidates.filter(Boolean))) {
    if (base === branch) continue
    if (git(cwd, 'rev-parse', '--verify', '--quiet', `${base}^{commit}`) === null) continue
    const sha = git(cwd, 'merge-base', tip, base)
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

/** The commit the local branch `branch` is at, or `null` when the repository has no such branch. */
export function branchTip(cwd, branch) {
  return git(cwd, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`)
}

/** The top of the work tree that holds `path`, found by looking for `.git` on the way up, or `null`. Git is not run. */
export function workTreeOf(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return null
  let dir = path
  try {
    if (!statSync(dir).isDirectory()) dir = dirname(dir)
  } catch {
    return null // it is not there (any more): nothing can be said about it
  }
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

/** What the shell may put in front of a command without changing which command it is. */
const BEFORE_GIT = /^(?:[({!]\s*|(?:then|else|do|if|elif|while|until|time|command|exec|sudo|env|rtk\s+proxy|rtk)\s+|[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/

/**
 * The simple commands of a shell command line that ran in `cwd`, in order,
 * each as its words and the directory it ran in as far as the line itself
 * says: `cwd`, moved by any `cd` earlier in the line. The directory is `null`
 * once the line stops spelling it out (`cd "$DIR"`).
 */
function steps(line, cwd) {
  const found = []
  let here = typeof cwd === 'string' && cwd ? cwd : null
  for (const { text } of splitCommands(line)) {
    const words = shellWords(text.replace(BEFORE_GIT, ''))
    if (words[0] === 'cd' || words[0] === 'pushd') here = words.length === 2 ? from(here, words[1]) : null
    found.push({ words, here })
  }
  return found
}

/** The directory `path` names when read from `base`, or `null` when that cannot be told. */
function from(base, path) {
  if (typeof path !== 'string' || !path || path === '-') return null
  if (path === '~' || path.startsWith('~/')) return join(homedir(), path.slice(1))
  if (path.startsWith('~')) return null
  if (isAbsolute(path)) return path
  return base === null ? null : resolve(base, path)
}

/**
 * The git commands in a shell command line that ran in `cwd`, in order, as
 * `{ dir, verb, args }`.
 *
 * `dir` is the directory the command ran in as far as the line itself says:
 * `cwd`, moved by any `cd` earlier in the line and by git's own `-C`. It is
 * `null` when the line does not spell the directory out (`cd "$DIR"`), and
 * such a command is evidence of nothing. `verb` is the git command (`commit`,
 * `checkout`) and `args` the words after it; a word the line does not spell
 * out is `null`.
 */
export function gitCommands(line, cwd) {
  const found = []
  for (const { words, here } of steps(line, cwd)) {
    if (words[0] !== 'git') continue
    let dir = here
    let i = 1
    for (; i < words.length && typeof words[i] === 'string' && words[i].startsWith('-'); i++) {
      if (words[i] === '-C') dir = from(dir, words[++i])
      else if (words[i] === '-c' || words[i] === '--git-dir' || words[i] === '--work-tree' || words[i] === '--namespace') i++
    }
    if (typeof words[i] === 'string') found.push({ dir, verb: words[i], args: words.slice(i + 1) })
  }
  return found
}

/** The directories a shell command line that ran in `cwd` moved into with `cd`, in order, where the line spells them out. */
export function cdTargets(line, cwd) {
  return steps(line, cwd).filter(({ words, here }) => (words[0] === 'cd' || words[0] === 'pushd') && here !== null).map(({ here }) => here)
}
