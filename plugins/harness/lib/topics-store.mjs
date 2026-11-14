/**
 * What the topics hook keeps: for each agent of each session, the topics it
 * has been handed since its conversation last started over.
 *
 * `<harness home>/topics/<session id>/main.json` for the session's own
 * conversation, and `agent-<agent id>.json` beside it for each subagent:
 * a subagent does not see what the session's hooks added, so it is tracked
 * apart. Each file is `{ version, added, reported, updated_at }`: the topics
 * handed over, and the problems with the detail files already written to the
 * error log, so each is written once.
 *
 * The record of an agent is removed when its conversation is compacted or
 * cleared, and a session's folder a week after it last changed.
 */

import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, withLock, writeJsonAtomic } from './store.mjs'

/** How long the folder of a session is kept after it last changed. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** A name the harness files under: the id itself when it is safe as a file name, otherwise encoded. */
const fileName = (id) => (SAFE.test(id) ? id : encodeURIComponent(id))

/** The folder all records are in. */
export const topicsFolder = (home) => join(home, 'topics')

/** The record of `agentId` (or the session's own conversation, when there is none) in `sessionId`. */
export function recordFile(home, sessionId, agentId) {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') throw new Error('the hook input has no session_id, so there is no record to keep the topics handed over in')
  const agent = typeof agentId === 'string' && agentId !== '' ? `agent-${fileName(agentId)}.json` : 'main.json'
  return join(topicsFolder(home), fileName(sessionId), agent)
}

const empty = () => ({ version: 1, added: [], reported: [] })

const strings = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string')

/**
 * The record at `file`, or an empty one when there is none. A record that is
 * not one the hook wrote is read as empty, so it is written over rather than
 * stopping every call that reads it. Throws when the file cannot be read.
 */
export function readRecord(file) {
  let record
  try {
    record = readJson(file)
  } catch (error) {
    if (error instanceof SyntaxError) return empty()
    throw error
  }
  if (record === null || typeof record !== 'object' || !strings(record.added) || !strings(record.reported ?? [])) return empty()
  return { version: 1, added: record.added, reported: record.reported ?? [] }
}

/** Change the record at `file` under its lock, and return what `change` returns. */
export function updateRecord(file, change) {
  return withLock(file, () => {
    const record = readRecord(file)
    const result = change(record)
    writeJsonAtomic(file, { ...record, updated_at: new Date().toISOString() })
    return result
  })
}

/** Remove the record at `file`, under its lock, so its agent is handed every topic again. */
export function forget(file) {
  withLock(file, () => rmSync(file, { force: true }))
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
