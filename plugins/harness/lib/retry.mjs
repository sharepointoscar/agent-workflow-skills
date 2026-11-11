/**
 * How often a session has failed the same command, and what an agent is told
 * when that is too often.
 *
 * An agent that runs a failed command again, unchanged, is not trying anything
 * new. Each failure of a Bash command is counted, and once a command has
 * failed as often as the limit allows, the next identical attempt is refused
 * before it runs: the agent is told to change approach or to escalate to a
 * person.
 *
 * The counts of one session are one file, `<harness home>/retry/<session>.json`.
 * The session's own agent and its subagents count into the same file, because
 * the loop being stopped is the session's: an agent that hands the same
 * failing command to one subagent after another is still failing the same
 * way. A new session has a new file and so starts at zero.
 */

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { harnessHome } from './home.mjs'
import { readJson, withLock, writeJsonAtomic } from './store.mjs'

/** How many times the same command may fail before the next identical attempt is refused. */
export const DEFAULT_LIMIT = 3

const VERSION = 1
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

/** Text on one line: every run of whitespace is one space. */
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

/**
 * The file a session's counts are kept in. The session id is the file's name
 * when it is safe as one; any other id is filed under its hash, so nothing
 * Claude Code sends can name a path outside the folder.
 */
export function countsFile(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('the hook input has no session_id, so there is no session to count for')
  const name = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(sessionId) ? sessionId : `s-${sha256(sessionId).slice(0, 32)}`
  return join(harnessHome(), 'retry', `${name}.json`)
}

/** What a command is counted under. */
const commandId = (command) => sha256(command).slice(0, 32)

const fresh = (sessionId) => ({ version: VERSION, session_id: sessionId, commands: {} })

/**
 * What is on record for `command` in this session: `{ command, failures,
 * last_error, last_failed }`, or `null` when it has not failed.
 */
export function failed({ sessionId, command }) {
  return readJson(countsFile(sessionId))?.commands?.[commandId(command)] ?? null
}

/**
 * Count one failure of `command`. Hooks of one session run as separate
 * processes and several may report a failure at the same moment, so the count
 * is read, raised and written back under the file's lock.
 */
export function recordFailure({ sessionId, command, error }) {
  const file = countsFile(sessionId)
  withLock(file, () => {
    const counts = readJson(file) ?? fresh(sessionId)
    const entry = (counts.commands[commandId(command)] ??= { command: oneLine(command), failures: 0, last_error: '', last_failed: null })
    entry.failures += 1
    entry.last_error = oneLine(error)
    entry.last_failed = new Date().toISOString()
    writeJsonAtomic(file, counts)
  })
}

/**
 * The command ran and did not fail: its count starts again. Nothing is
 * written when the command had no count, which is nearly every success.
 */
export function recordSuccess({ sessionId, command }) {
  const file = countsFile(sessionId)
  const id = commandId(command)
  if (!readJson(file)?.commands?.[id]) return
  withLock(file, () => {
    const counts = readJson(file)
    if (!counts?.commands?.[id]) return
    delete counts.commands[id]
    writeJsonAtomic(file, counts)
  })
}

/** What an agent reads in place of the result of an attempt that was refused. */
export function attemptRefused({ entry, limit }) {
  const one = entry.failures === 1
  return [
    'Refused by the harness: this command was not run.',
    '',
    `Retry limit: ${entry.failures} identical attempt${one ? '' : 's'} at this command ${one ? 'has' : 'have'} failed in this session, and the limit is ${limit}, so it is not tried again.`,
    `Command: ${entry.command}`,
    `Last error: ${entry.last_error}`,
    'Instead: change approach, or stop and escalate to a person with the command, the error and what you have tried. The same command reworded is not a change of approach.',
  ].join('\n')
}
