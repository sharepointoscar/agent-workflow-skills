/**
 * The tools of the graph server: what an orchestrator calls to declare the
 * shape of a body of work and to ask what can start.
 *
 * Which task a call is for, and which agent made it, is never an argument:
 * the ticket the graph hook left for the call says so, from what Claude Code
 * told the hook (`state-tickets.mjs`). An argument could be got wrong, or
 * made up.
 */

import { DECLARE_TOOL, NODES_MAX, RefusedGraph, TITLE_MAX, TOOL_PREFIX, UnreadableGraph, checkNodes, declareGraph, graphLabel, graphPath, graphView, graphsOf, listed, nodeLabel, readGraph, renderGraph } from './graph.mjs'
import { FILES_MAX } from './check.mjs'
import { LABELS, LABEL_NAMES } from './graph-labels.mjs'
import { harnessHome } from './home.mjs'
import { NoPlace, placeOf } from './state-place.mjs'
import { taskLabel } from './state.mjs'
import { takeTicket } from './state-tickets.mjs'

const text = (description) => ({ type: 'string', description })
const issue = (description) => ({ type: 'integer', minimum: 1, description })

const LABELS_TOLD = LABEL_NAMES.map((name) => `${name} (${LABELS[name].means}; requires ${listed(LABELS[name].requires)})`).join('; ')

/** The tools as `tools/list` gives them. */
export const GRAPH_TOOLS = [
  {
    name: 'declare',
    description: `Declare the task graph of this body of work: every task, the files each one owns, the label of its change and the tasks it depends on. The graph is kept outside the repository, where only the harness writes it. Declare it before the tasks start. Declared again, it keeps what happened to every task: a task that has started keeps the files it owns and the tasks it depends on. The body of work is the one your branch, or the HARNESS-TASK line that opens your prompt or brief, names.`,
    inputSchema: {
      type: 'object',
      properties: {
        nodes: {
          type: 'array',
          minItems: 1,
          maxItems: NODES_MAX,
          description: 'The tasks of the body of work, one per GitHub issue.',
          items: {
            type: 'object',
            properties: {
              issue: issue('The number of the task’s GitHub issue, such as 13. Its check (the check tools) is the check of this task.'),
              title: text(`The title of the issue, on one line of at most ${TITLE_MAX} characters.`),
              files: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: FILES_MAX, description: 'The files the task owns, as paths or patterns from the top of the repository: src/**, test/*.mjs, README.md. ** crosses folders, * does not. Once the task passes, no agent edits them.' },
              label: { type: 'string', enum: LABEL_NAMES, description: `What kind of change the task makes, which decides the checks it must show before it passes: ${LABELS_TOLD}.` },
              depends_on: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'The issue numbers of the tasks that must pass before this one starts. Leave it out for none.' },
            },
            required: ['issue', 'title', 'files', 'label'],
            additionalProperties: false,
          },
        },
      },
      required: ['nodes'],
      additionalProperties: false,
    },
  },
  {
    name: 'show',
    description: 'Show the task graph of this body of work: every task with its state, the files it owns, its label, what it depends on, and which tasks can start now. A task whose own issue is a task of a graph sees that graph.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

/** What a call that did nothing says it did not do, by tool. */
export const OUTCOME = { declare: 'nothing was declared', show: 'there is nothing to show' }

const sentence = (words) => words.charAt(0).toUpperCase() + words.slice(1)
const typeOf = (value) => (value === undefined ? 'missing' : value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'an object' : typeof value === 'string' ? 'text' : `a ${typeof value}`)
const named = (words) => (words.length > 80 ? `${words.slice(0, 79)}…` : words)

/** A call the tool refuses: the text says why and what to send instead. */
export class Refusal extends Error {}

/** The arguments of a call of `tool`: named, none the tool does not take, none it needs missing. Throws `Refusal`. */
function checkArguments(tool, args) {
  const schema = GRAPH_TOOLS.find((each) => each.name === tool).inputSchema
  const takes = Object.keys(schema.properties)
  const outcome = `${sentence(OUTCOME[tool])}.`
  const takesWhat = takes.length ? `It takes ${listed(takes)}.` : 'It takes no arguments.'
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Refusal(`The ${tool} tool takes named arguments, and this call gave ${typeOf(args)}. ${takesWhat} ${outcome}`)
  const unknown = Object.keys(args).filter((key) => !takes.includes(key))
  if (unknown.length) throw new Refusal(`The ${tool} tool takes no \`${named(unknown[0])}\`. ${takesWhat} ${outcome}`)
  const missing = (schema.required ?? []).filter((key) => !Object.hasOwn(args, key))
  if (missing.length) throw new Refusal(`The ${tool} tool needs \`${missing[0]}\`: ${schema.properties[missing[0]].description} ${outcome}`)
  return args
}

/** Which agent made the call: the ticket the graph hook left for it. Throws `Refusal` when there is none. */
function callerOf(tool, ticket) {
  if (ticket && ticket.tool === `${TOOL_PREFIX}${tool}`) return ticket
  throw new Refusal(
    `The harness could not tell which agent made this call: the hook that runs before each call of this tool left no note of it, so ${OUTCOME[tool]}. The hooks of the harness plugin are not running in this session: they are turned off when \`disableAllHooks\` is set in the settings, and the plugin's hooks.json must be loaded with it.`,
  )
}

/** The graph in `file`, or a refusal that says it cannot be read. */
function readFor(file, label, repo, tool) {
  try {
    return readGraph(file)
  } catch (error) {
    if (!(error instanceof UnreadableGraph)) throw error
    throw new Refusal(`The task graph of ${label} in ${repo} could not be read: ${error.message}, so ${OUTCOME[tool]}. Tell the person; the file is ${file}`)
  }
}

/**
 * The graph a call is about: the one filed under the caller's own task, or,
 * when there is none open, the open graph of the repository that has the
 * caller's issue as one of its tasks. `{ ctx, task, label, file, record }`:
 * `label` names the graph's task, and `record` is `null` when no graph is
 * found.
 */
export function graphFor(caller, tool) {
  const { ctx, task } = placeOf({ cwd: caller.cwd, transcriptPath: caller.transcript_path, agentId: caller.agent_id }, OUTCOME[tool])
  const label = taskLabel({ task: task.key, issue: task.issue, branch: task.branch })
  const file = graphPath(harnessHome(), ctx.name, task.key)
  const record = readFor(file, label, ctx.name, tool)
  if (record && !record.closed) return { ctx, task, label, file, record }
  if (task.issue !== null) {
    for (const found of graphsOf(harnessHome(), ctx.name)) {
      if (found.record && !found.record.closed && found.record.nodes.some((node) => node.issue === task.issue)) return { ctx, task, label: graphLabel(found.record), file: found.file, record: found.record }
    }
  }
  return { ctx, task, label, file, record }
}

function declareFor(caller, args) {
  const { ctx, task } = placeOf({ cwd: caller.cwd, transcriptPath: caller.transcript_path, agentId: caller.agent_id }, OUTCOME.declare)
  const label = taskLabel({ task: task.key, issue: task.issue, branch: task.branch })
  const file = graphPath(harnessHome(), ctx.name, task.key)
  readFor(file, label, ctx.name, 'declare')
  let result
  try {
    result = declareGraph(file, { ctx, task }, checkNodes(args.nodes), caller)
  } catch (error) {
    if (error instanceof RefusedGraph) throw new Refusal(`${error.message} Nothing was declared.`)
    throw error
  }
  const { record, outcome } = result
  if (outcome === 'same') return { text: `The task graph of ${label} in ${ctx.name} is already this one: nothing changed.`, isError: false }
  const view = graphView(record)
  const start = view.startable.length ? `${view.startable.length} can start now: ${listed(view.startable.map(({ node }) => nodeLabel(node)))}.` : 'None can start now.'
  return { text: `Task graph ${outcome === 'redeclared' ? 'declared again' : 'declared'} for ${label} in ${ctx.name}: ${record.nodes.length === 1 ? '1 task' : `${record.nodes.length} tasks`}. ${start} Ask what can start at any time with the show tool.`, isError: false }
}

function showFor(caller) {
  const { ctx, label, record } = graphFor(caller, 'show')
  if (!record) return { text: `No task graph is declared for ${label} in ${ctx.name}. An orchestrator declares one with the ${DECLARE_TOOL} tool.`, isError: false }
  return { text: renderGraph(record, graphView(record)), isError: false }
}

const CARRY_OUT = { declare: declareFor, show: showFor }

/** Carry out one call of a graph tool: `{ text, isError }`. */
export function callGraphTool(tool, args, meta) {
  // The ticket is taken first, so it is used up whatever becomes of the call.
  const ticket = takeTicket(harnessHome(), meta['claudecode/toolUseId'])
  try {
    const checked = checkArguments(tool, args)
    const id = meta['claudecode/toolUseId']
    return CARRY_OUT[tool]({ ...callerOf(tool, ticket), tool_use_id: typeof id === 'string' && id ? id : null }, checked)
  } catch (error) {
    if (error instanceof Refusal || error instanceof NoPlace) return { text: error.message, isError: true }
    throw error
  }
}
