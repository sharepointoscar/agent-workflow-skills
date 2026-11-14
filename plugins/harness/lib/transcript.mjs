/**
 * Reading the transcripts Claude Code writes.
 *
 * A transcript is JSONL: one JSON object per line. The session's own is at
 * `<project>/<session>.jsonl`; each subagent's is at
 * `<project>/<session>/subagents/agent-<id>.jsonl`, with an
 * `agent-<id>.meta.json` beside it that names the agent's type.
 */

import { closeSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { join } from 'node:path'

const NEWLINE = 10

/**
 * Call `visit` with every line of the transcript at `path`, in order.
 *
 * The file is read in pieces and never held whole, since a long session's
 * transcript runs to many megabytes. A line that is not a JSON object is
 * skipped and counted in `malformed`. A last line with no newline after it is
 * one Claude Code is still writing: when it does not parse it is skipped
 * without being counted, and the next read picks it up whole. Returns
 * `{ found, lines, malformed }`; `found` is false when there is no file.
 *
 * When `visit` returns `false` the rest of the file is not read: what a
 * caller wants from the first lines of a long transcript costs it no more
 * than those lines. The counts then cover only what was read.
 */
export function readTranscript(path, visit) {
  const stats = { found: true, lines: 0, malformed: 0 }
  let stopped = false
  let fd
  try {
    fd = openSync(path, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') return { found: false, lines: 0, malformed: 0 }
    throw error
  }

  const handle = (text, finished = true) => {
    const line = text.trim()
    if (!line) return
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      if (finished) stats.malformed += 1
      return
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      stats.malformed += 1
      return
    }
    stats.lines += 1
    if (visit(entry) === false) stopped = true
  }

  try {
    const chunk = Buffer.allocUnsafe(1 << 20)
    let carried = [] // the pieces of a line that spans chunks
    while (!stopped) {
      const size = readSync(fd, chunk, 0, chunk.length, null)
      if (size === 0) break
      let start = 0
      for (let end = chunk.indexOf(NEWLINE, start); !stopped && end !== -1 && end < size; end = chunk.indexOf(NEWLINE, start)) {
        const piece = chunk.subarray(start, end)
        handle(carried.length ? Buffer.concat([...carried, piece]).toString('utf8') : piece.toString('utf8'))
        carried = []
        start = end + 1
      }
      if (start < size) carried.push(Buffer.from(chunk.subarray(start, size)))
    }
    if (carried.length && !stopped) handle(Buffer.concat(carried).toString('utf8'), false)
  } finally {
    closeSync(fd)
  }
  return stats
}

/** The directory that holds a session's subagent transcripts, given the session's transcript path. */
export function subagentsDir(transcriptPath) {
  return join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents')
}

/**
 * The transcript of the subagent `agentId` of a session, given the session's
 * transcript path: Claude Code sends a subagent's hooks the session's path,
 * and keeps the subagent's own beside it. `null` for an id that is not a
 * plain file name, as no transcript of Claude Code's is named by one.
 */
export function subagentTranscript(transcriptPath, agentId) {
  if (typeof agentId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(agentId)) return null
  return join(subagentsDir(transcriptPath), `agent-${agentId}.jsonl`)
}

/** Every subagent transcript of a session, as `{ agentId, path, agentType }`, in a stable order. */
export function listSubagents(transcriptPath) {
  const dir = subagentsDir(transcriptPath)
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names
    .sort()
    .map((name) => /^agent-(.+)\.jsonl$/.exec(name))
    .filter(Boolean)
    .map(([name, agentId]) => {
      let agentType = null
      try {
        agentType = JSON.parse(readFileSync(join(dir, `agent-${agentId}.meta.json`), 'utf8')).agentType ?? null
      } catch {
        // No readable meta file: the type comes from the transcript or the hook instead.
      }
      return { agentId, path: join(dir, name), agentType }
    })
}
