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
 * So is a declaration that would replace a check a person agreed to, or
 * start a blocked one over with the same contract, and so
 * is a shell command or a file write that would write into the folder the
 * checks are kept in (`lib/check-hold.mjs`): once a check is agreed, only a
 * person changes it.
 *
 * When a turn ends (`Stop`, `SubagentStop`) it sends the agent back to work
 * if the last message reports the task done and the record does not show it
 * (`lib/check-stop.mjs`), once per turn: the stop after a send-back always
 * ends.
 *
 * If the hook breaks, the turn ends, a call proceeds with no ticket and the
 * server does nothing for it; the reason is one line in
 * `<harness home>/logs/errors.log`.
 */

import { AGREE_TOOL, DECLARE_TOOL, RefusedContract, TOOL_PREFIX, UnreadableCheck, checkContract, checkPath, contractDigest, readCheck } from '../lib/check.mjs'
import { checkFileCommand, checkFileWrite, heldAgree, heldReplace, heldRestart } from '../lib/check-hold.mjs'
import { evaluate } from '../lib/check-state.mjs'
import { stopFinding } from '../lib/check-stop.mjs'
import { harnessHome } from '../lib/home.mjs'
import { askToolCall, guard, pass, sendBack, tellPerson } from '../lib/hook.mjs'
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
  if (input.tool_name === DECLARE_TOOL) {
    const found = checkOf(input)
    const contract = found?.record?.agreed ? contractIn(input.tool_input) : null
    // An agreed check is replaced only by a person. One the server would refuse anyway, or that changes nothing, is not put to them.
    if (contract && contractDigest(contract) !== found.record.digest) {
      leaveTicket(harnessHome(), input.tool_use_id, { ...caller, held: 'replace', digest: contractDigest(contract) })
      return askToolCall(heldReplace(found.record, contract, found.label, found.ctx.name))
    }
    // The same check declared again on a blocked task asks to start it over, which is a person's to grant too.
    if (contract && evaluate(found.record, { root: found.ctx.root, transcriptPath: caller.transcript_path }).state === 'blocked') {
      leaveTicket(harnessHome(), input.tool_use_id, { ...caller, held: 'replace', digest: found.record.digest })
      return askToolCall(heldRestart(found.record, found.label, found.ctx.name))
    }
  }
  leaveTicket(harnessHome(), input.tool_use_id, caller)
  return pass()
}

/** The contract a `declare` call holds, or `null` when the server would refuse it. */
function contractIn(args) {
  try {
    return checkContract(args ?? {})
  } catch (error) {
    if (error instanceof RefusedContract) return null
    throw error
  }
}

/** Before a shell command or a file write: hold one that would write where the checks are kept. */
function beforeWrite(input) {
  const cwd = input.cwd ?? process.cwd()
  const held = input.tool_name === 'Bash' ? checkFileCommand(input.tool_input?.command, cwd) : checkFileWrite(input.tool_name, input.tool_input, cwd)
  return held ? askToolCall(held) : pass()
}

/**
 * When a turn ends: send it back when its last message reports the task done
 * and the record does not show it. The stop that follows a send-back is let
 * through whatever the record shows, and the person is told what is missing.
 */
function atStop(input) {
  // Claude Code reports the stop of its own helper agents as a subagent's, with no agent type. They do no work for a person.
  if (input.hook_event_name === 'SubagentStop' && !input.agent_type) return pass()
  const found = stopFinding(input)
  if (!found) return pass()
  return input.stop_hook_active === true ? tellPerson(found.toldPerson) : sendBack(found.sentBack)
}

guard('check', (input) => {
  const event = input.hook_event_name
  const tool = typeof input.tool_name === 'string' ? input.tool_name : ''
  if (event === 'PreToolUse' && tool.startsWith(TOOL_PREFIX)) return beforeCheckTool(input)
  if (event === 'PreToolUse') return beforeWrite(input)
  if (event === 'Stop' || event === 'SubagentStop') return atStop(input)
  return pass()
})
