/**
 * The lessons hook (`hooks/lessons.mjs`).
 *
 * Before a call of a tool of the lessons server it leaves the server a
 * ticket for the call, saying which agent is calling and where it works
 * (`lib/state-tickets.mjs`). Two calls are held for a person, at Claude
 * Code's approval prompt, in any permission mode: a lesson that would be
 * guidance only, as nothing stops its failure, and the result of a baseline
 * comparison. The ticket says the call was held and what the person was
 * shown, and the server accepts nothing else. A call the server would refuse
 * anyway is not put to a person.
 *
 * A shell command or a file tool that would write into the folder the
 * lessons are kept in is refused: no agent records, changes or removes a
 * lesson but through the server.
 *
 * The hook runs no reproduction and reads no settings: that is the server's
 * to do, with the root-owned file. If the hook breaks, the call proceeds with
 * no ticket and the server does nothing for it; the reason is one line in
 * `<harness home>/logs/errors.log`.
 */

import { commandInto, fileToolInto, shown } from './check-hold.mjs'
import { harnessHome, tildify } from './home.mjs'
import { askToolCall, denyToolCall, guard, pass } from './hook.mjs'
import { ACCEPTED, BASELINE_TOOL, RECORD_TOOL, RefusedLesson, TOOL_PREFIX, UnreadableLessons, lessonsDir, lessonsPath, readLessons, shapeOf } from './lesson.mjs'
import { acceptanceOf, resolveLesson } from './lesson-probe.mjs'
import { awaitsBaseline, baselineArgs, baselineDigest, guidanceDigest, heldBaseline, heldGuidance } from './lesson-tools.mjs'
import { leaveTicket } from './state-tickets.mjs'

const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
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
 * The lesson of a `record` call, when it would be guidance only and the
 * server would take it: `null` otherwise. Only a lesson with no artifact, or
 * with an entry in a rules file other than the global one, is guidance only,
 * and neither needs the task of the agent or the settings to be found.
 */
function guidanceIn(args, caller) {
  try {
    const shape = shapeOf(args ?? {})
    if (shape.artifact && shape.artifact.kind !== 'memory') return null
    const lesson = resolveLesson(shape, caller)
    return acceptanceOf(lesson) === ACCEPTED.guidance ? lesson : null
  } catch (error) {
    if (error instanceof RefusedLesson) return null
    throw error
  }
}

/** The lesson and result of a `baseline` call, when the lesson still awaits one: `null` otherwise. */
function baselineIn(args) {
  let given
  let lessons
  try {
    given = baselineArgs(args ?? {})
    lessons = readLessons(lessonsPath(harnessHome()))
  } catch (error) {
    if (error instanceof RefusedLesson || error instanceof UnreadableLessons) return null
    throw error
  }
  const lesson = lessons.find((each) => each.id === given.id)
  return lesson && awaitsBaseline(lesson) ? { lesson, ...given } : null
}

/** Before a call of a lessons tool: leave its ticket, and hold the call when only a person may make it. */
function beforeLessonsTool(input) {
  const caller = callerOf(input)
  if (input.tool_name === RECORD_TOOL) {
    const lesson = guidanceIn(input.tool_input, caller)
    if (lesson) {
      leaveTicket(harnessHome(), input.tool_use_id, { ...caller, held: 'guidance', digest: guidanceDigest(lesson) })
      return askToolCall(heldGuidance(lesson))
    }
  }
  if (input.tool_name === BASELINE_TOOL) {
    const found = baselineIn(input.tool_input)
    if (found) {
      leaveTicket(harnessHome(), input.tool_use_id, { ...caller, held: 'baseline', digest: baselineDigest(found.lesson, found.result, found.note) })
      return askToolCall(heldBaseline(found.lesson, found.result, found.note))
    }
  }
  leaveTicket(harnessHome(), input.tool_use_id, caller)
  return pass()
}

/** What an agent reads when a write into the lessons folder is refused. */
export function deniedLessonsWrite(what, dir) {
  return `Refused by the harness: ${what} would write into ${tildify(dir)}, where the harness keeps the lessons: each failure recorded once, with the artifact that stops it. No agent writes there; a lesson is recorded through the ${RECORD_TOOL} tool, and the server checks it. A person changes what is kept there from their own terminal.`
}

/** Before a shell command or a file tool: refuse one that would write where the lessons are kept. */
function beforeWrite(input) {
  const tool = input.tool_name
  const args = input.tool_input ?? {}
  const cwd = textOf(input.cwd) ?? process.cwd()
  const dir = lessonsDir(harnessHome())
  if (tool === 'Bash') {
    if (commandInto(args.command, cwd, 'lessons')) return denyToolCall(deniedLessonsWrite(shown(args.command), dir))
  } else if (FILE_TOOLS.has(tool)) {
    const path = fileToolInto(tool, args, cwd, dir)
    if (path !== null) return denyToolCall(deniedLessonsWrite(`${tool} ${shown(path)}`, dir))
  }
  return pass()
}

/** The hook, as `hooks/lessons.mjs` runs it. */
export function lessonsHook() {
  guard('lessons', (input) => {
    if (input.hook_event_name !== 'PreToolUse') return pass()
    const tool = typeof input.tool_name === 'string' ? input.tool_name : ''
    if (tool.startsWith(TOOL_PREFIX)) return beforeLessonsTool(input)
    return beforeWrite(input)
  })
}
