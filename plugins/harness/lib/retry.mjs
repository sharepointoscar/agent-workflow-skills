/**
 * How often a session has failed the same command, and what an agent is told
 * when that is too often.
 *
 * An agent that runs a failed command again, unchanged, and gets the same
 * error, is not trying anything new. Each failure of a Bash command is
 * counted, and once a command has failed with the same error as often as the
 * limit allows, the next identical attempt is refused before it runs: the
 * agent is told to change approach or to escalate to a person.
 *
 * Failing the same way is the same command and the same error. A failure
 * whose error differs from the one before it starts that command's count
 * again at one: an agent that runs its tests after every edit runs one
 * command line many times, and as long as the error keeps changing it is
 * getting somewhere.
 *
 * The counts of one session are one file, `<harness home>/retry/<session>.json`.
 * The session's own agent and its subagents count into the same file, because
 * the loop being stopped is the session's: an agent that hands the same
 * failing command to one subagent after another is still failing the same
 * way. A new session has a new file and so starts at zero.
 *
 * What "the same command" is: the line as it ran, in the directory it was
 * started in, with the spacing outside quotes set aside. Another plugin's hook
 * may rewrite a command before it runs (`ls x` runs as `rtk ls x`). Claude Code
 * asks this hook about the line the agent typed and tells it afterwards about
 * the line that ran, both under one `tool_use_id`. So every call is remembered
 * from the moment it is asked for, and a failure is counted under the line
 * that ran, with the line that was typed kept beside it. Either spelling finds
 * the count the next time.
 */

import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, rmSync, rmdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readConfig } from './config.mjs'
import { harnessHome, logError, tildify } from './home.mjs'
import { readJson, withLock, writeJsonAtomic } from './store.mjs'

/**
 * How many times the same command may fail before the next identical attempt
 * is refused, unless a person set another number under `retry` in the harness
 * settings:
 *
 *   { "retry": { "limit": 3 } }
 *
 * A whole number of 1 or more, or `"off"` for no limit at all.
 */
export const DEFAULT_LIMIT = 3
const OFF = 'off'

const VERSION = 1

/**
 * How much is kept. A command and an error can each be many kilobytes, and
 * the record is rewritten around every Bash call, so each is kept as its
 * opening characters: enough to recognise in a refusal, and no more of
 * somebody's output than that. A command is still told apart by all of it,
 * through its hash, and an error by its first `COMPARED_ERROR` characters,
 * through a hash too. The lists are bounded the same way: the commands that
 * failed most recently, the calls asked for most recently and not yet
 * answered, and the typed lines known for one command.
 */
const SHOWN_COMMAND = 240
const SHOWN_ERROR = 300
const COMPARED_ERROR = 64_000
const KEPT_COMMANDS = 100
const KEPT_ATTEMPTS = 100
const KEPT_TYPED = 8

/**
 * How long a session's record outlives its last Bash call. A session that is
 * still going rewrites its record on every call, so a record this old belongs
 * to a session nobody is in. If that session is resumed after its record was
 * removed, it starts at zero.
 */
const IDLE_FOR_MS = 7 * 24 * 60 * 60 * 1000

const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Text on one line, every run of whitespace one space, cut to `max` characters with a mark where it was cut. */
function brief(text, max) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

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

/**
 * A command line as it is compared: nothing at either end, and every run of
 * spaces and tabs outside quotes made one space. Inside single or double
 * quotes, and after a backslash, a character is kept as it is, because there
 * it is part of an argument: `ls "a  b"` and `ls "a b"` name two files.
 *
 * This is not a shell. It only has to give two spellings of one line the same
 * answer and never throw; a quote that is not closed runs to the end.
 */
function canonical(command) {
  let out = ''
  let quote = null // the quote character being read inside of, or null
  let gap = false // blanks were passed over and one space is owed before the next character
  const line = String(command ?? '').trim()
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (quote === null && (char === ' ' || char === '\t')) {
      gap = true
      continue
    }
    if (gap) out += ' '
    gap = false
    out += char
    if (char === '\\' && quote !== "'" && i + 1 < line.length) out += line[++i]
    else if (quote === null && (char === '"' || char === "'")) quote = char
    else if (char === quote) quote = null
  }
  return out
}

/** What a command is counted under: the directory it is started in and its compared form. */
const commandId = (cwd, command) => sha256(`${cwd}\0${canonical(command)}`).slice(0, 32)

/**
 * What changes from one run of a failing command to the next without the
 * failure changing, each with what it is read as. In this order:
 *
 * - colour and cursor codes (ANSI escape sequences) are left out;
 * - a path under a temporary folder, `/tmp`, `/var/tmp` or `/var/folders`,
 *   with or without `/private` in front, is `<tmp>`, as far as the path goes;
 * - a number written `0x…` is `<addr>`;
 * - a date, a clock time, or one after the other, is `<time>`;
 * - a duration, which is a number and a unit of time from `ns` to `hours`,
 *   is `<time>`, and so is one written in several parts (`1 min 9 sec`,
 *   `0m1.920s`); times that follow one another are one `<time>`;
 * - the number after the word `pid` or `process` is `<pid>`;
 * - every run of whitespace is one space.
 *
 * Everything else is the error: its words, the exit code, the names of files,
 * line numbers, counts. This recognises a failure that came back. It does not
 * understand one, and it is not meant to: an error that prints something new
 * every time (a random port, a request id) is a new error every time.
 */
const UNIT_OF_TIME = '(?:ns|µs|μs|us|ms|secs?|seconds?|mins?|minutes?|hrs?|hours?|[smh])'
const AMOUNT_OF_TIME = `\\d+(?:[.,]\\d+)?[ \\t]?${UNIT_OF_TIME}`
const NOISE = [
  [/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g, ''],
  [/(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)\/[^\s"'`<>()[\]{},;:]*/g, '<tmp>'],
  [/\b0x[0-9a-f]+\b/gi, '<addr>'],
  [/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g, '<time>'],
  [/\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?/g, '<time>'],
  [new RegExp(`\\b${AMOUNT_OF_TIME}(?:[ \\t]?${AMOUNT_OF_TIME})*(?![A-Za-z])`, 'g'), '<time>'],
  [/<time>(?:\s*<time>)+/g, '<time>'],
  [/\b(pid|process)(\s*[=:#]?\s*)\d+\b/gi, '$1$2<pid>'],
  [/\s+/g, ' '],
]

/**
 * An error as it is compared: its first `COMPARED_ERROR` characters, with
 * everything in `NOISE` read as the same wherever it appears. What differs
 * only beyond those characters does not make it another error.
 */
function comparedError(error) {
  let text = String(error ?? '').slice(0, COMPARED_ERROR)
  for (const [noise, as] of NOISE) text = text.replace(noise, as)
  return text.trim()
}

/** What two failures have in common when they are the same failure. */
const errorId = (error) => sha256(comparedError(error)).slice(0, 32)

const fresh = (sessionId) => ({ version: VERSION, session_id: sessionId, commands: {}, attempts: {} })

const isCount = (entry) =>
  isPlainObject(entry) &&
  typeof entry.cwd === 'string' &&
  typeof entry.command === 'string' &&
  Array.isArray(entry.typed_as) &&
  entry.typed_as.every((typed) => typeof typed === 'string') &&
  Number.isSafeInteger(entry.failures) &&
  entry.failures >= 1 &&
  typeof entry.error_id === 'string' &&
  typeof entry.last_error === 'string'
const isAttempt = (attempt) => isPlainObject(attempt) && typeof attempt.typed === 'string' && typeof attempt.cwd === 'string'

/** Whether `value` is a record this version of the harness wrote, whole. */
const isRecord = (value) =>
  isPlainObject(value) && value.version === VERSION && isPlainObject(value.commands) && isPlainObject(value.attempts) && Object.values(value.commands).every(isCount) && Object.values(value.attempts).every(isAttempt)

/**
 * A session's counts as they are on disk, or `null` when it has none. Throws
 * when the file is there and is not a record: every line of it is read by
 * code that trusts its shape, so a record is used whole or not at all.
 */
function readRecord(file) {
  const value = readJson(file)
  if (value !== null && !isRecord(value)) throw new Error('the file is not a retry record this version of the harness wrote')
  return value
}

/**
 * The counts, for a hook that only looks. A record that cannot be read counts
 * for nothing, so it stops nothing; it is reported and started again by the
 * next write, which follows at once.
 */
function look(file) {
  try {
    return readRecord(file)
  } catch {
    return null
  }
}

/** The count a typed command falls under: its own, or that of the command it was rewritten into. */
function find(counts, typed) {
  if (!counts) return null
  return counts.commands[typed] ?? Object.values(counts.commands).find((entry) => entry.typed_as.includes(typed)) ?? null
}

/**
 * Read a session's counts, let `alter` change them, and write them back, all
 * under the file's lock.
 *
 * A record that is damaged is started again, and that is logged: counts that
 * cannot be trusted must not stop a command, and must not keep the session
 * from being counted for the rest of its life either. A file that cannot be
 * read at all is another matter, and is thrown for the guard to log.
 *
 * The first write of a session's record is also the one moment old sessions'
 * records are looked for, so that no later call pays for it.
 */
function change(sessionId, alter) {
  const file = countsFile(sessionId)
  const first = withLock(file, () => {
    let counts = null
    let damaged = false
    try {
      counts = readRecord(file)
    } catch (error) {
      if (typeof error.code === 'string') throw error
      damaged = true
      logError('retry', error, { file, note: 'the counts of this session could not be read and were started again' })
    }
    const began = counts === null
    counts ??= fresh(sessionId)
    if (alter(counts) === false && !damaged) return false // nothing changed, so nothing is written
    dropOldest(counts.commands, KEPT_COMMANDS)
    dropOldest(counts.attempts, KEPT_ATTEMPTS)
    writeJsonAtomic(file, counts)
    return began
  })
  if (first) removeIdle(dirname(file))
}

/**
 * Remove what sessions that ended long ago left in the folder of counts:
 * every file, and every empty folder (a lock nobody holds), last written
 * more than `IDLE_FOR_MS` ago. Done outside the lock, since it touches other
 * sessions' files and not this one's. Never throws: an entry another process
 * removed first, or one that cannot be removed, is passed over.
 */
function removeIdle(folder) {
  const before = Date.now() - IDLE_FOR_MS
  let names
  try {
    names = readdirSync(folder)
  } catch (error) {
    logError('retry', error, { folder, note: 'the records of old sessions could not be looked for' })
    return
  }
  for (const name of names) {
    const path = join(folder, name)
    try {
      const entry = lstatSync(path)
      if (entry.mtimeMs >= before) continue
      if (entry.isDirectory()) rmdirSync(path)
      else rmSync(path)
    } catch {
      // Deliberately empty, for the reason above.
    }
  }
}

/** Cut a list down to its `keep` newest entries. Both lists are kept oldest first. */
function dropOldest(list, keep) {
  const keys = Object.keys(list)
  for (const key of keys.slice(0, Math.max(0, keys.length - keep))) delete list[key]
}

/**
 * Whether `id` can name a call in the list of calls still running. It is the
 * key of a plain object, so it has to be an ordinary word: one that starts
 * with a letter or a digit, as Claude Code's ids do.
 */
const isCallId = (id) => typeof id === 'string' && /^[A-Za-z0-9][\w-]{0,127}$/.test(id)

/** Take a call that was asked for off the list of calls still running; `null` when it was never on it. */
function settle(counts, toolUseId) {
  if (!isCallId(toolUseId) || !Object.hasOwn(counts.attempts, toolUseId)) return null
  const attempt = counts.attempts[toolUseId]
  delete counts.attempts[toolUseId]
  return attempt
}

/**
 * What is on record for the command an agent is asking for: `{ cwd, command,
 * typed_as, failures, error_id, last_error, last_failed }`, or `null` when it
 * has not failed in this session. `failures` is how many times in a row it
 * has failed with its last error.
 */
export function failed({ sessionId, cwd, command }) {
  return find(look(countsFile(sessionId)), commandId(cwd, command))
}

/**
 * A call is about to run: keep the line as it was typed, and where, under the
 * call's id, so that its outcome can be matched to it whatever another hook
 * turns the line into.
 */
export function rememberAttempt({ sessionId, toolUseId, cwd, command }) {
  if (!isCallId(toolUseId)) return
  change(sessionId, (counts) => {
    counts.attempts[toolUseId] = { typed: commandId(cwd, command), cwd, at: new Date().toISOString() }
  })
}

/**
 * Count one failure of `command`, the line as it ran: one more when its
 * error is the same as that of the failure before it, and the first of a new
 * count when it is not. Hooks of one session run as separate processes and
 * several may report a failure at the same moment, so the count is read,
 * raised and written back under the file's lock.
 */
export function recordFailure({ sessionId, toolUseId, cwd, command, error }) {
  change(sessionId, (counts) => {
    const attempt = settle(counts, toolUseId)
    const place = attempt?.cwd ?? cwd
    const ran = commandId(place, command)
    const same = errorId(error)
    const entry = counts.commands[ran] ?? { cwd: place, command: brief(command, SHOWN_COMMAND), typed_as: [], failures: 0, error_id: same, last_error: '', last_failed: null }
    entry.failures = entry.error_id === same ? entry.failures + 1 : 1
    entry.error_id = same
    entry.last_error = brief(error, SHOWN_ERROR)
    entry.last_failed = new Date().toISOString()
    if (attempt && attempt.typed !== ran && !entry.typed_as.includes(attempt.typed)) entry.typed_as = [...entry.typed_as, attempt.typed].slice(-KEPT_TYPED)
    // Put last, so the list stays in the order its commands last failed.
    delete counts.commands[ran]
    counts.commands[ran] = entry
  })
}

/**
 * The call ended with nothing to count: it was interrupted. It is taken off
 * the list of calls still running, and no count changes.
 */
export function forgetAttempt({ sessionId, toolUseId }) {
  if (look(countsFile(sessionId)) === null) return
  change(sessionId, (counts) => settle(counts, toolUseId) !== null)
}

/**
 * The command ran and did not fail: its count starts again, under the line
 * that ran and under the line that was typed.
 */
export function recordSuccess({ sessionId, toolUseId, cwd, command }) {
  if (look(countsFile(sessionId)) === null) return // nothing was ever counted or asked for in this session
  change(sessionId, (counts) => {
    const attempt = settle(counts, toolUseId)
    const worked = new Set([commandId(attempt?.cwd ?? cwd, command)])
    if (attempt) worked.add(attempt.typed)
    let changed = attempt !== null
    for (const [id, entry] of Object.entries(counts.commands)) {
      if (!worked.has(id) && !entry.typed_as.some((typed) => worked.has(typed))) continue
      delete counts.commands[id]
      changed = true
    }
    return changed
  })
}

/**
 * What one settings file says about the limit: `{ limit, problems }`, where
 * `limit` is a number, `Infinity` for `"off"`, or `undefined` when the file
 * sets none that can be used. A file that is missing or cannot be read says
 * nothing here: `readConfig` has already said what is wrong with it.
 */
function limitIn(file) {
  let settings = null
  try {
    settings = readJson(file)
  } catch {
    // Not JSON, or not readable: ignored whole, as the settings loader ignores it.
  }
  if (!isPlainObject(settings) || !Object.hasOwn(settings, 'retry')) return { problems: [] }

  const named = tildify(file)
  const retry = settings.retry
  if (!isPlainObject(retry)) return { problems: [`"retry" in ${named} must be an object such as { "limit": ${DEFAULT_LIMIT} }, so it was ignored.`] }

  const problems = Object.keys(retry)
    .filter((key) => key !== 'limit')
    .map((key) => `${named} has "retry.${key}", which is not a setting, so it does nothing. The only one is "retry.limit".`)
  if (!Object.hasOwn(retry, 'limit')) return { problems }
  if (retry.limit === OFF) return { limit: Infinity, set: retry.limit, problems }
  if (Number.isSafeInteger(retry.limit) && retry.limit >= 1) return { limit: retry.limit, set: retry.limit, problems }
  problems.push(`${named} sets "retry.limit" to ${JSON.stringify(retry.limit)}, which is neither a whole number of 1 or more nor "${OFF}", so it was ignored.`)
  return { problems }
}

/**
 * The limit for the place a session is working in.
 *
 * Returns `{ limit, problems, files }`. The person-wide settings in the
 * harness home set the limit, to any number or to `"off"` (`Infinity` here). A
 * repository's own settings can only make it stricter: a repository file is
 * something an agent working there can write, so it may lower the limit and
 * never raise it or switch it off. `problems` is what was not used, as
 * sentences, each already in the error log: a settings file that was ignored,
 * a value that is not a limit, a repository asking for more. None of them
 * loosens anything, so they go into the refusal, where the person who expected
 * another limit will meet them. `files` is where the settings were read from.
 *
 * The settings loader merges the two files and does not say which file a
 * value came from, so each file's `retry` is read here a second time.
 */
export function retryLimit(cwd) {
  const { problems: ignored, files } = readConfig(cwd)
  const person = limitIn(files.person)
  const repo = files.repo ? limitIn(files.repo) : { problems: [] }
  const problems = [...person.problems, ...repo.problems]

  let limit = person.limit ?? DEFAULT_LIMIT
  if (repo.limit !== undefined) {
    if (repo.limit <= limit) limit = repo.limit
    else problems.push(`${tildify(files.repo)} sets "retry.limit" to ${JSON.stringify(repo.set)}. A repository's settings can lower the limit, and never raise it or switch it off, so the limit stays at ${limit}.`)
  }
  for (const problem of problems) logError('retry', new Error(problem), { files })
  return { limit, problems: [...ignored, ...problems], files }
}

/** What was not used in the settings, for the agent to pass on; empty when everything was. */
function settingsNote({ problems, files }) {
  if (!problems.length) return ''
  const read = [files.person, files.repo].filter(Boolean).map(tildify).join(' and ')
  return `\n\nThe harness settings hold something that was not used, and a setting that cannot be used never raises the limit or switches it off. Tell the person. Settings are read from ${read}.\n${problems.map((problem) => `- ${problem}`).join('\n')}`
}

/**
 * What an agent reads in place of the result of an attempt that was refused.
 * `typed` is the line it asked for; the line that ran is shown beside it when
 * another hook had made it a different one. `limit`, `problems` and `files`
 * are what `retryLimit` returned.
 */
export function attemptRefused({ entry, typed, limit, problems = [], files = {} }) {
  const one = entry.failures === 1
  const asked = brief(typed, SHOWN_COMMAND)
  return [
    'Refused by the harness: this command was not run.',
    '',
    `Retry limit: ${entry.failures} identical attempt${one ? '' : 's'} at this command ${one ? 'has' : 'have'} failed in this session, and the limit is ${limit}, so it is not tried again.`,
    `Command: ${asked}`,
    ...(asked === entry.command ? [] : [`Ran as: ${entry.command}`]),
    `Last error: ${entry.last_error}`,
    'Instead: change approach, or stop and escalate to a person with the command, the error and what you have tried. The same command reworded is not a change of approach.',
  ].join('\n') + settingsNote({ problems, files })
}
