#!/usr/bin/env node
/**
 * The retry hook. Runs around every Bash call, in the session and in every
 * subagent, and stops an agent that keeps failing the same way.
 *
 * - `PreToolUse`: a command that has already failed with the same error as
 *   often as the limit allows (three times, unless the settings say
 *   otherwise), or that has failed as many times in a row as the backstop
 *   allows whatever the errors were (ten), is refused before it runs. The
 *   agent is handed the count, the command and its last error in place of a
 *   result, and told to change approach or escalate to a person.
 *   Any other command is remembered as it was typed, so that its outcome can
 *   be matched to it.
 * - `PostToolUseFailure`: the command failed, and that is counted. A command
 *   that was interrupted did not fail, and is not.
 * - `PostToolUse`: the command ran and did not fail, so its count starts
 *   again. A command that ran out of time has failed, with "timed out" as
 *   its error, and is counted. A command the agent started in the background
 *   has not ended, so it has neither failed nor succeeded, and its count stays
 *   where it was.
 * - `UserPromptSubmit`: a prompt arrived in the session's own conversation.
 *   It may be the person replying, which is what lets a stopped command be
 *   tried again, so it is noted. Whether a person sent it is asked of the
 *   transcript when a stopped command is next asked for, since nothing the
 *   hook is handed here says. Nothing is ever printed for a prompt: it would
 *   be added to what the agent reads.
 *
 * A command that has not reached the limit gets no answer at all, so Claude
 * Code treats it exactly as it would without the harness.
 *
 * It is a guard: if it breaks, the command proceeds and the reason is one line
 * in `<harness home>/logs/errors.log`. When that home cannot be written in,
 * the log is lost too, so the person is told once per session, in a message
 * for them that the agent does not read.
 */

import { createHash } from 'node:crypto'
import { closeSync, openSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { denyToolCall, guard, pass, tellPerson } from '../lib/hook.mjs'
import { harnessHome, logError, tildify } from '../lib/home.mjs'
import { attemptRefused, failed, forgetAttempt, noteReply, recordFailure, recordSuccess, releasedByReply, rememberAttempt, retryLimit, stoppedBy } from '../lib/retry.mjs'

/** The error a command that ran out of time is counted with. */
const TIMED_OUT = 'timed out'

const isResult = (response) => response !== null && typeof response === 'object'

/**
 * Whether a call Claude Code reports as done ran out of time. Claude Code
 * moves such a command to the background and runs `PostToolUse` for it with
 * `timedOutAfterMs` in the result (seen live on 2.1.311). Bear ruled on
 * 2026-11-11 that this is a failure: the agent asked for a result and got
 * none in the time it allowed.
 */
const ranOutOfTime = (response) => isResult(response) && typeof response.timedOutAfterMs === 'number'

/**
 * Whether a call Claude Code reports as done has in fact not ended, and has
 * not failed either. Claude Code runs `PostToolUse` as soon as a command the
 * agent started in the background (`run_in_background`) is running, with
 * `backgroundTaskId` in the result (seen live on 2.1.311); what becomes of
 * the command after that reaches no hook. `interrupted` is the result's own
 * word for a command that was cut short, which is never counted, even when it
 * had run out of time as well; it was not seen set live.
 */
const interrupted = (response) => isResult(response) && response.interrupted === true
const unfinished = (response) => isResult(response) && Boolean(response.backgroundTaskId)

guard('retry', (input) => {
  try {
    return answer(input)
  } catch (error) {
    // A prompt's output would be added to what the agent reads, so a prompt never says it; the next Bash call does.
    if (!fromFileSystem(error) || input.hook_event_name === 'UserPromptSubmit') throw error
    return homeUnwritable(input.session_id, error)
  }
})

/** What the hook answers Claude Code with, for one event. */
function answer(input) {
  if (input.hook_event_name === 'UserPromptSubmit') {
    // A prompt that arrives inside a subagent comes from the agent that started it, never from the person.
    if (!input.agent_id) noteReply({ sessionId: input.session_id, promptId: input.prompt_id, transcript: input.transcript_path })
    return pass()
  }

  const command = input.tool_name === 'Bash' ? input.tool_input?.command : null
  if (typeof command !== 'string' || !command.trim()) return pass()
  const call = { sessionId: input.session_id, toolUseId: input.tool_use_id, cwd: input.cwd ?? process.cwd(), command }

  if (input.hook_event_name === 'PreToolUse') {
    const entry = failed(call)
    if (entry) {
      // The settings are read only now, so a command that has never failed costs no more than looking it up.
      const settings = retryLimit(call.cwd)
      if (stoppedBy(entry, settings) && !releasedByReply(call)) return denyToolCall(attemptRefused({ entry, typed: command, ...settings }))
    }
    rememberAttempt(call)
  } else if (input.hook_event_name === 'PostToolUseFailure') {
    if (input.is_interrupt === true) forgetAttempt(call)
    else recordFailure({ ...call, error: input.error })
  } else if (input.hook_event_name === 'PostToolUse') {
    const response = input.tool_response
    // In this order: an interrupt is never counted, even of a command that ran out of time.
    if (interrupted(response)) forgetAttempt(call)
    else if (ranOutOfTime(response)) recordFailure({ ...call, error: TIMED_OUT })
    else if (unfinished(response)) forgetAttempt(call)
    else recordSuccess(call)
  }
  return pass()
}

/**
 * Whether `error` came from the file system: a call on a file or a folder
 * (`syscall`) that failed with a code. Every write the hook makes is in the
 * harness home, so it is the home that cannot be written in. Anything else is
 * the hook's own failure, and goes to the guard. A declaration, not a
 * constant: `guard` runs the handler before the rest of this file is read.
 */
function fromFileSystem(error) {
  return typeof error?.code === 'string' && typeof error?.syscall === 'string'
}

/**
 * The harness home cannot be written in, so nothing is counted, and the
 * error log, which is kept in that same home, is most likely lost as well.
 * The person is told, once per session, in a message for them alone
 * (`systemMessage`); the agent reads nothing and the command runs.
 */
function homeUnwritable(sessionId, error) {
  const home = harnessHome()
  const log = join(home, 'logs', 'errors.log')
  const size = () => {
    try {
      return statSync(log).size
    } catch {
      return -1
    }
  }
  const before = size()
  logError('retry', error, { note: 'the harness home cannot be written in, so nothing is counted' })
  const logged = size() > before
  if (alreadyTold(home, sessionId)) return pass()
  return tellPerson(
    `The harness cannot write in its home, ${tildify(home)} (${error.code}), so the retry limit counts no failures in this session${logged ? ` (the error is in ${tildify(log)})` : ', and nothing goes into the harness error log, which is kept there too'}. Commands still run. Make the folder writable, or set HARNESS_HOME to one that is.`,
  )
}

/**
 * Whether this session has been told already. The home cannot hold that, so
 * an empty file in the system's temporary folder does, named by a hash of the
 * home and the session; it is created only if it is not there, in one step.
 * When even that file cannot be made, the person is told every time rather
 * than never.
 */
function alreadyTold(home, sessionId) {
  const mark = join(tmpdir(), `claude-harness-told-${createHash('sha256').update(`${home}\0${sessionId}`).digest('hex').slice(0, 32)}`)
  try {
    closeSync(openSync(mark, 'wx', 0o600))
    return false
  } catch (error) {
    return error.code === 'EEXIST'
  }
}
