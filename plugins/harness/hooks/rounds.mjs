#!/usr/bin/env node
/**
 * The rounds hook: a task goes to a person after a fixed number of build and
 * QA rounds (`lib/rounds.mjs`).
 *
 * Before a file tool writes into the work of a task, it brings the task's
 * rounds up to date. When the change belongs to a round past the limit that
 * no person released, the call is held at Claude Code's approval prompt, in
 * any permission mode, and the person is shown every round with what QA
 * found. Approving that one call releases the round.
 *
 * A change made another way, by a shell command, is not held before it runs:
 * what a command changes is only known after it. It is found when the turn
 * ends (`Stop`, `SubagentStop`): the turn is sent back once with the same
 * list, and the stop after that tells the person.
 *
 * A file tool or a shell command that would write where the rounds are kept
 * is refused: no agent sets the count.
 *
 * If the hook breaks, the call proceeds and the turn ends; the reason is one
 * line in `<harness home>/logs/errors.log`.
 */

import { commandInto, fileToolInto, shown } from '../lib/check-hold.mjs'
import { harnessHome, logError } from '../lib/home.mjs'
import { askToolCall, denyToolCall, guard, pass, sendBack, tellPerson } from '../lib/hook.mjs'
import { deniedRoundsWrite, heldRepair, sentBackRounds, toldPersonRounds } from '../lib/rounds-hold.mjs'
import { roundsDir, settleRounds } from '../lib/rounds.mjs'
import { NoPlace, placeOf } from '../lib/state-place.mjs'
import { taskLabel } from '../lib/state.mjs'

const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const textOf = (value) => (typeof value === 'string' && value ? value : null)

/** The task the agent of `input` works on, or `null` when nothing names one or its repository is not on this machine. */
function placeIn(input) {
  try {
    const place = placeOf({ cwd: input.cwd, transcriptPath: textOf(input.transcript_path), agentId: textOf(input.agent_id) }, 'no round was counted')
    return place.ctx.root ? place : null
  } catch (error) {
    if (error instanceof NoPlace) return null
    throw error
  }
}

/** The task's rounds brought up to date, with what the words about them need. */
function settled(place, input, hold = null) {
  const { ctx, task } = place
  const found = settleRounds({
    ctx,
    task,
    transcriptPath: textOf(input.transcript_path),
    hold,
    onUnreadable: (error, file) => logError('rounds', error, { file, note: 'the rounds were counted again from the check, and written over it' }),
  })
  if (!found) return null
  return { ...found, label: taskLabel({ task: task.key, issue: task.issue, branch: task.branch }), repo: ctx.name }
}

/** Settings that were not used are said where they bite, and logged as a settings problem. */
function logged(found) {
  for (const problem of found.problems) logError('config', new Error(problem), { concern: 'rounds' })
  return found
}

/** Before a shell command or a file write: refuse one into the rounds folder, and hold a change to the work past the limit. */
function beforeCall(input) {
  const tool = input.tool_name
  const args = input.tool_input ?? {}
  const cwd = textOf(input.cwd) ?? process.cwd()
  const dir = roundsDir(harnessHome())
  if (tool === 'Bash') {
    if (commandInto(args.command, cwd, 'rounds')) return denyToolCall(deniedRoundsWrite(shown(args.command), dir))
  } else if (FILE_TOOLS.has(tool)) {
    const path = fileToolInto(tool, args, cwd, dir)
    if (path !== null) return denyToolCall(deniedRoundsWrite(`${tool} ${shown(path)}`, dir))
  } else return pass()

  const place = placeIn(input)
  if (!place) return pass()
  const intoWork = FILE_TOOLS.has(tool) && fileToolInto(tool, args, cwd, place.ctx.root) !== null
  const toolUseId = textOf(input.tool_use_id)
  const hold = intoWork && toolUseId ? { tool_use_id: toolUseId, tool, session_id: textOf(input.session_id), agent_id: textOf(input.agent_id), transcript_path: textOf(input.transcript_path) } : null
  const found = settled(place, input, hold)
  if (!intoWork || !found?.standing.held) return pass()
  return askToolCall(heldRepair(logged(found)))
}

/** When a turn ends: send it back once when the work was changed past the limit with no person releasing the round. */
function atStop(input) {
  // Claude Code reports the stop of its own helper agents as a subagent's, with no agent type. They do no work for a person.
  if (input.hook_event_name === 'SubagentStop' && !input.agent_type) return pass()
  const place = placeIn(input)
  const found = place ? settled(place, input) : null
  if (!found?.standing.unreleased.length) return pass()
  logged(found)
  return input.stop_hook_active === true ? tellPerson(toldPersonRounds(found)) : sendBack(sentBackRounds(found))
}

guard('rounds', (input) => {
  const event = input.hook_event_name
  if (event === 'PreToolUse') return beforeCall(input)
  if (event === 'Stop' || event === 'SubagentStop') return atStop(input)
  return pass()
})
