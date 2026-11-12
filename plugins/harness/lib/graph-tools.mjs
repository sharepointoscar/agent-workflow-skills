/**
 * The tools of the graph server: what an orchestrator calls to declare the
 * shape of a body of work and to ask what can start.
 *
 * Which task a call is for, and which agent made it, is never an argument:
 * the ticket the graph hook left for the call says so, from what Claude Code
 * told the hook (`state-tickets.mjs`). An argument could be got wrong, or
 * made up.
 */

import { ChangedGraph, DECLARE_TOOL, NODES_MAX, PASS_TOOL, REOPEN_TOOL, RefusedGraph, START_TOOL, TITLE_MAX, TOOL_PREFIX, UnreadableGraph, changeGraph, checkNodes, declareGraph, graphLabel, graphPath, graphView, graphsOf, lastRun, listed, nodeIn, nodeLabel, readGraph, renderGraph, short, standingPass, stampOf } from './graph.mjs'
import { DECLARED_IS_DATA, FILES_MAX, SHOW_TOOL as CHECK_SHOW_TOOL, DECLARE_TOOL as CHECK_DECLARE_TOOL, UnreadableCheck, checkPath, inFiles, quoted, readCheck } from './check.mjs'
import { evaluate } from './check-state.mjs'
import { LABELS, LABEL_NAMES, requiredBy } from './graph-labels.mjs'
import { checkoutOf, liveState, liveView } from './graph-state.mjs'
import { harnessHome } from './home.mjs'
import { NoPlace, placeOf } from './state-place.mjs'
import { oneLine, taskLabel } from './state.mjs'
import { takeTicket } from './state-tickets.mjs'

const text = (description) => ({ type: 'string', description })
const issue = (description) => ({ type: 'integer', minimum: 1, description })

/** How long the feedback of a failed run may be. */
export const FEEDBACK_MAX = 500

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
  {
    name: 'start',
    description: 'Start a task of the task graph: it is running from now. A task starts once every task it depends on has passed. A task that failed starts again, with the feedback it failed with. A task that passed does not run again unless a person reopens it.',
    inputSchema: { type: 'object', properties: { node: issue('The issue number of the task to start, as the graph names it.') }, required: ['node'], additionalProperties: false },
  },
  {
    name: 'fail',
    description: 'Record that a running task of the task graph failed, with the feedback it runs again with. Only a failed task runs again: the tasks that passed keep the commit they passed on and are not rerun.',
    inputSchema: {
      type: 'object',
      properties: {
        node: issue('The issue number of the task that failed, as the graph names it.'),
        feedback: text(`What the task is to do differently when it runs again: what failed and why, on one line of at most ${FEEDBACK_MAX} characters.`),
      },
      required: ['node', 'feedback'],
      additionalProperties: false,
    },
  },
  {
    name: 'pass',
    description: 'Record that a running task of the task graph passed. It passes only when the check of its issue (the check tools) is verified, on the commit its branch is at with a clean tree, its diff stays inside the files the task owns, and every check its label requires is met; the commit it was verified on is recorded. Nothing an agent says makes a task pass. From then on its files are frozen.',
    inputSchema: { type: 'object', properties: { node: issue('The issue number of the task that passed, as the graph names it.') }, required: ['node'], additionalProperties: false },
  },
]

/** What a call that did nothing says it did not do, by tool. */
export const OUTCOME = { declare: 'nothing was declared', show: 'there is nothing to show', start: 'nothing was started', fail: 'nothing was recorded', pass: 'nothing was recorded' }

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
  return { text: renderGraph(record, liveView(record)), isError: false }
}

/** The graph a call that changes it is about. Throws `Refusal` when there is none. */
function openGraph(caller, tool) {
  const where = graphFor(caller, tool)
  if (!where.record) throw new Refusal(`No task graph is declared for ${where.label} in ${where.ctx.name}, so ${OUTCOME[tool]}. An orchestrator declares one with the ${DECLARE_TOOL} tool.`)
  return where
}

/** The node of the graph `where` a call names in `node`. Throws `Refusal` when it names none. */
function nodeFor(where, value, tool) {
  if (!Number.isInteger(value) || value < 1) throw new Refusal(`\`node\` is the issue number of a task of the graph, such as 13, and this is ${typeOf(value)}. ${sentence(OUTCOME[tool])}.`)
  const node = nodeIn(where.record, value)
  if (!node) throw new Refusal(`#${value} is not a task of the task graph of ${where.label} in ${where.ctx.name}, so ${OUTCOME[tool]}. Its tasks are ${listed(where.record.nodes.map((each) => `#${each.issue}`))}.`)
  return node
}

/** Make the change `apply` to the graph `where` was read from, as long as nobody changed it since. */
function write(where, tool, apply) {
  try {
    return changeGraph(where.file, where.record.revision ?? 0, apply)
  } catch (error) {
    if (error instanceof ChangedGraph) throw new Refusal(`The task graph of ${where.label} changed while this call was being checked, so ${OUTCOME[tool]}. Call it again.`)
    if (error instanceof UnreadableGraph) throw new Refusal(`The task graph of ${where.label} in ${where.ctx.name} could not be read: ${error.message}, so ${OUTCOME[tool]}. Tell the person; the file is ${where.file}`)
    throw error
  }
}

const has = (count) => (count === 1 ? 'has' : 'have')

/** What can start now, in one sentence, or nothing. */
function startable(record) {
  const view = liveView(record)
  return view.startable.length ? ` Can start now: ${listed(view.startable.map(({ node }) => nodeLabel(node)))}.` : ''
}

function startFor(caller, args) {
  const where = openGraph(caller, 'start')
  const node = nodeFor(where, args.node, 'start')
  const name = nodeLabel(node)
  const at = liveView(where.record).nodes.find((each) => each.node.issue === node.issue)
  const refuse = (why) => {
    throw new Refusal(`${name} ${why}. Nothing was started. ${DECLARED_IS_DATA}`)
  }
  if (at.state === 'running') refuse(`is running already, since ${lastRun(node).started.at}`)
  if (at.state === 'passed') refuse(`passed on commit ${short(standingPass(node).commit)}, so it does not run again: a passed task is frozen, and only a person reopens it, with the ${REOPEN_TOOL} tool, which is held for their approval`)
  if (at.waitingFor.length) refuse(`cannot start: it waits for ${listed(at.waitingFor.map((issue) => nodeLabel(nodeIn(where.record, issue))))}, which ${has(at.waitingFor.length)} not passed`)
  const feedback = at.state === 'failed' ? lastRun(node).failed.feedback : null
  write(where, 'start', (record, now) => {
    nodeIn(record, node.issue).runs.push({ started: stampOf(caller, now), feedback, failed: null, passes: [], reviews: [], reopened: null })
  })
  const again = feedback ? ` It runs again, with the feedback it failed with: ${quoted(feedback)}.` : ''
  return { text: `${name} is running.${again} When the check of issue #${node.issue} is verified, record its pass with the ${PASS_TOOL} tool. ${DECLARED_IS_DATA}`, isError: false }
}

function failFor(caller, args) {
  const where = openGraph(caller, 'fail')
  const node = nodeFor(where, args.node, 'fail')
  const name = nodeLabel(node)
  const feedback = typeof args.feedback === 'string' ? oneLine(args.feedback) : ''
  if (!feedback) throw new Refusal(`\`feedback\` is what the task is to do differently when it runs again, on one line, and this is ${typeof args.feedback === 'string' ? 'empty' : typeOf(args.feedback)}. Nothing was recorded.`)
  if (feedback.length > FEEDBACK_MAX) throw new Refusal(`\`feedback\` is ${feedback.length} characters, and at most ${FEEDBACK_MAX} are kept. Nothing was recorded.`)
  const refuse = (why) => {
    throw new Refusal(`${name} ${why}. Nothing was recorded. ${DECLARED_IS_DATA}`)
  }
  const state = liveState(node)
  if (state === 'waiting') refuse(`has not started, so it cannot fail: only a running task fails`)
  if (state === 'passed') refuse(`passed on commit ${short(standingPass(node).commit)}, so it cannot fail: only a person reopens it, with the ${REOPEN_TOOL} tool, which is held for their approval`)
  if (state === 'failed') refuse(`failed already, at ${lastRun(node).failed.at}: start it again with the ${START_TOOL} tool`)
  const next = write(where, 'fail', (record, now) => {
    lastRun(nodeIn(record, node.issue)).failed = { ...stampOf(caller, now), feedback }
    return startable(record)
  })
  return { text: `${name} failed. It runs again when it is started with the ${START_TOOL} tool, with the feedback ${quoted(feedback)}; the tasks that passed keep the commit they passed on.${next} ${DECLARED_IS_DATA}`, isError: false }
}

/**
 * What the check of the issue of `node` (#14) proves now: `{ check,
 * evaluation }`, read against the checkout of the branch it was declared
 * on. Calls `refuse` with why it proves nothing.
 */
function proofOf(where, node, refuse) {
  const issue = `issue #${node.issue}`
  let check
  try {
    check = readCheck(checkPath(harnessHome(), where.ctx.name, String(node.issue)))
  } catch (error) {
    if (!(error instanceof UnreadableCheck)) throw error
    refuse(`the check of ${issue} could not be read: ${error.message}`)
  }
  if (!check) refuse(`no check is declared for ${issue}. Its builder declares one with the ${CHECK_DECLARE_TOOL} tool, in the checkout of its branch, and a person agrees to it`)
  const checkout = check.branch ? checkoutOf(where.ctx.root, check.branch) : null
  if (!checkout) refuse(`the check of ${issue} was declared on the branch ${quoted(check.branch ?? 'none')}, and no checkout of the repository has that branch checked out, so its work cannot be read`)
  const evaluation = evaluate(check, { root: checkout })
  if (evaluation.state !== 'verified') refuse(`the check of ${issue} is ${evaluation.state}, not verified. The ${CHECK_SHOW_TOOL} tool, called in the checkout of its branch, says what is missing`)
  const outside = evaluation.scope.changed.filter((file) => !inFiles(node.files, file))
  if (outside.length) refuse(`the diff of its check touches ${outside.length === 1 ? 'a file' : `${outside.length} files`} the task does not own: ${outside.slice(0, 10).map(quoted).join(', ')}. The files it owns are ${node.files.map(quoted).join(', ')}`)
  return { check, evaluation }
}

function passFor(caller, args) {
  const where = openGraph(caller, 'pass')
  const node = nodeFor(where, args.node, 'pass')
  const name = nodeLabel(node)
  const state = liveState(node)
  const refuse = (why) => {
    throw new Refusal(`${name} cannot pass: ${why}. Nothing was recorded. ${DECLARED_IS_DATA}`)
  }
  if (state === 'waiting') throw new Refusal(`${name} has not started, so it cannot pass: start it with the ${START_TOOL} tool, and record its pass once the check of issue #${node.issue} is verified. Nothing was recorded. ${DECLARED_IS_DATA}`)
  if (state === 'failed') throw new Refusal(`${name} failed, so it cannot pass: start it again with the ${START_TOOL} tool, with the feedback it failed with. Nothing was recorded. ${DECLARED_IS_DATA}`)
  if (state === 'passed') {
    const pass = standingPass(node)
    return { text: `${name} passed already, on commit ${short(pass.commit)} (${pass.at}): nothing changed. ${DECLARED_IS_DATA}`, isError: false }
  }
  const { check, evaluation } = proofOf(where, node, refuse)
  const answer = write(where, 'pass', (record, now) => {
    const run = lastRun(nodeIn(record, node.issue))
    run.passes.push({ ...stampOf(caller, now), commit: evaluation.head, clean: evaluation.clean, branch: check.branch, check_digest: check.digest, label: node.label, checks: requiredBy(node.label) })
    return startable(record)
  })
  return { text: `${name} passed on commit ${short(evaluation.head)}: the check of issue #${node.issue} is verified there, with a clean tree. Its files are frozen from now: an edit to them is refused, and only a person reopens it.${answer} ${DECLARED_IS_DATA}`, isError: false }
}

const CARRY_OUT = { declare: declareFor, show: showFor, start: startFor, fail: failFor, pass: passFor }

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
