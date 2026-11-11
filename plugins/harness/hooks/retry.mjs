#!/usr/bin/env node
/**
 * The retry hook. Runs around every Bash call, in the session and in every
 * subagent, and stops an agent that keeps failing the same way.
 *
 * - `PostToolUseFailure`: the command failed, and that is counted.
 * - `PostToolUse`: the command ran and did not fail, so its count starts
 *   again.
 * - `PreToolUse`: a command that has already failed as often as the limit
 *   allows is refused before it runs. The agent is handed the count, the
 *   command and its last error in place of a result, and told to change
 *   approach or escalate to a person.
 *
 * A command that has not reached the limit gets no answer at all, so Claude
 * Code treats it exactly as it would without the harness.
 *
 * It is a guard: if it breaks, the command proceeds and the reason is one line
 * in `<harness home>/logs/errors.log`.
 */

import { denyToolCall, guard, pass } from '../lib/hook.mjs'
import { DEFAULT_LIMIT, attemptRefused, failed, recordFailure, recordSuccess } from '../lib/retry.mjs'

guard('retry', (input) => {
  const command = input.tool_name === 'Bash' ? input.tool_input?.command : null
  if (typeof command !== 'string' || !command.trim()) return pass()
  const call = { sessionId: input.session_id, command }

  if (input.hook_event_name === 'PreToolUse') {
    const entry = failed(call)
    return entry && entry.failures >= DEFAULT_LIMIT ? denyToolCall(attemptRefused({ entry, limit: DEFAULT_LIMIT })) : pass()
  }
  if (input.hook_event_name === 'PostToolUseFailure') recordFailure({ ...call, error: input.error })
  else if (input.hook_event_name === 'PostToolUse') recordSuccess(call)
  return pass()
})
