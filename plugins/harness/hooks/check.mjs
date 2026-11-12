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
 * A call that agrees to a check is held for a person: Claude Code asks them
 * at its approval prompt, in any permission mode, and shows them the check.
 * The ticket says the call was held and which contract the person was shown,
 * and the server agrees to nothing else.
 *
 * If the hook breaks, the call proceeds with no ticket and the server does
 * nothing for it; the reason is one line in `<harness home>/logs/errors.log`.
 */

import { AGREE_TOOL, TOOL_PREFIX, UnreadableCheck, checkPath, readCheck } from '../lib/check.mjs'
import { heldAgree } from '../lib/check-hold.mjs'
import { harnessHome } from '../lib/home.mjs'
import { askToolCall, guard, pass } from '../lib/hook.mjs'
import { NoPlace, placeOf } from '../lib/state-place.mjs'
import { taskLabel } from '../lib/state.mjs'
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

/**
 * The task the agent of `input` works on, with its check: `{ ctx, task,
 * label, file, record }`, or `null` when nothing names a task or its check
 * cannot be read. The server says which, in place of a result.
 */
function checkOf(input) {
  try {
    const { ctx, task } = placeOf({ cwd: input.cwd, transcriptPath: textOf(input.transcript_path), agentId: textOf(input.agent_id) }, 'nothing was done')
    const file = checkPath(harnessHome(), ctx.name, task.key)
    return { ctx, task, label: taskLabel({ task: task.key, issue: task.issue, branch: task.branch }), file, record: readCheck(file) }
  } catch (error) {
    if (error instanceof NoPlace || error instanceof UnreadableCheck) return null
    throw error
  }
}

/** Before a call of a check tool: leave its ticket, and hold the call when only a person may make it. */
function beforeCheckTool(input) {
  const caller = callerOf(input)
  if (input.tool_name === AGREE_TOOL) {
    const found = checkOf(input)
    // A proposal is agreed by a person. With none declared, or one agreed already, there is nothing to ask them.
    if (found?.record && !found.record.agreed) {
      leaveTicket(harnessHome(), input.tool_use_id, { ...caller, held: 'agree', digest: found.record.digest })
      return askToolCall(heldAgree(found.record, found.label, found.ctx.name))
    }
  }
  leaveTicket(harnessHome(), input.tool_use_id, caller)
  return pass()
}

guard('check', (input) => {
  const event = input.hook_event_name
  const tool = typeof input.tool_name === 'string' ? input.tool_name : ''
  if (event === 'PreToolUse' && tool.startsWith(TOOL_PREFIX)) return beforeCheckTool(input)
  return pass()
})
