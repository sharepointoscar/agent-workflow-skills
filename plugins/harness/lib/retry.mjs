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
 * Unless it keeps failing for too long: a backstop counts the failures of a
 * command in a row whatever their errors were, and once there are as many as
 * the backstop allows, the next attempt is refused too. An error that names
 * something new each time, a port picked at random or a count that goes up,
 * cannot be told from progress, and the backstop is what stops such a loop.
 * A success starts both counts again.
 *
 * A command that was stopped is tried again once a person has replied: the
 * refusal sends the agent to a person, and the person answering is what it
 * was sent for. Nothing else that starts a turn does this. Claude Code runs
 * the prompt hook for a message a person sends, and also for a background
 * subagent reporting back and for a wake-up the agent scheduled for itself,
 * and hands the hook the same fields each time. Who started the turn is in
 * the session's transcript (`promptSource` and `origin` on the prompt's
 * line), which is written after the hook has run. So a
 * prompt is only noted when it arrives, and the transcript is asked who sent
 * it when a stopped command is next asked for.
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
import { readRootFile, softenedIn } from './gates/root-settings.mjs'
import { harnessHome, logError, tildify } from './home.mjs'
import { readJson, withLock, writeJsonAtomic } from './store.mjs'
import { readTranscript } from './transcript.mjs'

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

/**
 * How many times in a row the same command may fail, whatever its errors
 * were, before the next attempt is refused, unless a person set another
 * number: `{ "retry": { "backstop": 10 } }`. The same values as the limit.
 */
export const DEFAULT_BACKSTOP = 10
const OFF = 'off'
const SETTINGS = { limit: DEFAULT_LIMIT, backstop: DEFAULT_BACKSTOP }

const VERSION = 1

/**
 * How much is kept. A command and an error can each be many kilobytes, and
 * the record is rewritten around every Bash call, so each is kept as its
 * opening characters: enough to recognise in a refusal, and no more of
 * somebody's output than that. A command is still told apart by all of it,
 * through its hash, and an error by its first `COMPARED_ERROR` characters,
 * through a hash too. The lists are bounded the same way: the commands that
 * failed most recently, the calls asked for most recently and not yet
 * answered, the typed lines known for one command, and the prompts that
 * arrived and are not yet known to be a person's or not.
 */
const SHOWN_COMMAND = 240
const SHOWN_ERROR = 300
const COMPARED_ERROR = 64_000
const KEPT_COMMANDS = 100
const KEPT_ATTEMPTS = 100
const KEPT_TYPED = 8
const KEPT_REPLIES = 8
const PATH_LENGTH = 4096

/**
 * How long a session's record outlives its last Bash call. A session that is
 * still going rewrites its record on every call, so a record this old belongs
 * to a session nobody is in. If that session is resumed after its record was
 * removed, it starts at zero.
 */
const IDLE_FOR_MS = 7 * 24 * 60 * 60 * 1000

const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Half of a character that takes two UTF-16 units: one that is not followed, or not preceded, by its other half. */
const HALF_CHARACTER = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/**
 * Text on one line, every run of whitespace one space, cut to `max` characters
 * with a mark where it was cut. A cut that falls inside a character of two
 * units (an emoji) leaves half of it, and so may the text as it arrives; a
 * half is written as the replacement character, since text with half a
 * character in it is not text a strict JSON reader accepts, and this is
 * written to disk and handed to Claude Code.
 */
function brief(text, max) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  return (line.length > max ? `${line.slice(0, max - 1)}…` : line).replace(HALF_CHARACTER, '\uFFFD')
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
 * - a UUID is `<id>`, and so is a run of 12 or more hexadecimal digits that
 *   has both a digit and a letter in it: a request id, a digest, a container
 *   id. A tool makes these up for each run, and an agent that gets the same
 *   refusal from a service with a new request id each time is failing the
 *   same way. Twelve, because that is the shortest id tools print that is
 *   new each run (a container's); a commit's short id is 7 and does not
 *   change from run to run. Both a digit and a letter, so that a count of
 *   many digits and a word of the letters a to f stay what they are;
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
 * understand one, and it is not meant to: an error that prints something else
 * new every time (a random port, an id in another form, a time with no unit)
 * is a new error every time.
 */
const UNIT_OF_TIME = '(?:ns|µs|μs|us|ms|secs?|seconds?|mins?|minutes?|hrs?|hours?|[smh])'
const AMOUNT_OF_TIME = `\\d+(?:[.,]\\d+)?[ \\t]?${UNIT_OF_TIME}`
const NOISE = [
  [/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g, ''],
  [/(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)\/[^\s"'`<>()[\]{},;:]*/g, '<tmp>'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>'],
  [/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/gi, '<id>'],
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

const fresh = (sessionId) => ({ version: VERSION, session_id: sessionId, commands: {}, attempts: {}, replies: [], person_replied_at: null })

const isCount = (entry) =>
  isPlainObject(entry) &&
  typeof entry.cwd === 'string' &&
  typeof entry.command === 'string' &&
  Array.isArray(entry.typed_as) &&
  entry.typed_as.every((typed) => typeof typed === 'string') &&
  Number.isSafeInteger(entry.failures) &&
  entry.failures >= 0 &&
  // Not in a record written before the backstop: see `inARow`.
  (entry.in_a_row === undefined || (Number.isSafeInteger(entry.in_a_row) && entry.in_a_row >= 0)) &&
  typeof entry.error_id === 'string' &&
  typeof entry.last_error === 'string' &&
  (entry.released_at === undefined || typeof entry.released_at === 'string')
const isAttempt = (attempt) => isPlainObject(attempt) && typeof attempt.typed === 'string' && typeof attempt.cwd === 'string'
const isReply = (reply) => isPlainObject(reply) && typeof reply.prompt_id === 'string' && typeof reply.at === 'string' && typeof reply.transcript === 'string'

/** Whether `value` is a record this version of the harness wrote, whole. */
const isRecord = (value) =>
  isPlainObject(value) &&
  value.version === VERSION &&
  isPlainObject(value.commands) &&
  isPlainObject(value.attempts) &&
  Array.isArray(value.replies) &&
  (value.person_replied_at === null || typeof value.person_replied_at === 'string') &&
  Object.values(value.commands).every(isCount) &&
  Object.values(value.attempts).every(isAttempt) &&
  value.replies.every(isReply)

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

/**
 * How many times in a row a command has failed, whatever the errors were. A
 * record written before the backstop existed kept only the failures with the
 * same error, and those were failures in a row as well, so such a record
 * keeps working: it is read as having that many.
 */
const inARow = (entry) => entry.in_a_row ?? entry.failures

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
 * Whether `id` can name a call or a prompt in the record. A call's id is the
 * key of a plain object, so it has to be an ordinary word: one that starts
 * with a letter or a digit, as Claude Code's ids do.
 */
const isId = (id) => typeof id === 'string' && /^[A-Za-z0-9][\w-]{0,127}$/.test(id)

/** Take a call that was asked for off the list of calls still running; `null` when it was never on it. */
function settle(counts, toolUseId) {
  if (!isId(toolUseId) || !Object.hasOwn(counts.attempts, toolUseId)) return null
  const attempt = counts.attempts[toolUseId]
  delete counts.attempts[toolUseId]
  return attempt
}

/**
 * What is on record for the command an agent is asking for: `{ cwd, command,
 * typed_as, failures, in_a_row, error_id, last_error, last_failed }`, or
 * `null` when it has not failed in this session. `failures` is how many times
 * in a row it has failed with its last error, `in_a_row` how many times in a
 * row it has failed at all; both are 0 for a command a person's reply
 * released, which then carries `released_at`.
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
  if (!isId(toolUseId)) return
  change(sessionId, (counts) => {
    counts.attempts[toolUseId] = { typed: commandId(cwd, command), cwd, at: new Date().toISOString() }
  })
}

/**
 * Count one failure of `command`, the line as it ran: one more when its
 * error is the same as that of the failure before it, and the first of a new
 * count when it is not. Its failures in a row go up by one either way. Hooks
 * of one session run as separate processes and
 * several may report a failure at the same moment, so the count is read,
 * raised and written back under the file's lock.
 */
export function recordFailure({ sessionId, toolUseId, cwd, command, error }) {
  change(sessionId, (counts) => {
    const attempt = settle(counts, toolUseId)
    const place = attempt?.cwd ?? cwd
    const ran = commandId(place, command)
    const same = errorId(error)
    const entry = counts.commands[ran] ?? { cwd: place, command: brief(command, SHOWN_COMMAND), typed_as: [], failures: 0, in_a_row: 0, error_id: same, last_error: '', last_failed: null }
    entry.in_a_row = inARow(entry) + 1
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
 * The call ended with nothing to count: it was interrupted, or it is running
 * in the background where the agent started it. It is taken off the list of
 * calls still running, and no count changes.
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
 * A prompt has arrived in the session's own conversation. It may be the
 * person replying, and nothing handed to the hook says whether it is, so it
 * is put on the list of prompts to ask the transcript about, with the time it
 * arrived. Nothing is written when nothing has failed in the session: there
 * is then nothing a reply could release.
 *
 * The time it arrived is not yet the time a person replied. Claude Code also
 * runs the prompt hook when a background command reports back to a run that
 * is still going, and hands it the id of the prompt that started the run
 * (seen live on 2.1.311), which is a person's. When the person wrote is read
 * from the transcript with the rest.
 */
export function noteReply({ sessionId, promptId, transcript }) {
  const seen = look(countsFile(sessionId))
  if (!seen || !Object.values(seen.commands).some((entry) => entry.failures >= 1)) return
  if (!isId(promptId) || typeof transcript !== 'string' || !transcript || transcript.length > PATH_LENGTH) {
    logError('retry', new Error("a prompt arrived without an id or without a transcript to look it up in, so it is not taken for a person's reply"), { session_id: sessionId })
    return
  }
  // A full list is first cut down to the prompts that are still not known, so that a person's reply is never the one dropped.
  if (seen.replies.length >= KEPT_REPLIES) settleReplies(sessionId)
  change(sessionId, (counts) => {
    if (counts.replies.some((reply) => reply.prompt_id === promptId)) return false
    counts.replies = [...counts.replies, { prompt_id: promptId, at: new Date().toISOString(), transcript }].slice(-KEPT_REPLIES)
  })
}

/**
 * Who started each of these turns, by what Claude Code wrote in the session's
 * transcript about the prompt: a map from prompt id to `'person'` or
 * `'system'`, with nothing for a prompt the transcript does not speak of.
 *
 * A turn Claude Code started on its own is written with `promptSource:
 * "system"` (seen for a background agent reporting back, which also has an
 * `origin` of kind `task-notification`, and for a scheduled prompt, which has
 * none). Such a line is never a person's, whatever else it says.
 *
 * A person's prompt is written with `origin: { kind: "human" }` by an
 * interactive session (`promptSource` then says how it was sent: `"typed"`,
 * `"queued"`, `"suggestion_accepted"`), and with no `origin` and
 * `promptSource: "sdk"` by a headless one. So a line is a person's when its
 * origin is of kind `human`, or when it has no origin and names a source that
 * is not the system.
 *
 * A prompt is a person's when a line of it is, and no line of it is the
 * system's or says something else: an origin of another kind, or one that is
 * not an object, is not recognised. A prompt that is neither is not known,
 * and is nobody's reply.
 *
 * A person's line also says when it was written (`timestamp`, which Claude
 * Code puts on every line), and that is when the person replied.
 *
 * Returns `{ senders, written, unread }`; `written` maps each prompt a
 * person sent to the time of the last line a person wrote under it, with
 * nothing for a prompt whose lines do not say when, and `unread` maps each
 * transcript that could not be read to the reason.
 */
function whoSent(replies) {
  const said = new Map() // prompt id → what its lines say of who sent it
  const written = new Map() // prompt id → when the last line a person wrote under it was written
  const unread = new Map()
  const wanted = new Map() // transcript path → the prompt ids to look for in it
  for (const reply of replies) wanted.set(reply.transcript, (wanted.get(reply.transcript) ?? new Set()).add(reply.prompt_id))
  for (const [transcript, ids] of wanted) {
    try {
      readTranscript(transcript, (entry) => {
        if (entry.type !== 'user' || entry.isSidechain === true || !ids.has(entry.promptId)) return
        const sender = senderOf(entry)
        if (sender) said.set(entry.promptId, (said.get(entry.promptId) ?? new Set()).add(sender))
        const at = sender === 'person' ? writtenAt(entry) : null
        if (at !== null && !(written.get(entry.promptId) >= at)) written.set(entry.promptId, at)
      })
    } catch (error) {
      unread.set(transcript, brief(error?.message ?? error, SHOWN_ERROR))
    }
  }
  const senders = new Map()
  for (const [promptId, all] of said) {
    if (all.has('system')) senders.set(promptId, 'system')
    else if (all.has('person') && !all.has('unrecognised')) senders.set(promptId, 'person')
  }
  return { senders, written, unread }
}

/** When a line of a transcript says it was written, as the record writes a time, or `null` when it does not say. */
function writtenAt(entry) {
  const time = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

/**
 * What one line of a transcript says of who sent its prompt: `'system'`,
 * `'person'`, `'unrecognised'`, or `null` for a line that does not speak of it
 * (the result of a tool call is written under its prompt too).
 */
function senderOf(entry) {
  if (entry.promptSource === 'system') return 'system'
  const origin = entry.origin ?? null
  if (origin === null) return typeof entry.promptSource === 'string' ? 'person' : (entry.promptSource ?? null) === null ? null : 'unrecognised'
  return isPlainObject(origin) && origin.kind === 'human' ? 'person' : 'unrecognised'
}

/**
 * Ask the transcript about every prompt on the list. A person's moves the
 * time a person last replied forward and leaves the list. That time is the
 * time of the person's line, and never later than the moment the prompt was
 * noted: a prompt noted again, when a background command reports back under
 * its id, is still a reply from when the person wrote it. A line that does
 * not say when it was written leaves only the moment the prompt was noted.
 *
 * A turn Claude Code started itself just leaves the list; one the transcript
 * does not speak of stays, to be asked about again, and with `complain` is
 * written in the error log, once: an agent that was stopped may ask for its
 * command any number of times, and the log must not grow with each.
 */
function settleReplies(sessionId, complain = false) {
  const pending = look(countsFile(sessionId))?.replies ?? []
  if (!pending.length) return
  const { senders, written, unread } = whoSent(pending)
  const unknown = []
  change(sessionId, (counts) => {
    let changed = false
    counts.replies = counts.replies.filter((reply) => {
      const sender = senders.get(reply.prompt_id)
      if (sender === undefined) {
        if (complain && reply.logged !== true) {
          reply.logged = true
          unknown.push(reply)
          changed = true
        }
        return true
      }
      if (sender === 'person') {
        const wrote = written.get(reply.prompt_id) // not there when the person's line does not say when it was written
        const at = wrote !== undefined && wrote < reply.at ? wrote : reply.at
        if (!(counts.person_replied_at >= at)) counts.person_replied_at = at
      }
      changed = true
      return false
    })
    return changed
  })
  for (const reply of unknown) {
    const reading = unread.get(reply.transcript)
    logError('retry', new Error(`Claude Code's transcript does not say a person sent prompt ${reply.prompt_id}, so it is not taken for a person's reply`), { transcript: reply.transcript, ...(reading ? { reading } : {}) })
  }
}

/**
 * Whether a person has replied since this command last failed. If one has,
 * the command is released: its count starts again from nothing and the record
 * says when the reply came. Asked only for a command that is at its limit.
 *
 * A reply releases what was stopped before it, each command when it is next
 * asked for. It does nothing for a failure that comes after it: the prompt
 * that starts a run cannot release what fails during the run.
 */
export function releasedByReply({ sessionId, cwd, command }) {
  const seen = look(countsFile(sessionId))
  if (!seen || (!seen.replies.length && !seen.person_replied_at)) return false
  settleReplies(sessionId, true)
  let released = false
  change(sessionId, (counts) => {
    const entry = find(counts, commandId(cwd, command))
    if (!entry || typeof entry.last_failed !== 'string' || !counts.person_replied_at || !(counts.person_replied_at > entry.last_failed)) return false
    entry.failures = 0
    entry.in_a_row = 0
    entry.released_at = counts.person_replied_at
    released = true
  })
  return released
}

const NO_SETTINGS = Object.freeze({ values: Object.freeze({}), set: Object.freeze({}), problems: Object.freeze([]) })

/**
 * What one settings file says about the limit and the backstop: `{ values,
 * set, problems }`. `values.limit` and `values.backstop` are each a number,
 * `Infinity` for `"off"`, or not there when the file sets none that can be
 * used; `set` is each as it was written. A file that is missing or cannot be
 * read says nothing here: `readConfig` has already said what is wrong with it.
 */
function settingsIn(file) {
  let settings = null
  try {
    settings = readJson(file)
  } catch {
    // Not JSON, or not readable: ignored whole, as the settings loader ignores it.
  }
  return retryIn(settings, file)
}

/** What the settings object `settings`, read from `file`, says about the limit and the backstop, as `settingsIn` gives it. */
function retryIn(settings, file) {
  const none = { values: {}, set: {}, problems: [] }
  if (!isPlainObject(settings) || !Object.hasOwn(settings, 'retry')) return none

  const named = tildify(file)
  const retry = settings.retry
  if (!isPlainObject(retry)) return { ...none, problems: [`"retry" in ${named} must be an object such as { "limit": ${DEFAULT_LIMIT} }, so it was ignored.`] }

  const keys = Object.keys(SETTINGS)
  const found = { values: {}, set: {}, problems: [] }
  for (const key of Object.keys(retry)) {
    if (!keys.includes(key)) {
      found.problems.push(`${named} has "retry.${key}", which is not a setting, so it does nothing. The settings are ${keys.map((name) => `"retry.${name}"`).join(' and ')}.`)
      continue
    }
    const value = retry[key]
    if (value === OFF || (Number.isSafeInteger(value) && value >= 1)) {
      found.values[key] = value === OFF ? Infinity : value
      found.set[key] = value
    } else found.problems.push(`${named} sets "retry.${key}" to ${written(value)}, which is neither a whole number of 1 or more nor "${OFF}", so it was ignored.`)
  }
  return found
}

/** A settings value as a person would recognise it: a number too large for JSON to hold, which it reads as `Infinity`, is not printed as `null`. */
const written = (value) => (typeof value === 'number' && !Number.isFinite(value) ? String(value) : JSON.stringify(value))

const LOWERS = { person: 'The person-wide settings', repo: "A repository's settings" }

/**
 * The limit and the backstop for the place a session is working in.
 *
 * Returns `{ limit, backstop, problems, files }`. The root-owned settings
 * file, `root` as `readRootFile()` reads it, sets each, to any number or to
 * `"off"` (`Infinity` here); left out, none is read. The person-wide settings
 * in the harness home and then a repository's own can only make them
 * stricter: an agent runs as the account that can write both, so each may
 * lower either and never raise one or switch it off. `problems` is what was
 * not used, as sentences, each already in the error log: a settings file that
 * was ignored, a value that is neither, a file asking for more. None of them
 * loosens anything, so they go into the refusal, where the person who
 * expected another number will meet them. `files` is where the settings were
 * read from, the root-owned file as `files.root`.
 *
 * The settings loader merges the two files and does not say which file a
 * value came from, so each file's `retry` is read here a second time.
 */
export function retryLimit(cwd, root = readRootFile(null)) {
  const { problems: ignored, files } = readConfig(cwd)
  const fromRoot = root.counts ? retryIn(root.settings, root.file) : NO_SETTINGS
  const person = settingsIn(files.person)
  const repo = files.repo ? settingsIn(files.repo) : NO_SETTINGS
  const problems = [...root.problems, ...fromRoot.problems, ...person.problems, ...repo.problems]
  const raisedOnlyIn = softenedIn(root.file, process.platform, 'retry')

  const held = {}
  for (const [key, fallback] of Object.entries(SETTINGS)) {
    held[key] = fromRoot.values[key] ?? fallback
    for (const [which, found] of [['person', person], ['repo', repo]]) {
      const asked = found.values[key]
      if (asked === undefined) continue
      if (asked <= held[key]) held[key] = asked
      else problems.push(`${tildify(files[which])} sets "retry.${key}" to ${JSON.stringify(found.set[key])}. ${LOWERS[which]} can lower the ${key}, and never raise it or switch it off, so the ${key} stays at ${held[key]}. ${raisedOnlyIn}`)
    }
  }
  const read = { root: root.file, ...files }
  for (const problem of problems) logError('retry', new Error(problem), { files: read })
  return { ...held, problems: [...ignored, ...problems], files: read }
}

/**
 * What stops a command that has failed before from being tried again:
 * `"limit"` when it has failed with the same error as often as the limit
 * allows, `"backstop"` when it has failed as many times in a row as the
 * backstop allows whatever the errors were, or `null` when neither. The limit
 * is named first when both hold, because it says more about the loop.
 */
export function stoppedBy(entry, { limit = DEFAULT_LIMIT, backstop = DEFAULT_BACKSTOP } = {}) {
  if (entry.failures >= limit) return 'limit'
  if (inARow(entry) >= backstop) return 'backstop'
  return null
}

/** What was not used in the settings, for the agent to pass on; empty when everything was. */
function settingsNote({ problems, files }) {
  if (!problems.length) return ''
  const named = [files.root, files.person, files.repo].filter(Boolean).map(tildify)
  const read = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named.join('')
  return `\n\nThe harness settings hold something that was not used, and a setting that cannot be used never raises the limit or switches it off. Tell the person. Settings are read from ${read}.\n${problems.map((problem) => `- ${problem}`).join('\n')}`
}

/**
 * What an agent reads in place of the result of an attempt that was refused.
 * `typed` is the line it asked for; the line that ran is shown beside it when
 * another hook had made it a different one. `limit`, `backstop`, `problems`
 * and `files` are what `retryLimit` returned. The first line after the
 * heading names what stopped the command: the limit, or the backstop.
 */
export function attemptRefused({ entry, typed, limit = DEFAULT_LIMIT, backstop = DEFAULT_BACKSTOP, problems = [], files = {} }) {
  const asked = brief(typed, SHOWN_COMMAND)
  return [
    'Refused by the harness: this command was not run.',
    '',
    stoppedBy(entry, { limit, backstop }) === 'backstop' ? backstopLine(entry, { limit, backstop }) : limitLine(entry, { limit }),
    `Command: ${asked}`,
    ...(asked === entry.command ? [] : [`Ran as: ${entry.command}`]),
    `Last error: ${entry.last_error}`,
    'Instead: change approach, or stop and escalate to a person with the command, the error and what you have tried. The same command reworded is not a change of approach. A reply from the person lets it be tried again.',
  ].join('\n') + settingsNote({ problems, files })
}

/** The line of a refusal that says the limit stopped the command. */
function limitLine(entry, { limit }) {
  const one = entry.failures === 1
  return `Retry limit: ${entry.failures} identical attempt${one ? '' : 's'} at this command ${one ? 'has' : 'have'} failed in this session, and the limit is ${limit}, so it is not tried again.${one ? '' : ' All of them failed with the same error.'}`
}

/**
 * The line of a refusal that says the backstop stopped the command, and why
 * the limit did not: its errors were not all the same. A limit that is
 * switched off is not named.
 */
function backstopLine(entry, { limit, backstop }) {
  const times = inARow(entry)
  const one = times === 1
  const why = entry.failures === times
    ? one ? '' : ' All of them failed with the same error.'
    : ` The errors were not all the same${Number.isFinite(limit) ? `, which is why the limit of ${limit} identical attempt${limit === 1 ? '' : 's'} did not stop it` : ''}.`
  return `Retry backstop: this command has failed ${times} time${one ? '' : 's'} in a row in this session, and the backstop is ${backstop}, so it is not tried again.${why}`
}
