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

import { join } from 'node:path'
import { changeOf, checkoutsDir, deniedCheckoutWrite, headTask, heldDetached, heldMove, heldUnreadable, holdCheckout, pinCheckout, realRoot, sentBackUnreadable, settleCheckout, toldPersonUnreadable, unreadableCheckout } from './checkout.mjs'
import { writesOf } from './check-evidence.mjs'
import { commandInto, fileToolInto, shown } from './check-hold.mjs'
import { repoContext } from './git.mjs'
import { harnessHome, logError } from './home.mjs'
import { askToolCall, denyToolCall, guard, pass, sendBack, tellPerson } from './hook.mjs'
import { readRootFile } from './gates/root-settings.mjs'
import { deniedRoundsWrite, heldDamaged, heldRepair, sentBackRounds, toldPersonRounds } from './rounds-hold.mjs'
import { UnreadableRounds, roundsDir, roundsLimit, roundsResult, settleRounds } from './rounds.mjs'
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

/**
 * The task's rounds brought up to date, with what the words about them
 * need: `damaged` is `{ file, why }` when the rounds file could not be read
 * and was counted again, else `null`. `root` reads the root-owned settings
 * file.
 */
function settled(place, input, root, hold = null) {
  const { ctx, task } = place
  let damaged = null
  const found = settleRounds({
    ctx,
    task,
    transcriptPath: textOf(input.transcript_path),
    root: root(),
    hold,
    onUnreadable: (error, file) => {
      damaged = { file, why: error.message }
      logError('rounds', error, { file, note: 'the rounds were counted again from the check, and written over it' })
    },
  })
  if (!found) return null
  return { ...found, damaged, label: taskLabel({ task: task.key, issue: task.issue, branch: task.branch }), repo: ctx.name }
}

/**
 * What a move of the checkout `ctx` from the task `from` to `to` releases,
 * for the person's prompt: `{ limit, from, to }`, each task's rounds as a
 * count, or `null` for one whose rounds file cannot be read. Read only: no
 * count is started for either task by saying so.
 */
function releasedBy(ctx, from, to, input, root) {
  const settings = root()
  const read = (task) => {
    try {
      return roundsResult({ ctx, task, transcriptPath: textOf(input.transcript_path), root: settings })
    } catch (error) {
      if (error instanceof UnreadableRounds) return null
      throw error
    }
  }
  return { limit: roundsLimit(ctx.root, settings).limit, from: read(from)?.used ?? null, to: read(to)?.used ?? null }
}

/** Settings that were not used are said where they bite, and logged as a settings problem. */
function logged(found) {
  for (const problem of found.problems) logError('config', new Error(problem), { concern: 'rounds' })
  return found
}

/** The folders no agent writes into: the rounds of each task, and the task each checkout is filed under. */
const KEPT = [
  ['rounds', roundsDir, deniedRoundsWrite],
  ['checkouts', checkoutsDir, deniedCheckoutWrite],
]

/** The refusal of a call that would write into a folder the harness keeps, or `null`. */
function intoKept(tool, args, cwd, home) {
  for (const [name, dirOf, denied] of KEPT) {
    const dir = dirOf(home)
    if (tool === 'Bash' && commandInto(args.command, cwd, name)) return denied(shown(args.command), dir)
    if (FILE_TOOLS.has(tool)) {
      const path = fileToolInto(tool, args, cwd, dir)
      if (path !== null) return denied(`${tool} ${shown(path)}`, dir)
    }
  }
  return null
}

/** Whether the shell `line`, run in `cwd`, spells out a write into the work tree of the checkout `ctx`, not into its git folder (`writesOf()`). */
function spellsWriteInto(line, cwd, ctx) {
  const into = (path, dir) => fileToolInto('Write', { file_path: path }, cwd, dir) !== null
  return typeof line === 'string' && writesOf(line, cwd).some((path) => into(path, ctx.root) && !into(path, join(ctx.root, '.git')))
}

/**
 * The task the `HARNESS-TASK` line of the agent of `place` names, when the
 * line names the work of the checkout `ctx` the agent works in, else `null`.
 * A line for a branch that is not checked out there names no work of it.
 */
function lineHere(place, ctx) {
  if (!place?.line || !place.lineTask || !place.ctx.root || place.ctx.left) return null
  return realRoot(place.ctx.root) === realRoot(ctx.root) ? place.lineTask : null
}

/**
 * For a change about to be made to the work tree of the checkout the agent
 * works in: the checkout filed under its task when it has no record yet, and
 * nothing more; or, for a file tool, when that task is another than the
 * record's, the change kept as held for a person, as `{ from, to, line,
 * repo, root, ctx }` (`to` is `null` for a detached HEAD). `null` when
 * nothing is held. The change's task is the one the agent's `HARNESS-TASK`
 * line names when it names this checkout's work, else HEAD's.
 *
 * A shell command is never held here: what it changed is counted when the
 * turn ends. One that spells out a write into the work tree files a
 * checkout with no record, as a file tool's change does, and one that only
 * reads, such as `git status`, files nothing. `place` is the agent's
 * (`placeIn()`), or `null`.
 *
 * A record that cannot be read is never written over: a file tool's change
 * is then held as `{ unreadable: { file, why, repo, root } }`, naming it.
 */
function checkoutChange(call, args, cwd, home, place) {
  // Named by its directory, the place is the checkout the agent works in, so git is not asked about it twice.
  const ctx = place && place.line === null ? place.ctx : repoContext(cwd)
  if (!ctx?.root) return null
  const named = lineHere(place, ctx)
  if (call.tool === 'Bash') {
    if (spellsWriteInto(args.command, cwd, ctx)) pinCheckout({ ctx, home, task: named })
    return null
  }
  if (fileToolInto(call.tool, args, cwd, ctx.root) === null) return null
  let unreadable = null
  const { file, record } = settleCheckout({
    ctx,
    home,
    transcriptPath: call.transcript_path,
    onUnreadable: (error, path) => {
      unreadable = { file: path, why: error.message, repo: ctx.name, root: ctx.root }
      logError('rounds', error, { file: path, note: 'the change was held for a person, and the file is left as it is' })
    },
  })
  if (unreadable) return { unreadable }
  if (!record) {
    pinCheckout({ ctx, home, task: named })
    return null
  }
  const change = changeOf(record, headTask(ctx), named)
  if (!change) return null
  if (call.tool_use_id) holdCheckout(file, call, change.to)
  return { from: record.task, to: change.to, line: change.line ?? false, repo: ctx.name, root: ctx.root, ctx }
}

/**
 * A checkout with no record is filed under its task once the rounds hook has
 * counted a change to its work, however the change was made: a builder that
 * uses only commands that do not spell out what they write is kept to its
 * task from then on too. A line for a branch that is not checked out there
 * files nothing.
 */
function fileCounted(place, found, home) {
  if (found?.record.rounds.length && place.ctx.root && !place.ctx.left) pinCheckout({ ctx: place.ctx, home, task: place.line ? place.lineTask : null })
}

/**
 * Before a shell command or a file write: refuse one into the rounds folder
 * or the checkouts folder; hold a change to the work of a checkout whose
 * HEAD names another task than it is filed under; and hold a change to the
 * work past the limit.
 */
function beforeCall(input, root) {
  const tool = input.tool_name
  const args = input.tool_input ?? {}
  const cwd = textOf(input.cwd) ?? process.cwd()
  const home = harnessHome()
  if (tool !== 'Bash' && !FILE_TOOLS.has(tool)) return pass()
  const refused = intoKept(tool, args, cwd, home)
  if (refused) return denyToolCall(refused)

  const toolUseId = textOf(input.tool_use_id)
  const call = { tool_use_id: toolUseId, tool, session_id: textOf(input.session_id), agent_id: textOf(input.agent_id), transcript_path: textOf(input.transcript_path) }
  const place = placeIn(input)
  const moved = checkoutChange(call, args, cwd, home, place)
  // A record that cannot be read names no task: nothing is counted for any until a person has seen it.
  if (moved?.unreadable) return askToolCall(heldUnreadable(moved.unreadable))
  // A checkout moving to another task is the person's to allow before anything is counted for either task.
  if (moved?.to) return askToolCall(heldMove({ ...moved, rounds: releasedBy(moved.ctx, moved.from, moved.to, input, root) }))

  const intoWork = place !== null && FILE_TOOLS.has(tool) && fileToolInto(tool, args, cwd, place.ctx.root) !== null
  const found = place ? settled(place, input, root, intoWork && toolUseId ? call : null) : null
  if (place) fileCounted(place, found, home)
  const repair = intoWork && found?.standing.held ? logged(found) : null
  if (moved) return askToolCall(heldDetached({ task: moved.from, repo: moved.repo, root: moved.root, repair }))
  if (repair) return askToolCall(heldRepair(repair))
  // A rounds file that could not be read was counted again, and the change that found it is the person's to see, at any count.
  return intoWork && found?.damaged ? askToolCall(heldDamaged(found)) : pass()
}

/**
 * When a turn ends: send it back once when the work was changed past the
 * limit with no person releasing the round, or when the record of the
 * checkout it ends in cannot be read, and nothing is counted for any task.
 */
function atStop(input, root) {
  // Claude Code reports the stop of its own helper agents as a subagent's, with no agent type. They do no work for a person.
  if (input.hook_event_name === 'SubagentStop' && !input.agent_type) return pass()
  const here = repoContext(textOf(input.cwd) ?? process.cwd())
  const unreadable = here?.root ? unreadableCheckout(here, harnessHome()) : null
  if (unreadable) {
    const words = { ...unreadable, repo: here.name, root: here.root }
    return input.stop_hook_active === true ? tellPerson(toldPersonUnreadable(words)) : sendBack(sentBackUnreadable(words))
  }
  const place = placeIn(input)
  const found = place ? settled(place, input, root) : null
  if (place) fileCounted(place, found, harnessHome())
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
