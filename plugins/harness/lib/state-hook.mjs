/**
 * The state hook (`hooks/state.mjs`), as the function its script calls.
 *
 * On `SessionStart` it puts the recorded state of the session's task into
 * its context, so a new session inherits the record instead of a retelling:
 * the step the work is on, the decisions made, what failed and what is
 * waiting for approval. The task is the one the `HARNESS-TASK` line of the
 * session's first prompt names, when its transcript holds one, else the one
 * the current branch names (`lib/state-place.mjs`). On a detached HEAD with
 * no line it says, in one sentence, that nothing is kept for the work there.
 * In a checkout whose record of its task cannot be read (`lib/checkout.mjs`)
 * it hands no state, to a session or to a subagent whose brief has a line,
 * and says why, naming the file, and that a person puts it right. Claude
 * Code runs `SessionStart` when a
 * session starts, is resumed or forked, after `/clear`, and after its context
 * was compacted. The hook answers all of them the same way, because in each
 * the state is either missing from the context or may have changed since it
 * was put there.
 *
 * On `PreToolUse` for a tool of the state server it leaves the server a
 * ticket for the call, saying which agent is calling and where it works
 * (`lib/state-tickets.mjs`). On `PreToolUse` for `Agent` it keeps the
 * `HARNESS-TASK` line of the brief, and on `SubagentStart` it hands the
 * subagent the state of the task its work is recorded under, saying which
 * line that is: the task the line names, unless the checkout is filed under
 * another. It says nothing before a call: it never decides whether a call
 * may go ahead.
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
 * When a session starts it also tells the person, in one line of its own,
 * when the harness is not locked: when its code, the Node.js that runs it or
 * the managed setting that keeps it switched on can be changed without
 * `sudo` (`lib/lock.mjs`). The line is the hook's `systemMessage`, which
 * Claude Code's hooks reference names as the field that reaches the person
 * ("To surface a message to the user on any platform, return
 * `systemMessage` in JSON output"); the context, `additionalContext`,
 * "doesn't appear as a chat message in the interface". A locked harness is
 * told nothing, and the line is never put into the context.
 *
 * Unlike the receipt hook this one prints, so it does not use `observe()`. It
 * does not call `process.exit()` either: the process ends by itself once the
 * context has been written out whole.
 */

import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SHOW_TOOL, UnreadableCheck, checkPath, readCheck } from './check.mjs'
import { lineFiledUnder } from './checkout.mjs'
import { systemOwner } from './gates/root-settings.mjs'
import { harnessHome, logError } from './home.mjs'
import { antigravityEventOf, formatAntigravityOutput, isFromAntigravity } from './antigravity.mjs'
import { readHookInput } from './hook.mjs'
import { lockLine, lockProblem } from './lock.mjs'
import { TOOL_PREFIX, UnreadableState, readState, renderContext, renderReminder, renderUnreadable, statePath, taskLabel } from './state.mjs'
import { NoPlace, byLine, lineText, placeOf, unreadablePlace } from './state-place.mjs'
import { claimBrief, leaveBrief, leaveTicket } from './state-tickets.mjs'
import { parseTaskLine } from './task.mjs'

/** The plugin's folder: the one this hook was loaded from, which is the code that runs. Node.js names it where it really is. */
const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * The plugin's folder as Claude Code reached it: the folder above the hook's
 * script as Claude Code started it (`startedAs`, which Node.js keeps as it
 * was given, links and all), when that is where this code really is; else
 * `PLUGIN_ROOT`. Claude Code runs the plugin through that path again at the
 * next start, so a link on it is part of what has to be out of reach.
 */
function reachedRoot(startedAs) {
  if (typeof startedAs !== 'string' || !isAbsolute(startedAs)) return PLUGIN_ROOT
  const root = dirname(dirname(startedAs))
  try {
    return realpathSync(root) === realpathSync(PLUGIN_ROOT) ? root : PLUGIN_ROOT
  } catch {
    return PLUGIN_ROOT
  }
}

/** What a session on a detached HEAD whose first prompt names no task is told. */
const DETACHED_AT_START = "HEAD is on no branch (a detached HEAD), so no branch names the task here: the harness keeps the state of this work only when the session's first prompt starts with a HARNESS-TASK line that names it."

/**
 * What a session or a subagent that starts in a checkout whose record cannot
 * be read is told: `why` says so and names the file, as the check and state
 * tools' refusals there do, and it is told to leave it to a person.
 */
const unreadableAtStart = (why) => `${why} Do not change, move or remove the file. Tell the person the record cannot be read, and that it is theirs to put right or remove from their own terminal.`

/** The text to put into the context of the session starting in `cwd`, or `null` for nothing. */
function stateContext(cwd, transcriptPath) {
  let place
  try {
    place = placeOf({ cwd, transcriptPath }, 'nothing is handed to this session')
  } catch (error) {
    if (!(error instanceof NoPlace)) throw error
    // A record of the checkout that cannot be read names no task, so no state is handed, and the session is told why.
    if (error.reason === 'unreadable') return unreadableAtStart(error.message)
    // Outside any repository there is no task to have state; a detached HEAD is said, not logged: nothing went wrong.
    return error.reason === 'detached' ? DETACHED_AT_START : null
  }
  const { ctx, task, line } = place
  // The state first, then one line on the check of the task when it has one.
  return [recordedState(ctx, task, line), checkPointer(ctx, task)].filter(Boolean).join('\n\n') || null
}

/** What the session is handed of the state of the task: the record, a line naming the tool, or that the file could not be read. */
function recordedState(ctx, task, line) {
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

/**
 * One line for a task that has a check (`lib/check.mjs`): that it has one,
 * whether a person agreed to it, and the tool that shows it. Nothing an agent
 * declared is put into the context here: the tool shows it, quoted as data.
 * `null` for a task with no check.
 */
function checkPointer(ctx, task) {
  const file = checkPath(harnessHome(), ctx.name, task.key)
  try {
    const check = readCheck(file)
    if (!check) return null
    return `This task has a check, kept by the harness plugin: what "done" means for it, declared ${check.declared.at} and ${check.agreed ? 'recorded as agreed by a person' : 'not agreed yet'}. Read it with the \`${SHOW_TOOL}\` tool before you work: a turn that reports the task done is sent back until the record shows the proof.`
  } catch (error) {
    if (!(error instanceof UnreadableCheck)) throw error
    logError('state', error, { event: 'SessionStart', file })
    return `The check file of this task could not be read (${error.message}), so what "done" means for it is not known. Tell the person; the file is ${file}`
  }
}

/** The `HARNESS-TASK` line that opens `text`, or `null` when there is none in either form. */
function lineOf(text) {
  const line = parseTaskLine(text)
  return line && !line.malformed ? line : null
}

/** Keep the line of the brief of an `Agent` call, for the subagent it starts. */
function briefFor(input) {
  const line = lineOf(input.tool_input?.prompt)
  leaveBrief(harnessHome(), input.session_id, input.tool_use_id, {
    line: line ? lineText(line) : null,
    agent_type: typeof input.tool_input?.subagent_type === 'string' && input.tool_input.subagent_type ? input.tool_input.subagent_type : null,
    cwd: typeof input.cwd === 'string' ? input.cwd : null,
  })
}

/** A task as a person reads it: `issue #19`. */
const labelOf = (task) => taskLabel({ task: task.key, issue: task.issue ?? null, branch: task.branch ?? null })

/**
 * What a subagent that starts is handed: the state of the task its work is
 * recorded under, under a line that says which, or `null` for a brief with
 * no line or a task with no state. That is the task its brief's line names,
 * unless the checkout is filed under another (`lineFiledUnder()` in
 * `lib/checkout.mjs`): its state tools then record under the checkout's
 * task, so it is handed that task's state, never the line's, and the line
 * says so even when that task has no state yet. In a checkout whose record
 * of its task cannot be read the line names no task, as it names none for
 * the session start: the subagent is handed no state, and is told why,
 * naming the file.
 */
function subagentContext(input) {
  const brief = claimBrief(harnessHome(), input.session_id, typeof input.agent_type === 'string' ? input.agent_type : null)
  const line = lineOf(brief?.line)
  if (!line) return null
  const { ctx, task } = byLine(line, [input.cwd, brief.cwd])
  const unreadable = unreadablePlace(ctx, 'nothing is handed to this subagent')
  if (unreadable) return `This subagent's brief starts with \`${lineText(line)}\`.\n\n${unreadableAtStart(unreadable.message)}`
  // The checkout's record is the authority: its state tools record where it does.
  const filed = lineFiledUnder(ctx, task, { transcriptPath: typeof input.transcript_path === 'string' ? input.transcript_path : null })
  const moved = filed.key !== task.key
  const file = statePath(harnessHome(), ctx.name, filed.key)
  // Which line it is handed the state for: were it ever paired with another subagent's brief, the subagent can see so.
  const said = moved
    ? `This subagent's brief starts with \`${lineText(line)}\`, which names ${labelOf(task)}, but this checkout is filed under ${labelOf(filed)}, so its work is recorded under ${labelOf(filed)}`
    : `This subagent's brief starts with \`${lineText(line)}\``
  const handed = `${said}, so it is handed the recorded state of that task.`
  try {
    const state = readState(file)
    if (state) return `${handed}\n\n${renderContext(state)}`
    return moved ? `${said}. No state is recorded for ${labelOf(filed)} yet.` : null
  } catch (error) {
    if (!(error instanceof UnreadableState)) throw error
    logError('state', error, { event: 'SubagentStart', file })
    return `${handed}\n\n${renderUnreadable({ ctx, task: filed, file, reason: error.message })}`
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

/**
 * Answer the one hook event Claude Code hands on stdin.
 *
 * `dropIn` is the managed setting that keeps the harness on, the fixed path
 * `hooks/state.mjs` hands in (`DROP_IN_FILE`). `ownerOf`, `lstat` and
 * `release` are left to the system, and `startedAs` is the path of the
 * script Node.js was started with; a test hands its own, as
 * `test/lock-stand-in.mjs` does.
 */
export function stateHook(dropIn, { ownerOf = systemOwner, lstat = lstatSync, release, startedAs = process.argv[1] } = {}) {
  let event = null
  let fromAgy = false
  let rawAgyEvent = null
  let systemMessage = null
  let additionalContext = null
  try {
    // A reader that goes away early must not turn into a crash.
    process.stdout.on('error', () => {})
    const input = readHookInput()
    fromAgy = isFromAntigravity(input)
    rawAgyEvent = antigravityEventOf(input)
    event = input.hook_event_name ?? null
    // First, so that the person is told even when the state cannot be read.
    if (event === 'SessionStart') systemMessage = lockLine(lockProblem({ pluginRoot: reachedRoot(startedAs), interpreter: process.execPath, dropIn, platform: process.platform, release }, { ownerOf, lstat }))
    if (event === 'PreToolUse' && typeof input.tool_name === 'string' && input.tool_name.startsWith(TOOL_PREFIX)) ticketFor(input)
    if (event === 'PreToolUse' && input.tool_name === 'Agent') briefFor(input)
    additionalContext = event === 'SessionStart' ? stateContext(input.cwd, input.transcript_path) : event === 'SubagentStart' ? subagentContext(input) : null
  } catch (error) {
    logError('state', error, { event })
  }
  const answer = { ...(systemMessage ? { systemMessage } : {}), ...(additionalContext ? { hookSpecificOutput: { hookEventName: event, additionalContext } } : {}) }
  if (fromAgy) {
    try {
      process.stdout.write(JSON.stringify(formatAntigravityOutput(answer, rawAgyEvent)))
    } catch (error) {
      logError('state', error, { event })
    }
    return
  }
  if (Object.keys(answer).length === 0) return
  try {
    process.stdout.write(JSON.stringify(answer))
  } catch (error) {
    logError('state', error, { event })
  }
}
