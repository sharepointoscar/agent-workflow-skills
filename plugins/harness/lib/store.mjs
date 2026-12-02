/**
 * Small JSON files that several hook processes may write at once.
 *
 * Hooks run as separate processes, and Claude Code runs the hooks for one
 * event in parallel: two subagents that stop together start two writers for
 * the same file. A write is therefore read-change-write under a lock, and the
 * file itself is replaced in one step so a reader never sees half of it.
 */

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * What the harness keeps holds command lines, file paths and stack traces, so
 * the folders and files it creates are for their owner alone.
 */
export const PRIVATE_DIR = 0o700
export const PRIVATE_FILE = 0o600

/** The parsed file, or `null` when there is no file. Throws when the file is not JSON. */
export function readJson(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  return JSON.parse(text)
}

/** Write `value` to `path` by writing a sibling file and renaming it over the target. */
export function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: PRIVATE_DIR })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: PRIVATE_FILE })
  renameSync(temporary, path)
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Run `fn`, and let it fail for any of the reasons in `codes`. Returns whether it ran. */
function attempt(fn, ...codes) {
  try {
    fn()
    return true
  } catch (error) {
    if (codes.includes(error.code)) return false
    throw error
  }
}

/**
 * A lock is a folder beside the file, `<file>.lock`, that holds one file: the
 * record of the process that owns it, named `owner-<pid>-<random>` and saying
 * which process on which machine took it and when that process started.
 *
 * The folder is made somewhere else, record and all, and moved into place in
 * one step, so a lock is never seen without its owner. The record's name is
 * that one taking of the lock: whoever removes a lock removes that record by
 * its name, and so can never remove a lock taken after the one it looked at.
 */
const OWNER_RECORD = /^owner-\d+-[0-9a-f]{12}$/

/** The reasons a folder cannot be moved onto the lock's path because something is already there. */
const TAKEN = ['ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES', 'ENOTDIR']

/** What is said when the lock's path holds something the harness did not put there. */
const inTheWay = (lock, what) =>
  new Error(`could not lock: ${lock} is in the way and is not a lock (a lock is a folder that holds one owner record, and this is ${what}). It was left as it is. Remove it, and the next write goes through.`)

/**
 * What is said when a lock that is over cannot be taken over because it cannot
 * be removed: a lock folder that lets nothing in it be removed, or an owner
 * record that is no file. Trying again changes nothing, so it is not waited
 * for, and the system's own error alone would not say that a lock is stuck.
 */
const cannotRemove = (path, lock, found, error) =>
  new Error(
    `could not lock ${path}: the lock at ${lock} was left behind (${found.state === 'gone' ? 'the process that took it is gone' : found.why}) and could not be removed (${error.message}). It was left as it is. Remove it, and the next write goes through.`,
  )

/** Whether process `pid` of this machine is running: `true`, `false`, or `null` when that cannot be told. */
function isRunning(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  try {
    process.kill(pid, 0) // signal 0 sends nothing: it only asks whether the process is there
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    if (error.code === 'EPERM') return true // it is there, and belongs to another account
    return null
  }
}

const START_TIME_WAIT_MS = 2000

/**
 * When process `pid` of this machine started, as `ps` tells it, or `null`
 * when that cannot be read: the process is gone, or this system has no `ps`
 * that answers `-o lstart=`. The answer is only ever compared with another
 * answer to the same question, so it is kept as `ps` wrote it; the time zone
 * and the language are fixed so that two processes always get the same text.
 */
function startedAt(pid) {
  const asked = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: START_TIME_WAIT_MS,
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  })
  if (asked.error || asked.status !== 0) return null
  return asked.stdout.trim().replace(/\s+/g, ' ') || null
}

/** When this process started. It is asked once, however many locks the process takes. */
let ownStart
const ownStartedAt = () => (ownStart === undefined ? (ownStart = startedAt(process.pid)) : ownStart)

/** How long a start time that matched is trusted before `ps` is asked about the same lock again. */
const RECHECK_MS = 1000

/**
 * Whether the running process `owner.pid` is another process than the one
 * that took the lock: a process number is given out again once its process is
 * gone, so a lock left by a dead writer can name a process that is alive.
 * The record says when its process started, and a process that started at
 * another time is not it.
 *
 * `false` whenever that cannot be shown: a record that names no start time,
 * as one written before this did, or a start time that cannot be read now.
 * A lock is never taken from a process that may be its owner. `matched`
 * remembers, by record, when a start time last matched.
 */
function isAnotherProcess(owner, record, matched) {
  if (typeof owner.started_at !== 'string') return false
  if (Date.now() - (matched.get(record) ?? -Infinity) < RECHECK_MS) return false
  const now = startedAt(owner.pid)
  if (now === null) return false
  if (now !== owner.started_at) return true
  matched.set(record, Date.now())
  return false
}

/**
 * What is at the lock's path right now:
 *
 * - `free`: nothing. The lock can be taken.
 * - `held`: a lock whose owner is a running process of this machine.
 * - `gone`: a lock whose owner is a process of this machine that is not
 *   running, or whose process number now belongs to another process.
 * - `unknown`: a lock whose owner cannot be checked: a folder with no record,
 *   a record that cannot be read, or one taken on another machine. `ageMs` is
 *   how long it has been there.
 * - `changed`: it was released or taken over while it was being looked at.
 *
 * Anything else was not put there by the harness and cannot be waited out, so
 * it is thrown as the reason: a file, a link, or a folder that holds something
 * other than one owner record.
 */
function look(lock, matched) {
  let found
  let entries
  try {
    found = lstatSync(lock)
    if (!found.isDirectory()) throw inTheWay(lock, found.isSymbolicLink() ? 'a link' : 'a file')
    entries = readdirSync(lock)
  } catch (error) {
    if (error.code === 'ENOENT') return { state: 'free' }
    throw error
  }
  const ageMs = Date.now() - found.mtimeMs
  if (entries.length === 0) return { state: 'unknown', record: null, ageMs, why: 'it does not say which process holds it' }
  if (entries.length > 1 || !OWNER_RECORD.test(entries[0])) throw inTheWay(lock, 'a folder with something else in it')

  const record = entries[0]
  let owner
  try {
    owner = JSON.parse(readFileSync(join(lock, record), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return { state: 'changed' }
    return { state: 'unknown', record, ageMs, why: 'its owner record cannot be read' }
  }
  if (owner?.host !== hostname()) return { state: 'unknown', record, ageMs, why: `it was taken on another machine (${String(owner?.host).slice(0, 80)})` }
  const running = isRunning(owner.pid)
  if (running === null) return { state: 'unknown', record, ageMs, why: 'its owner record names no process that can be checked' }
  if (!running || isAnotherProcess(owner, record, matched)) return { state: 'gone', record }
  return { state: 'held', why: `it is held by process ${owner.pid}, which is still running` }
}

/**
 * Remove the lock that `look()` found, and only that one: its owner record by
 * name, then the folder if nothing is in it. A lock taken since by someone
 * else has another record, so neither step can touch it.
 */
function remove(lock, record) {
  if (record) attempt(() => unlinkSync(join(lock, record)), 'ENOENT', 'ENOTDIR')
  attempt(() => rmdirSync(lock), 'ENOENT', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR')
}

/**
 * Run `fn` while holding the lock for `path`, and return what it returns.
 * Keep `fn` short: do the slow work before asking for the lock.
 *
 * A lock another writer holds is waited for, up to `waitMs`. How long depends
 * on what can be told about its owner:
 *
 * - The owner is a running process of this machine: the lock is never taken
 *   from it, however long it holds it. A writer that is alive is never robbed.
 * - The owner is a process of this machine that is gone, as when a hook is
 *   killed half-way: the lock is taken over at once.
 * - The owner's process number is running but belongs to another process,
 *   which started at another time than the lock's record says: the owner is
 *   gone all the same, and the lock is taken over at once.
 * - The owner cannot be checked: the lock is taken over once it has been there
 *   for `staleMs`, about two seconds.
 *
 * No lock is taken over for its age alone. Where the start time of a process
 * cannot be read (a system whose `ps` does not tell it, or a record written
 * before records said it), a lock left under a process number that was given
 * out again looks held for as long as that process runs, and writers give up
 * after `waitMs` saying which process that is.
 *
 * It never waits without end. The time left is checked on every pass, whatever
 * the pass found, and something at the lock's path that is not a lock is
 * thrown as the reason instead of being waited for. So is a lock that is over
 * and cannot be removed: nothing a writer does again will take it over.
 */
export function withLock(path, fn, { waitMs = 15000, staleMs = 2000 } = {}) {
  const lock = `${path}.lock`
  mkdirSync(dirname(path), { recursive: true, mode: PRIVATE_DIR })

  // The lock is built beside its place, owner record and all.
  const record = `owner-${process.pid}-${randomBytes(6).toString('hex')}`
  const built = `${lock}.${record.slice('owner-'.length)}.tmp`
  mkdirSync(built, { mode: PRIVATE_DIR })
  writeFileSync(join(built, record), `${JSON.stringify({ pid: process.pid, host: hostname(), started_at: ownStartedAt(), taken_at: new Date().toISOString() })}\n`, { mode: PRIVATE_FILE })

  const deadline = Date.now() + waitMs
  const matched = new Map() // owner record -> when its process was last seen to be the one that took the lock
  let why = 'another writer took it first each time it was free'
  try {
    for (;;) {
      const found = look(lock, matched)
      // Moving the built folder into place takes the lock in one step, and
      // fails when a lock is there.
      if (found.state === 'free' && attempt(() => renameSync(built, lock), ...TAKEN)) break
      const isOver = found.state === 'gone' || (found.state === 'unknown' && found.ageMs > staleMs)
      if (isOver) {
        try {
          remove(lock, found.record)
        } catch (error) {
          throw cannotRemove(path, lock, found, error)
        }
      } else if (found.why) why = found.why
      if (Date.now() > deadline) throw new Error(`could not lock ${path} within ${waitMs} ms: ${why}`)
      if (!isOver && found.state !== 'changed') sleep(25) // held, or lost the race for a free lock: wait; otherwise look again at once
    }
  } catch (error) {
    remove(built, record)
    throw error
  }

  try {
    return fn()
  } finally {
    remove(lock, record)
  }
}
