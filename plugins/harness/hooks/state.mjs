#!/usr/bin/env node
/**
 * The state hook.
 *
 * On `SessionStart` it puts the recorded state of the current branch's task
 * into the session's context, so a new session inherits the record instead
 * of a retelling: the step the work is on, the decisions made, what failed
 * and what is waiting for approval. Claude Code runs `SessionStart` when a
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
 * Whatever happens it exits 0. A branch with no state file adds nothing and
 * logs nothing. A state file that cannot be read is not passed over in
 * silence, which would look like no state at all: the agent is told the file
 * could not be read. Any other failure is one line in
 * `<harness home>/logs/errors.log`.
 *
 * Unlike the receipt hook this one prints, so it does not use `observe()`. It
 * does not call `process.exit()` either: the process ends by itself once the
 * context has been written out whole.
 */

import { repoContext } from '../lib/git.mjs'
import { harnessHome, logError } from '../lib/home.mjs'
import { readHookInput } from '../lib/hook.mjs'
import { TOOL_PREFIX, UnreadableState, readState, renderContext, renderUnreadable, statePath } from '../lib/state.mjs'
import { leaveTicket } from '../lib/state-tickets.mjs'
import { taskFor } from '../lib/task.mjs'

/** The text to put into the context of the session starting in `cwd`, or `null` for nothing. */
function stateContext(cwd) {
  const ctx = repoContext(cwd)
  if (!ctx) return null // not in a git repository: there is no task to have state
  const task = taskFor(ctx)
  const file = statePath(harnessHome(), ctx.name, task.key)
  try {
    const state = readState(file)
    return state ? renderContext(state) : null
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
  const additionalContext = event === 'SessionStart' ? stateContext(input.cwd) : null
  if (additionalContext) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }))
} catch (error) {
  logError('state', error, { event })
}
