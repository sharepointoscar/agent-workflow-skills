/**
 * What the topics hook keeps: for each agent of each session, the topics it
 * has been handed since its conversation last started over.
 *
 * `<harness home>/topics/<session id>/main.json` for the session's own
 * conversation, and `agent-<agent id>.json` beside it for each subagent:
 * a subagent does not see what the session's hooks added, so it is tracked
 * apart. Each file is `{ version, added, held, unfound, reported, updated_at }`:
 * the topics handed over, those whose rules went out in a refusal not yet
 * seen in the agent's transcript (see `readRecord`), and the problems with
 * the detail files already written to the error log, so each is written once.
 *
 * The records of every agent of a session are removed when a conversation of
 * that session is compacted or cleared, as no event says which agent's it
 * was, and a session's folder a week after it last changed.
 */

import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, withLock, writeJsonAtomic } from './store.mjs'

/** How long the folder of a session is kept after it last changed. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * A name the harness files under: the id itself when it is safe as a file
 * name, otherwise encoded. `encodeURIComponent` leaves dots as they are, so a
 * name of dots alone has them encoded too: `.` and `..` name the folder itself
 * and the one above it, and a record filed under either would land beside the
 * harness settings, where a compaction of that session would remove them.
 */
function fileName(id) {
  if (SAFE.test(id)) return id
  const encoded = encodeURIComponent(id)
  return /^\.+$/.test(encoded) ? encoded.replaceAll('.', '%2E') : encoded
}

/** The folder all records are in. */
export const topicsFolder = (home) => join(home, 'topics')

/** The record of `agentId` (or the session's own conversation, when there is none) in `sessionId`. */
export function recordFile(home, sessionId, agentId) {
  const agent = typeof agentId === 'string' && agentId !== '' ? `agent-${fileName(agentId)}.json` : 'main.json'
  return join(topicsFolder(home), fileName(recordSession(sessionId)), agent)
}

const empty = () => ({ version: 1, added: [], reported: [], held: [], unfound: [] })

const strings = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string')

const holds = (value) => Array.isArray(value) && value.every((item) => item !== null && typeof item === 'object' && typeof item.topic === 'string' && typeof item.id === 'string')

/**
 * The record at `file`, or an empty one when there is none. A record that is
 * not one the hook wrote is read as empty, so it is written over rather than
 * stopping every call that reads it. Throws when the file cannot be read.
 *
 * - `added`: the topics in the agent's conversation.
 * - `held`: `{ topic, id }` for each topic whose rules went out in the
 *   refusal of the call `id`, and that counts as added once that refusal is
 *   seen in the agent's transcript before one of its calls.
 * - `unfound`: the topics for which a call was held back once because it was
 *   not found in the agent's transcript in time.
 * - `reported`: the problems with the detail files already in the error log.
 */
export function readRecord(file) {
  let record
  try {
    record = readJson(file)
  } catch (error) {
    if (error instanceof SyntaxError) return empty()
    throw error
  }
  if (record === null || typeof record !== 'object' || !strings(record.added) || !strings(record.reported ?? []) || !holds(record.held ?? []) || !strings(record.unfound ?? [])) return empty()
  return { version: 1, added: record.added, reported: record.reported ?? [], held: (record.held ?? []).map(({ topic, id }) => ({ topic, id })), unfound: record.unfound ?? [] }
}

/**
 * Change the record at `file` under its lock, and return what `change`
 * returns. `lock` is passed to `withLock`, for a caller with a time limit.
 */
export function updateRecord(file, change, lock = {}) {
  return withLock(file, () => {
    const record = readRecord(file)
    const result = change(record)
    writeJsonAtomic(file, { ...record, updated_at: new Date().toISOString() })
    return result
  }, lock)
}

/** Remove the record at `file`, under its lock, so its agent is handed every topic again. */
export function forget(file) {
  withLock(file, () => rmSync(file, { force: true }))
}

/**
 * Remove the record of every agent of `sessionId`, each under its lock, so
 * every agent of the session is handed every topic again. Claude Code sends
 * the same `SessionStart` with `compact` for the session's own conversation
 * and for a subagent's, with no `agent_id` (the 2026-11-14 probe), so no
 * event says whose conversation was compacted. Only the records are touched:
 * a name that does not end in `.json` is a lock or a file being written.
 * Returns the records it could not remove, with why.
 */
export function forgetSession(home, sessionId) {
  const folder = join(topicsFolder(home), fileName(recordSession(sessionId)))
  let names
  try {
    names = readdirSync(folder)
  } catch (error) {
    if (error.code === 'ENOENT') return []
    return [{ file: folder, error }]
  }
  const failed = []
  for (const name of names.filter((entry) => entry.endsWith('.json')).sort()) {
    const file = join(folder, name)
    try {
      forget(file)
    } catch (error) {
      failed.push({ file, error })
    }
  }
  return failed
}

/** The session id a record is filed under; throws, as `recordFile` does, when there is none. */
function recordSession(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') throw new Error('the hook input has no session_id, so there is no record to keep the topics handed over in')
  return sessionId
}

/**
 * Remove the folder of every session other than `current` that has not
 * changed for `KEEP_MS`. Returns the folders it could not remove, with why.
 */
export function prune(home, current, now = Date.now()) {
  const folder = topicsFolder(home)
  let names
  try {
    names = readdirSync(folder)
  } catch (error) {
    if (error.code === 'ENOENT') return []
    return [{ folder, error }]
  }
  const keep = typeof current === 'string' ? fileName(current) : null
  const failed = []
  for (const name of names) {
    if (name === keep) continue
    const dir = join(folder, name)
    try {
      const stat = statSync(dir)
      if (stat.isDirectory() && now - stat.mtimeMs > KEEP_MS) rmSync(dir, { recursive: true, force: true })
    } catch (error) {
      if (error.code !== 'ENOENT') failed.push({ folder: dir, error })
    }
  }
  return failed
}
