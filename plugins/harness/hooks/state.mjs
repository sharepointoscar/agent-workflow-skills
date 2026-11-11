#!/usr/bin/env node
/**
 * The state hook.
 *
 * On `SessionStart` it puts the recorded state of the session's task into
 * its context, so a new session inherits the record instead of a retelling:
 * the step the work is on, the decisions made, what failed and what is
 * waiting for approval. The task is the one the `HARNESS-TASK` line of the
 * session's first prompt names, when its transcript holds one, else the one
 * the current branch names (`lib/state-place.mjs`). On a detached HEAD with
 * no line it says, in one sentence, that nothing is kept for the work there. Claude Code runs `SessionStart` when a
 * session starts, is resumed or forked, after `/clear`, and after its context
 * was compacted. The hook answers all of them the same way, because in each
 * the state is either missing from the context or may have changed since it
 * was put there.
 *
 * On `PreToolUse` for a tool of the state server it leaves the server a
 * ticket for the call, saying which agent is calling and where it works
 * (`lib/state-tickets.mjs`). It says nothing then: it never decides whether
 * a call may go ahead.
 *
 * It can never keep a session from starting or a call from being made.
 * Whatever happens it exits 0. A task with no state file yet is given one
 * line naming the tool to record with, when it is an issue, a feature or a
 * task a `HARNESS-TASK` line names; any other branch adds nothing. Neither
 * logs anything. A state file that cannot be read is not passed over in
 * silence, which would look like no state at all: the agent is told the file
 * could not be read. Any other failure is one line in
 * `<harness home>/logs/errors.log`.
 *
 * Unlike the receipt hook this one prints, so it does not use `observe()`. It
 * does not call `process.exit()` either: the process ends by itself once the
 * context has been written out whole.
 */

import { harnessHome, logError } from '../lib/home.mjs'
import { readHookInput } from '../lib/hook.mjs'
import { TOOL_PREFIX, UnreadableState, readState, renderContext, renderReminder, renderUnreadable, statePath } from '../lib/state.mjs'
import { NoPlace, placeOf } from '../lib/state-place.mjs'
import { leaveTicket } from '../lib/state-tickets.mjs'

/** What a session on a detached HEAD whose first prompt names no task is told. */
const DETACHED_AT_START = "HEAD is on no branch (a detached HEAD), so no branch names the task here: the harness keeps the state of this work only when the session's first prompt starts with a HARNESS-TASK line that names it."

/** The text to put into the context of the session starting in `cwd`, or `null` for nothing. */
function stateContext(cwd, transcriptPath) {
  let place
  try {
    place = placeOf({ cwd, transcriptPath }, 'nothing is handed to this session')
  } catch (error) {
    if (!(error instanceof NoPlace)) throw error
    // Outside any repository there is no task to have state; a detached HEAD is said, not logged: nothing went wrong.
    return error.reason === 'detached' ? DETACHED_AT_START : null
  }
  const { ctx, task, line } = place
  const file = statePath(harnessHome(), ctx.name, task.key)
  try {
    const state = readState(file)
    if (state) return renderContext(state)
    // A task with no state yet: one line naming the tool, on a branch named for an issue or a feature, or for a task a line names. Not on main.
    return line || task.issue !== null || task.feature !== null ? renderReminder({ ctx, task }) : null
  } catch (error) {
    if (!(error instanceof UnreadableState)) throw error
    logError('state', error, { event: 'SessionStart', file })
    return renderUnreadable({ ctx, task, file, reason: error.message })
  }
}

/** Leave the state server the ticket of a call of one of its tools. */
function ticketFor(input) {
  leaveTicket(harnessHome(), input.tool_use_id, {
    tool: input.tool_name,
    cwd: typeof input.cwd === 'string' ? input.cwd : null,
    session_id: typeof input.session_id === 'string' ? input.session_id : null,
    transcript_path: typeof input.transcript_path === 'string' ? input.transcript_path : null,
    agent_id: typeof input.agent_id === 'string' && input.agent_id ? input.agent_id : null,
    agent_type: typeof input.agent_type === 'string' && input.agent_type ? input.agent_type : null,
  })
}

let event = null
try {
  // A reader that goes away early must not turn into a crash.
  process.stdout.on('error', () => {})
  const input = readHookInput()
  event = input.hook_event_name ?? null
  if (event === 'PreToolUse' && typeof input.tool_name === 'string' && input.tool_name.startsWith(TOOL_PREFIX)) ticketFor(input)
  const additionalContext = event === 'SessionStart' ? stateContext(input.cwd, input.transcript_path) : null
  if (additionalContext) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }))
} catch (error) {
  logError('state', error, { event })
}
