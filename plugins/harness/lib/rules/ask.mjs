/**
 * Asking git, from a hook that must answer before Claude Code stops it.
 *
 * Claude Code gives a rules hook 30 seconds. A hook that is still waiting on
 * git then is stopped, and the command runs or the turn ends with nothing
 * said. So every question has a time limit, and so do all the questions of
 * one hook together: when the time for git is spent, the next question is not
 * asked. And once git has given no answer, it is not asked again in the same
 * hook: a stalled git costs one wait, not one per question.
 *
 * Git is run without a shell, with its arguments as an array, and asked for
 * its messages in English, as `lib/git.mjs` runs it.
 */

import { spawnSync } from 'node:child_process'

/** How long one question may take, unless `HARNESS_GIT_TIMEOUT_MS` says otherwise. */
const PER_QUESTION_MS = 5000
/** How long all the questions of one hook may take together, unless `HARNESS_GIT_BUDGET_MS` says otherwise. */
const BUDGET_MS = 15000

const started = Date.now()
/** Why git last gave no answer in this process; once set, git is not asked again. */
let silence = null

/** Git gave no answer: it is not installed, it did not answer in time, or there was no time left to ask. */
export class GitSilent extends Error {
  constructor(reason) {
    super(reason)
    this.name = 'GitSilent'
  }
}

const fromEnv = (name, fallback) => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

const fall = (reason) => {
  silence = reason
  return new GitSilent(reason)
}

/**
 * Run git in `cwd` and return its output without the trailing newline, or
 * `null` when git answers no (exits non-zero). Throws `GitSilent` when git
 * gives no answer at all, and from then on for every question in this process.
 */
export function ask(cwd, ...args) {
  if (silence) throw new GitSilent(silence)
  const budget = fromEnv('HARNESS_GIT_BUDGET_MS', BUDGET_MS)
  const left = budget - (Date.now() - started)
  if (left <= 0) throw fall(`git ${args[0]} was not asked: this hook had already spent the ${budget} ms it allows for git`)
  const wait = Math.min(fromEnv('HARNESS_GIT_TIMEOUT_MS', PER_QUESTION_MS), left)

  const done = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: wait, env: { ...process.env, LC_ALL: 'C' } })
  if (done.error?.code === 'ETIMEDOUT') throw fall(`git ${args[0]} did not answer within ${wait} ms`)
  if (done.error) throw fall(`git ${args[0]} could not be run: ${done.error.message}`)
  if (done.signal) throw fall(`git ${args[0]} was stopped by ${done.signal}`)
  return done.status === 0 ? done.stdout.replace(/\r?\n$/, '') : null
}

/** Why git gave no answer in this process, or `null` while it has answered every question. */
export function gitSilence() {
  return silence
}
