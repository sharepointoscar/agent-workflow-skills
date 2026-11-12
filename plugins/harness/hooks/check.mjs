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
 * Before a Bash command that runs the declared test or the suite of a task
 * it notes the declared files as they are, as a digest per file. A file that
 * differs from one note to the next changed between the two runs, whatever
 * changed it.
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

import { AGREE_TOOL, DECLARE_TOOL, RefusedContract, TOOL_PREFIX, UnreadableCheck, checkContract, checkPath, contractDigest, inFiles, noteTree, readCheck } from '../lib/check.mjs'
import { runOf } from '../lib/check-evidence.mjs'
import { treeOf } from '../lib/check-tree.mjs'
import { checkFileCommand, checkFileWrite, heldAgree, heldAgreeOver, heldReplace, heldRestart } from '../lib/check-hold.mjs'
import { agreementOf, evaluate, transcriptsOf } from '../lib/check-state.mjs'
import { stopFinding } from '../lib/check-stop.mjs'
import { harnessHome, logError } from '../lib/home.mjs'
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
    // A proposal is agreed by a person. With none declared, or one a transcript shows they agreed to, there is nothing to ask them.
    const agreement = found?.record ? agreementOf(found.record, transcriptsOf(found.record, caller.transcript_path)) : null
    if (agreement && !agreement.counts) {
      leaveTicket(harnessHome(), input.tool_use_id, { ...caller, held: 'agree', digest: found.record.digest })
      // An agreement that came with a declaration no person approved, a start over or a replacement: the person is told what agreeing now does.
      const previous = overWithoutPerson(found.record, agreement)
      return askToolCall(previous ? heldAgreeOver(found.record, previous, found.label, found.ctx.name) : heldAgree(found.record, found.label, found.ctx.name))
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

/**
 * The check that `record` took the place of, when its stored agreement came
 * with that declaration, a start over or a replacement, and does not count:
 * the call it names is a `declare` call, or it was stamped at the moment the
 * check it replaced was put aside. `null` otherwise.
 */
function overWithoutPerson(record, agreement) {
  const previous = record.replaced?.at(-1)
  if (!record.agreed || agreement.counts || !previous) return null
  return agreement.tool === DECLARE_TOOL || record.agreed.at === previous.replaced_at ? previous : null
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

/**
 * Before a shell command or a file write: hold one that would write where
 * the checks are kept, and before a run of the declared test or of the suite
 * note the declared files as they are.
 */
function beforeWrite(input) {
  const cwd = input.cwd ?? process.cwd()
  const held = input.tool_name === 'Bash' ? checkFileCommand(input.tool_input?.command, cwd) : checkFileWrite(input.tool_name, input.tool_input, cwd)
  if (input.tool_name === 'Bash') {
    // A note that could not be made must not cost the hold: it is logged, and the run then shows what the transcript shows.
    try {
      noteTreeBefore(input)
    } catch (error) {
      logError('check', error, { event: 'PreToolUse', note: 'the declared files were not noted before this command' })
    }
  }
  return held ? askToolCall(held) : pass()
}

/**
 * Note the declared files of the task as they are, when the Bash command
 * about to run is a run of its declared test or of its suite. Comparing one
 * note with the next shows a file that changed between two runs by something
 * no transcript shows as an edit (`lib/check-tree.mjs`).
 */
function noteTreeBefore(input) {
  const line = input.tool_input?.command
  if (typeof line !== 'string' || !textOf(input.tool_use_id)) return
  const found = checkOf(input)
  if (!found?.record || !found.ctx.root) return
  const { contract } = found.record
  if (!runOf(line, contract.test_command).runs && !runOf(line, contract.suite_command).runs) return
  const files = treeOf(found.ctx.root, found.record.base_commit, (path) => inFiles(contract.files, path))
  if (files) noteTree(found.file, found.record.digest, { tool_use_id: input.tool_use_id, at: new Date().toISOString(), files }, callerOf(input))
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
