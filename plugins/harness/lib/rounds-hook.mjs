/**
 * The rounds hook, as a function: `hooks/rounds.mjs` is this and nothing
 * else. What the hook is for is said there.
 *
 * It is a function so that the tests can start the same hook with the one
 * thing a test cannot have for real handed in: the root-owned settings file
 * (`lib/gates/root-settings.mjs`), the only place the round limit is raised.
 * The script hands it the one fixed path, `ROOT_SETTINGS_FILE`. Nothing here
 * reads an environment variable or an argument of the process.
 */

import { commandInto, fileToolInto, shown } from './check-hold.mjs'
import { harnessHome, logError } from './home.mjs'
import { askToolCall, denyToolCall, guard, pass, sendBack, tellPerson } from './hook.mjs'
import { readRootFile } from './gates/root-settings.mjs'
import { deniedRoundsWrite, heldRepair, sentBackRounds, toldPersonRounds } from './rounds-hold.mjs'
import { roundsDir, settleRounds } from './rounds.mjs'
import { NoPlace, placeOf } from './state-place.mjs'
import { taskLabel } from './state.mjs'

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

/** The task's rounds brought up to date, with what the words about them need. `root` reads the root-owned settings file. */
function settled(place, input, root, hold = null) {
  const { ctx, task } = place
  const found = settleRounds({
    ctx,
    task,
    transcriptPath: textOf(input.transcript_path),
    root: root(),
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
function beforeCall(input, root) {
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
  const found = settled(place, input, root, hold)
  if (!intoWork || !found?.standing.held) return pass()
  return askToolCall(heldRepair(logged(found)))
}

/** When a turn ends: send it back once when the work was changed past the limit with no person releasing the round. */
function atStop(input, root) {
  // Claude Code reports the stop of its own helper agents as a subagent's, with no agent type. They do no work for a person.
  if (input.hook_event_name === 'SubagentStop' && !input.agent_type) return pass()
  const place = placeIn(input)
  const found = place ? settled(place, input, root) : null
  if (!found?.standing.unreleased.length) return pass()
  logged(found)
  return input.stop_hook_active === true ? tellPerson(toldPersonRounds(found)) : sendBack(sentBackRounds(found))
}

/**
 * Read one hook event from stdin, answer it, and exit 0. `rootFile` is the
 * root-owned settings file, read through the checks the gates use, and only
 * for an event about a task's work; `null` reads none, so nothing raises the
 * limit. `ownerOf` is that file's owner check, left to the system's but for a
 * test.
 */
export function roundsHook(rootFile = null, ownerOf = undefined) {
  const root = () => readRootFile(rootFile, ownerOf)
  guard('rounds', (input) => {
    const event = input.hook_event_name
    if (event === 'PreToolUse') return beforeCall(input, root)
    if (event === 'Stop' || event === 'SubagentStop') return atStop(input, root)
    return pass()
  })
}
