/**
 * The tools of the state server: what an agent calls to add to the state of
 * its task and to read it.
 *
 * Every argument is named and checked here before anything is read or
 * written, and an argument the tool cannot use is answered with what to send
 * instead. The text of an entry is the value of an argument of a tool call,
 * so it reaches no shell, however it is written.
 *
 * Which task a call is for is never an argument: the ticket the state hook
 * left for the call says which agent made it, and where it works
 * (`state-tickets.mjs`).
 */

import { harnessHome, logError } from './home.mjs'
import { NoPlace, placeOf } from './state-place.mjs'
import { KINDS, RECORD_TOOL, RefusedInput, STEP, TEXT_MAX, TOOL_PREFIX, UnreadableState, readState, record, renderState, statePath, taskLabel } from './state.mjs'
import { takeTicket } from './state-tickets.mjs'

/** The kinds an agent records, in the order the tool offers them: the step, then the four lists. */
const RECORD_KINDS = [STEP, 'decision', 'failure', 'artifact', 'approval']

/** The tools as `tools/list` gives them. */
export const STATE_TOOLS = [
  {
    name: 'record',
    description: `Record where the work on this task stands, so that the next session on the task inherits it when it starts, instead of a retelling. Call it as it happens: when you start a new step, make a decision the next session must not undo, hit a failure it should know about, produce an artifact, or stop to wait for a person's approval. The task is the one your branch, or the HARNESS-TASK line that opens your prompt or brief, names. Recording the same entry twice stores it once.`,
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: RECORD_KINDS,
          description: "step: the step the work is on now, replacing the one before. decision: a decision that was made, and why. failure: something that failed. artifact: something produced, such as a file, a commit or a link. approval: something waiting for a person's approval.",
        },
        text: { type: 'string', description: `The step or the entry: one line of at most ${TEXT_MAX} characters.` },
      },
      required: ['kind', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'show',
    description: 'Show the whole recorded state of this task: the current step, and every pending approval, decision, failure and artifact with the time it was recorded. A session is handed the newest of them when it starts; this shows all of them.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

/** What a call that did nothing says it did not do, by tool. */
const OUTCOME = { record: 'nothing was recorded', show: 'there is nothing to show' }

/** What was given, named by its start when it is long: a refusal never repeats back all of something long. */
const NAMED_MAX = 80
const named = (text) => (text.length > NAMED_MAX ? `${text.slice(0, NAMED_MAX - 1)}…` : text)

/** The kind of a JSON value, in words. */
const typeOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'an object' : `a ${typeof value}`)

const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1)

/** A call the tool refuses: the text says why and what to send instead. */
class Refusal extends Error {}

/** The arguments of a call of `tool`, checked against what the tool takes. Throws `Refusal`. */
function checkArguments(tool, args) {
  const schema = STATE_TOOLS.find((each) => each.name === tool).inputSchema
  const takes = Object.keys(schema.properties)
  const outcome = sentence(OUTCOME[tool])
  const takesWhat = takes.length ? `It takes ${takes.join(' and ')}.` : 'It takes no arguments.'
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Refusal(`The ${tool} tool takes named arguments, and this call gave ${typeOf(args)}. ${takesWhat} ${outcome}.`)
  const unknown = Object.keys(args).filter((key) => !takes.includes(key))
  if (unknown.length) throw new Refusal(`The ${tool} tool takes no \`${named(unknown[0])}\`. ${takesWhat} ${outcome}.`)
  if (tool !== 'record') return args
  if (!Object.hasOwn(args, 'kind')) throw new Refusal(`The record tool needs \`kind\`: one of ${RECORD_KINDS.join(', ')}. ${outcome}.`)
  if (typeof args.kind !== 'string') throw new Refusal(`\`kind\` is text, and this is ${typeOf(args.kind)}. ${outcome}.`)
  if (!RECORD_KINDS.includes(args.kind)) throw new Refusal(`\`kind\` is one of ${RECORD_KINDS.join(', ')}, and "${named(args.kind)}" is none of them. ${outcome}.`)
  if (!Object.hasOwn(args, 'text')) throw new Refusal(`The record tool needs \`text\`: the step or the entry, one line of at most ${TEXT_MAX} characters. ${outcome}.`)
  if (typeof args.text !== 'string') throw new Refusal(`\`text\` is text, and this is ${typeOf(args.text)}. ${outcome}.`)
  return args
}

/** Which agent made the call: the ticket the state hook left for it. Throws `Refusal` when there is none. */
function callerOf(tool, ticket) {
  if (ticket && ticket.tool === `${TOOL_PREFIX}${tool}`) return ticket
  throw new Refusal(
    `The harness could not tell which agent made this call: the hook that runs before each call of this tool left no note of it, so ${OUTCOME[tool]}. The hooks of the harness plugin are not running in this session: they are turned off when \`disableAllHooks\` is set in the settings, and the plugin's hooks.json must be loaded with it.`,
  )
}

/** Set the step or add an entry, and say in one line what happened. */
function recordFor(caller, { kind, text }) {
  const { ctx, task } = placeOf(caller.cwd, OUTCOME.record)
  const label = taskLabel({ task: task.key, issue: task.issue, branch: task.branch })
  const file = statePath(harnessHome(), ctx.name, task.key)
  let done
  try {
    done = record(file, { ctx, task }, { kind, text })
  } catch (error) {
    if (error instanceof RefusedInput) throw new Refusal(error.message)
    throw error
  }
  const lines = []
  if (done.setAside) {
    logError('state', new Error(`the state file could not be read (${done.setAside.reason}) and was set aside`), { file, set_aside: done.setAside.path })
    lines.push(`The state file of ${label} could not be read (${done.setAside.reason}). It was kept as ${done.setAside.path} and a new record was started.`)
  }
  const what = kind === STEP ? 'Step set' : KINDS[kind].recorded
  lines.push(done.changed ? `${what} for ${label} in ${ctx.name}.` : `Already recorded for ${label} in ${ctx.name}: nothing changed.`)
  return { text: lines.join('\n'), isError: false }
}

/** The whole record as a person reads it. GitHub is not asked. */
function showFor(caller) {
  const { ctx, task } = placeOf(caller.cwd, OUTCOME.show)
  const label = taskLabel({ task: task.key, issue: task.issue, branch: task.branch })
  const file = statePath(harnessHome(), ctx.name, task.key)
  let state
  try {
    state = readState(file)
  } catch (error) {
    if (!(error instanceof UnreadableState)) throw error
    return { text: `The state file of ${label} in ${ctx.name} could not be read: ${error.message}. The next thing recorded moves it aside and starts a new record. Tell the person; the file is ${file}`, isError: true }
  }
  if (!state) return { text: `No state recorded yet for ${label} in ${ctx.name}. Record it with the \`${RECORD_TOOL}\` tool as the work goes on.`, isError: false }
  return { text: renderState(state, null, { notLookedUp: null }).trimEnd(), isError: false }
}

/** Carry out one call of a state tool: `{ text, isError }`. */
export function callStateTool(tool, args, meta) {
  // The ticket is taken first, so it is used up whatever becomes of the call.
  const ticket = takeTicket(harnessHome(), meta['claudecode/toolUseId'])
  try {
    const checked = checkArguments(tool, args)
    const caller = callerOf(tool, ticket)
    return tool === 'record' ? recordFor(caller, checked) : showFor(caller)
  } catch (error) {
    if (error instanceof Refusal || error instanceof NoPlace) return { text: error.message, isError: true }
    throw error
  }
}
