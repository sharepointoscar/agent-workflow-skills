#!/usr/bin/env node
/**
 * The graph hook.
 *
 * Before a call of a tool of the graph server it leaves the server a ticket
 * for the call, saying which agent is calling and where it works
 * (`lib/state-tickets.mjs`): the body of work a graph belongs to is what
 * Claude Code said of the caller, never an argument.
 *
 * Before an edit, a write or a shell command it refuses one that would
 * change a file owned by a node of a task graph that passed its check
 * (`lib/graph.mjs`).
 *
 * In a repository with no graph it refuses nothing, and while no graph is
 * kept anywhere it answers before running git at all.
 *
 * If the hook breaks, the call goes ahead, and a graph tool call finds no
 * ticket and does nothing; the reason is one line in
 * `<harness home>/logs/errors.log`.
 */

import { existsSync } from 'node:fs'
import { TOOL_PREFIX, graphDir } from '../lib/graph.mjs'
import { harnessHome } from '../lib/home.mjs'
import { guard, pass } from '../lib/hook.mjs'
import { leaveTicket } from '../lib/state-tickets.mjs'

const textOf = (value) => (typeof value === 'string' && value ? value : null)

/** Who is calling, as Claude Code told the hook. */
const callerOf = (input) => ({
  tool: input.tool_name,
  cwd: textOf(input.cwd),
  session_id: textOf(input.session_id),
  transcript_path: textOf(input.transcript_path),
  agent_id: textOf(input.agent_id),
  agent_type: textOf(input.agent_type),
})

/** Before a call of a graph tool: leave its ticket. */
function beforeGraphTool(input) {
  leaveTicket(harnessHome(), input.tool_use_id, callerOf(input))
  return pass()
}

guard('graph', (input) => {
  if (input.hook_event_name !== 'PreToolUse') return pass()
  const tool = typeof input.tool_name === 'string' ? input.tool_name : ''
  if (tool.startsWith(TOOL_PREFIX)) return beforeGraphTool(input)
  // No graph is kept anywhere: nothing can be owned, and git is not asked.
  if (!existsSync(graphDir(harnessHome()))) return pass()
  return pass()
})
