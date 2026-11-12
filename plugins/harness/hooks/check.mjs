#!/usr/bin/env node
/**
 * The check hook.
 *
 * Before a call of a tool of the check server it leaves the server a ticket
 * for the call, saying which agent is calling and where it works
 * (`lib/state-tickets.mjs`): the task a check belongs to, and the agent that
 * declares or verifies it, are what Claude Code said of the caller, never an
 * argument.
 *
 * If the hook breaks, the call proceeds with no ticket and the server does
 * nothing for it; the reason is one line in `<harness home>/logs/errors.log`.
 */

import { TOOL_PREFIX } from '../lib/check.mjs'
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

/** Before a call of a check tool: leave its ticket. */
function beforeCheckTool(input) {
  leaveTicket(harnessHome(), input.tool_use_id, callerOf(input))
  return pass()
}

guard('check', (input) => {
  const event = input.hook_event_name
  const tool = typeof input.tool_name === 'string' ? input.tool_name : ''
  if (event === 'PreToolUse' && tool.startsWith(TOOL_PREFIX)) return beforeCheckTool(input)
  return pass()
})
