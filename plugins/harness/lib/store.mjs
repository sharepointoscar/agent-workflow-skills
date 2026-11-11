/**
 * Small JSON files that several hook processes may write at once.
 *
 * Hooks run as separate processes, and Claude Code runs the hooks for one
 * event in parallel: two subagents that stop together start two writers for
 * the same file. A write is therefore read-change-write under a lock, and the
 * file itself is replaced in one step so a reader never sees half of it.
 */

import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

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

/** What is said when the lock's path holds something the harness did not put there. */
const inTheWay = (lock, what) =>
  new Error(`could not lock: ${lock} is in the way and is not a lock (a lock is an empty folder, and this is ${what}). It was left as it is. Remove it, and the next write goes through.`)

/**
 * Whether the lock at `lock` is gone: released by its holder since it was
 * found, or older than `staleMs` and removed here.
 *
 * Only an empty folder is ever removed, because that is all a lock is.
 * Anything else at the lock's path was not put there by the harness and
 * cannot be waited out, so it is thrown as the reason: a file or a link at
 * once, a folder with something in it once it is older than a lock may be.
 */
function lockIsGone(lock, staleMs) {
  let found
  try {
    found = lstatSync(lock)
  } catch (error) {
    if (error.code === 'ENOENT') return true // the holder released it between the two calls
    throw error
  }
  if (!found.isDirectory()) throw inTheWay(lock, found.isSymbolicLink() ? 'a link' : 'a file')
  if (Date.now() - found.mtimeMs <= staleMs) return false
  try {
    rmdirSync(lock)
  } catch (error) {
    if (error.code === 'ENOENT') return true // another waiter took it over first
    if (error.code === 'ENOTEMPTY' || error.code === 'EEXIST') throw inTheWay(lock, 'a folder with something in it')
    throw error
  }
  return true
}

/**
 * Run `fn` while holding the lock for `path`, and return what it returns.
 *
 * The lock is a directory beside the file, because creating a directory either
 * succeeds or fails as one step. A lock older than `staleMs` belonged to a
 * process that died holding it and is taken over; `waitMs` is longer than
 * `staleMs` so a waiter always outlasts a dead holder. Keep `fn` short: do the
 * slow work before asking for the lock.
 *
 * It never waits without end. The time left is checked on every pass, whatever
 * the pass found, and something at the lock's path that is not a lock is
 * thrown as the reason instead of being waited for.
 */
export function withLock(path, fn, { waitMs = 15000, staleMs = 10000 } = {}) {
  const lock = `${path}.lock`
  mkdirSync(dirname(path), { recursive: true, mode: PRIVATE_DIR })
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      mkdirSync(lock)
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    if (Date.now() > deadline) throw new Error(`could not lock ${path} within ${waitMs} ms`)
    if (!lockIsGone(lock, staleMs)) sleep(25) // held: wait; gone: try again at once
  }
  try {
    return fn()
  } finally {
    try {
      rmdirSync(lock)
    } catch {
      // Already gone: a waiter judged this lock stale and took it over.
    }
  }
}
