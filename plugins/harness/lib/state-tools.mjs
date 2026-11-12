/**
 * The tools of the state server: what an agent calls to add to the state of
 * its task, to mark an entry of it resolved, and to read it.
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
import { KINDS, NOTE_MAX, RECORD_TOOL, RESOLVABLE, RefusedInput, STEP, TEXT_MAX, TOOL_PREFIX, UnreadableState, checkText, issueAsData, readState, record, renderState, resolveEntry, statePath, taskLabel } from './state.mjs'
import { lookUpIssue } from './state-issue.mjs'
import { takeTicket } from './state-tickets.mjs'

/** The kinds an agent records, in the order the tool offers them: the step, then the four lists. */
const RECORD_KINDS = [STEP, 'decision', 'failure', 'artifact', 'approval']

/** `a`, `a and b`, `a, b and c`. */
const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)
/** `a`, `a or b`, `a, b or c`. */
const either = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`)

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
    name: 'resolve',
    description: `Mark an entry of this task's record resolved: a pending approval that was given or refused, a failure that was fixed, a decision that no longer holds. Give its kind, the number the record gives it, and a short note on how it was resolved. The entry stays in the record with the note and the time, and the next session is told it was resolved instead of being asked to act on it.`,
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: RESOLVABLE, description: "approval: something that was waiting for a person's approval. decision: a decision that no longer holds. failure: something that failed and was fixed." },
        entry: { type: 'integer', minimum: 1, description: 'The number the record gives the entry: a session is handed each entry under its number, and the show tool lists them by number.' },
        note: { type: 'string', description: `How it was resolved: one line of at most ${NOTE_MAX} characters.` },
      },
      required: ['kind', 'entry', 'note'],
      additionalProperties: false,
    },
  },
  {
    name: 'show',
    description: 'Show the whole recorded state of this task: the current step, and every pending approval, decision, failure and artifact with the time it was recorded, and how and when each resolved one was resolved. A session is handed the newest of them when it starts; this shows all of them.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

/** What a call that did nothing says it did not do, by tool. */
const OUTCOME = { record: 'nothing was recorded', resolve: 'nothing was resolved', show: 'there is nothing to show' }

/** What each tool needs, in the order it is checked, and what to say of each when it is missing. */
const NEEDS = {
  record: { kind: `one of ${RECORD_KINDS.join(', ')}`, text: `the step or the entry, one line of at most ${TEXT_MAX} characters` },
  resolve: { kind: `one of ${RESOLVABLE.join(', ')}`, entry: 'the number the record gives the entry', note: `how it was resolved, one line of at most ${NOTE_MAX} characters` },
  show: {},
}

/** What was given, named by its start when it is long: a refusal never repeats back all of something long. */
const NAMED_MAX = 80
const named = (text) => (text.length > NAMED_MAX ? `${text.slice(0, NAMED_MAX - 1)}…` : text)

/** The kind of a JSON value, in words. */
const typeOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'an object' : typeof value === 'string' ? 'text' : `a ${typeof value}`)

const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1)

/** A call the tool refuses: the text says why and what to send instead. */
class Refusal extends Error {}

/** The arguments of a call of `tool`, checked against what the tool takes. Throws `Refusal`. */
function checkArguments(tool, args) {
  const schema = STATE_TOOLS.find((each) => each.name === tool).inputSchema
  const takes = Object.keys(schema.properties)
  const outcome = sentence(OUTCOME[tool])
  const takesWhat = takes.length ? `It takes ${listed(takes)}.` : 'It takes no arguments.'
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Refusal(`The ${tool} tool takes named arguments, and this call gave ${typeOf(args)}. ${takesWhat} ${outcome}.`)
  const unknown = Object.keys(args).filter((key) => !takes.includes(key))
  if (unknown.length) throw new Refusal(`The ${tool} tool takes no \`${named(unknown[0])}\`. ${takesWhat} ${outcome}.`)

  for (const [name, what] of Object.entries(NEEDS[tool])) {
    if (!Object.hasOwn(args, name)) throw new Refusal(`The ${tool} tool needs \`${name}\`: ${what}. ${outcome}.`)
    const value = args[name]
    const property = schema.properties[name]
    if (property.type === 'integer') {
      if (!Number.isInteger(value) || value < property.minimum) throw new Refusal(`\`${name}\` is a whole number from ${property.minimum}, ${what}, and this is ${typeof value === 'number' ? value : typeOf(value)}. ${outcome}.`)
      continue
    }
    if (typeof value !== 'string') throw new Refusal(`\`${name}\` is text, and this is ${typeOf(value)}. ${outcome}.`)
    if (property.enum && !property.enum.includes(value)) {
      const only = tool === 'resolve' ? `: only ${either(RESOLVABLE.map((kind) => `a ${KINDS[kind].one}`))} is resolved` : ''
      throw new Refusal(`\`${name}\` is one of ${property.enum.join(', ')}, and "${named(value)}" is none of them${only}. ${outcome}.`)
    }
  }
  return args
}

/** Which agent made the call: the ticket the state hook left for it. Throws `Refusal` when there is none. */
function callerOf(tool, ticket) {
  if (ticket && ticket.tool === `${TOOL_PREFIX}${tool}`) return ticket
  throw new Refusal(
    `The harness could not tell which agent made this call: the hook that runs before each call of this tool left no note of it, so ${OUTCOME[tool]}. The hooks of the harness plugin are not running in this session: they are turned off when \`disableAllHooks\` is set in the settings, and the plugin's hooks.json must be loaded with it.`,
  )
}

/** The task of the calling agent, how it is named, and the file of its state. */
function whereFor(caller, tool) {
  const { ctx, task } = placeOf({ cwd: caller.cwd, transcriptPath: caller.transcript_path, agentId: caller.agent_id }, OUTCOME[tool])
  return { ctx, task, label: taskLabel({ task: task.key, issue: task.issue, branch: task.branch }), file: statePath(harnessHome(), ctx.name, task.key) }
}

/**
 * How an answer names the task: an issue never by its number alone. With
 * the record `state`, the stored title follows the number, quoted as the
 * data it is, or the words that say why it is not known. With no record
 * given, the one in the file is read for it, and an answer about a task with
 * no record, or with one that cannot be read, says that in words instead. A
 * feature and a branch are named as they are.
 */
function taskNamed(where, state = null) {
  if (where.task.issue === null) return where.label
  if (state) return `${where.label}${issueAsData(state).titled}`
  try {
    const stored = readState(where.file)
    return stored ? taskNamed(where, stored) : `${where.label} (its title is not known: no state is recorded for it yet)`
  } catch (error) {
    if (!(error instanceof UnreadableState)) throw error
    return `${where.label} (its title is not known: the state file that holds it could not be read)`
  }
}

/** Whether the record in `file` holds nothing of its issue yet: none started, one that cannot be read, or one written before titles were kept. */
function knowsNothingOfIssue(file) {
  try {
    const state = readState(file)
    return !state || state.issue_info === undefined
  } catch (error) {
    if (error instanceof UnreadableState) return true // it is set aside, and a new record is started
    throw error
  }
}

/** Set the step or add an entry, and say in one line what happened. */
function recordFor(caller, { kind, text }) {
  const where = whereFor(caller, 'record')
  const { ctx, task, file } = where
  let done
  try {
    checkText(kind, text) // a text that is refused asks GitHub nothing
    // The first record for an issue stores its title and use case (ruling of 2026-11-11).
    const issueInfo = task.issue !== null && knowsNothingOfIssue(file) ? lookUpIssue(ctx, task.issue) : undefined
    done = record(file, { ctx, task, issueInfo }, { kind, text })
  } catch (error) {
    if (error instanceof RefusedInput) throw new Refusal(error.message)
    // A write that could not be made, such as a blocked lock, is said in a sentence that names the task.
    throw new Refusal(`Nothing was recorded for ${taskNamed(where)} in ${ctx.name}: ${error.message}`)
  }
  const told = taskNamed(where, done.state)
  const lines = []
  if (done.setAside) {
    logError('state', new Error(`the state file could not be read (${done.setAside.reason}) and was set aside`), { file, set_aside: done.setAside.path })
    lines.push(`The state file of ${told} could not be read (${done.setAside.reason}). It was kept as ${done.setAside.path} and a new record was started.`)
  }
  const what = kind === STEP ? 'Step set' : KINDS[kind].recorded
  lines.push(done.changed ? `${what} for ${told} in ${ctx.name}.` : `Already recorded for ${told} in ${ctx.name}: nothing changed.`)
  return { text: lines.join('\n'), isError: false }
}

/** Mark an entry resolved, and say in one line what happened. */
function resolveFor(caller, { kind, entry, note }) {
  const where = whereFor(caller, 'resolve')
  const { ctx, task, file } = where
  let done
  try {
    done = resolveEntry(file, { ctx, task }, { kind, entry, note })
  } catch (error) {
    if (error instanceof RefusedInput) throw new Refusal(error.message)
    if (error instanceof UnreadableState) throw new Refusal(`The state file of ${taskNamed(where)} in ${ctx.name} could not be read: ${error.message}, so nothing was resolved. Tell the person; the file is ${file}`)
    throw error
  }
  const told = taskNamed(where, done.state)
  const { one, many } = KINDS[kind]
  if (!done.found) throw new Refusal(`${sentence(told)} in ${ctx.name} has ${done.count ? `${done.count} ${done.count === 1 ? one : many}` : `no ${many}`}, so there is no ${one} ${entry}. Nothing was resolved.`)
  if (!done.changed) return { text: `${sentence(one)} ${entry} of ${told} in ${ctx.name} was already resolved (${done.entry.resolved.resolved_at}): nothing changed.`, isError: false }
  return { text: `${sentence(one)} ${entry} resolved for ${told} in ${ctx.name}.`, isError: false }
}

/** The whole record as a person reads it. GitHub is not asked. */
function showFor(caller) {
  const { ctx, label, file } = whereFor(caller, 'show')
  let state
  try {
    state = readState(file)
  } catch (error) {
    if (!(error instanceof UnreadableState)) throw error
    return { text: `The state file of ${label} in ${ctx.name} could not be read: ${error.message}. The next thing recorded moves it aside and starts a new record. Tell the person; the file is ${file}`, isError: true }
  }
  if (!state) return { text: `No state recorded yet for ${label} in ${ctx.name}. Record it with the \`${RECORD_TOOL}\` tool as the work goes on.`, isError: false }
  return { text: renderState(state, null, { notLookedUp: null, forAgent: true }).trimEnd(), isError: false }
}

const CARRY_OUT = { record: recordFor, resolve: resolveFor, show: showFor }

/** Carry out one call of a state tool: `{ text, isError }`. */
export function callStateTool(tool, args, meta) {
  // The ticket is taken first, so it is used up whatever becomes of the call.
  const ticket = takeTicket(harnessHome(), meta['claudecode/toolUseId'])
  try {
    const checked = checkArguments(tool, args)
    return CARRY_OUT[tool](callerOf(tool, ticket), checked)
  } catch (error) {
    if (error instanceof Refusal || error instanceof NoPlace) return { text: error.message, isError: true }
    throw error
  }
}
