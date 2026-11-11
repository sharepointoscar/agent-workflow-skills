#!/usr/bin/env node
/**
 * The retry hook. Runs around every Bash call, in the session and in every
 * subagent, and stops an agent that keeps failing the same way.
 *
 * - `PreToolUse`: a command that has already failed as often as the limit
 *   allows (three times, unless the settings say otherwise) is refused before
 *   it runs. The agent is handed the count, the command and its last error in
 *   place of a result, and told to change approach or escalate to a person.
 *   Any other command is remembered as it was typed, so that its outcome can
 *   be matched to it.
 * - `PostToolUseFailure`: the command failed, and that is counted. A command
 *   that was interrupted did not fail, and is not.
 * - `PostToolUse`: the command ran and did not fail, so its count starts
 *   again.
 *
 * A command that has not reached the limit gets no answer at all, so Claude
 * Code treats it exactly as it would without the harness.
 *
 * It is a guard: if it breaks, the command proceeds and the reason is one line
 * in `<harness home>/logs/errors.log`.
 */

import { denyToolCall, guard, pass } from '../lib/hook.mjs'
import { attemptRefused, failed, forgetAttempt, recordFailure, recordSuccess, rememberAttempt, retryLimit } from '../lib/retry.mjs'

guard('retry', (input) => {
  const command = input.tool_name === 'Bash' ? input.tool_input?.command : null
  if (typeof command !== 'string' || !command.trim()) return pass()
  const call = { sessionId: input.session_id, toolUseId: input.tool_use_id, cwd: input.cwd ?? process.cwd(), command }

  if (input.hook_event_name === 'PreToolUse') {
    const entry = failed(call)
    if (entry) {
      // The settings are read only now, so a command that has never failed costs no more than looking it up.
      const settings = retryLimit(call.cwd)
      if (entry.failures >= settings.limit) return denyToolCall(attemptRefused({ entry, typed: command, ...settings }))
    }
    rememberAttempt(call)
  } else if (input.hook_event_name === 'PostToolUseFailure') {
    if (input.is_interrupt === true) forgetAttempt(call)
    else recordFailure({ ...call, error: input.error })
  } else if (input.hook_event_name === 'PostToolUse') {
    recordSuccess(call)
  }
  return pass()
})
