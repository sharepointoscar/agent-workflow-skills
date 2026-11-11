/**
 * The notes the state hook leaves for the tool server.
 *
 * Claude Code starts one tool server for a session, in the session's
 * directory, and that one process answers the session and every subagent
 * (seen live on 2.1.311). A call reaches it with the tool's arguments and
 * nothing that says which agent made it. What does say so is the
 * `PreToolUse` hook Claude Code runs before the call, with the agent's
 * directory, its session, its transcript and, for a subagent, its id, and
 * with the call's `tool_use_id`, which the call carries too, as
 * `_meta["claudecode/toolUseId"]`.
 *
 * So the hook leaves a note, a ticket, filed under that id, and the server
 * takes it when the call arrives. Which task a call is for is then decided
 * from what Claude Code said of the agent, never from an argument the agent
 * could get wrong.
 *
 * A ticket is used once: the server deletes it as it reads it. One whose call
 * never arrived (another hook refused it, the person interrupted) is deleted
 * by the hook when it next leaves one, once it is older than `TICKET_TTL_MS`.
 */

import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { PRIVATE_DIR, writeJsonAtomic } from './store.mjs'
import { fileSafe } from './task.mjs'

/** How long a ticket whose call never arrived is kept. A call arrives within moments of its hook. */
export const TICKET_TTL_MS = 10 * 60 * 1000

/** The folder of the tickets, under the harness home. */
export const ticketsDir = (home) => join(home, 'state-tickets', 'calls')

const ticketFile = (home, toolUseId) => join(ticketsDir(home), `${fileSafe(String(toolUseId))}.json`)

/** Delete every file in `dir` older than `ttl`. A file another process deleted first is no failure. */
export function sweep(dir, ttl, now = Date.now()) {
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    const file = join(dir, name)
    try {
      if (now - statSync(file).mtimeMs > ttl) unlinkSync(file)
    } catch {
      // Gone already, or not ours to delete: either way nothing is left to do.
    }
  }
}

/** Leave the ticket of the call `toolUseId`: `fields` say who is calling. */
export function leaveTicket(home, toolUseId, fields, now = Date.now()) {
  if (typeof toolUseId !== 'string' || !toolUseId) throw new Error('the call has no tool_use_id, so no ticket can be left for it')
  const dir = ticketsDir(home)
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR })
  sweep(dir, TICKET_TTL_MS, now)
  writeJsonAtomic(ticketFile(home, toolUseId), { ...fields, written_at: new Date(now).toISOString() })
}

/**
 * Take the ticket of the call `toolUseId`: read it and delete it. `null` when
 * there is none, or when what is there is not a ticket.
 */
export function takeTicket(home, toolUseId) {
  if (typeof toolUseId !== 'string' || !toolUseId) return null
  const file = ticketFile(home, toolUseId)
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  try {
    unlinkSync(file)
  } catch {
    // Taken by another reader at the same moment: it was read whole all the same.
  }
  try {
    const ticket = JSON.parse(text)
    return ticket !== null && typeof ticket === 'object' && !Array.isArray(ticket) ? ticket : null
  } catch {
    return null
  }
}
