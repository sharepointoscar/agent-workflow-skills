/**
 * The tools of the graph server: what an orchestrator calls to declare the
 * shape of a body of work and to ask what can start.
 *
 * Which task a call is for, and which agent made it, is never an argument:
 * the ticket the graph hook left for the call says so, from what Claude Code
 * told the hook (`state-tickets.mjs`). An argument could be got wrong, or
 * made up.
 */

import { CLOSE_TOOL, ChangedGraph, DECLARE_TOOL, NEVER_SHARED, NODES_MAX, PASS_TOOL, REOPEN_TOOL, REVIEW_TOOL, RefusedGraph, SHOW_TOOL, START_TOOL, TITLE_MAX, TOOL_PREFIX, UnreadableGraph, afterPass, changeGraph, checkNodes, declareGraph, declaredRevision, graphLabel, graphName, graphPath, graphView, graphsOf, graphsOfRepository, lastRun, listed, nodeIn, nodeLabel, passNumber, readGraph, recordedState, renderGraph, sharedFile, short, standingPass, stampOf } from './graph.mjs'
import { DECLARED_IS_DATA, FILES_MAX, NOTE_MAX, SHOW_TOOL as CHECK_SHOW_TOOL, DECLARE_TOOL as CHECK_DECLARE_TOOL, UnreadableCheck, checkPath, inFiles, quoted, readCheck } from './check.mjs'
import { evaluate, sameAgent } from './check-state.mjs'
import { ownCall } from './check-tools.mjs'
import { CHECKS, LABELS, LABEL_NAMES, asStrict, requiredBy } from './graph-labels.mjs'
import { checkoutSearch, hasPassed, isClosed, liveState, liveView } from './graph-state.mjs'
import { harnessHome, logError, tildify } from './home.mjs'
import { SPLIT_RULE, graphLessonsSaid, lessonsForNaming } from './lesson.mjs'
import { hostUnknown, hostsHolding } from './receipt-place.mjs'
import { HOST_LOOKED_IN, NoPlace, lineText, placeOf } from './state-place.mjs'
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
    description: `Declare the task graph of this body of work: every task, the files each one owns, the label of its change and the tasks it depends on. The graph is kept outside the repository, where only the harness writes it. Declare it before the tasks start. Declared again, it keeps what happened to every task: a task that has started keeps the files it owns and the tasks it depends on. A task is in one open graph of a repository at a time: a task another open graph of the repository has is refused, until a person closes that graph. A repository is one repository in any letter case, and a HARNESS-TASK line that names no host means the one on the host that has its owner and name; when more than one host has them, the line must name the host. The body of work is the one your branch, or the HARNESS-TASK line that opens your prompt or brief, names.`,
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
    name: 'label',
    description: `Label the change a task of the task graph makes. The label decides which checks the task must show before it passes, by a table in the plugin written before any run: ${LABELS_TOLD}. A label is only made stricter, and a task that passed keeps the label it passed with.`,
    inputSchema: {
      type: 'object',
      properties: {
        node: issue('The issue number of the task, as the graph names it.'),
        label: { type: 'string', enum: LABEL_NAMES, description: 'The label of the change the task makes.' },
      },
      required: ['node', 'label'],
      additionalProperties: false,
    },
  },
  {
    name: 'review',
    description: 'Record a second opinion on a running task of the task graph: run something against its work, then record what that showed. The agent that records it must have neither built the work nor verified the check of its issue. It is recorded on the commit the task’s branch is at, with a clean tree, and counts on that commit only.',
    inputSchema: {
      type: 'object',
      properties: {
        node: issue('The issue number of the task, as the graph names it.'),
        result: { type: 'string', enum: ['pass', 'fail'], description: 'What the second opinion found.' },
        evidence: text('The id of the tool call in your own transcript that showed the result: a command you ran against the work.'),
        note: text(`What was looked at, on one line of at most ${NOTE_MAX} characters.`),
      },
      required: ['node', 'result', 'evidence'],
      additionalProperties: false,
    },
  },
  {
    name: 'pass',
    description: 'Record that a running task of the task graph passed. It passes only when the check of its issue (the check tools) is verified, on the commit its branch is at with a clean tree, its diff stays inside the files the task owns, and every check its label requires is met; the commit it was verified on is recorded. Nothing an agent says makes a task pass. From then on its files are frozen.',
    inputSchema: { type: 'object', properties: { node: issue('The issue number of the task that passed, as the graph names it.') }, required: ['node'], additionalProperties: false },
  },
  {
    name: 'reopen',
    description: 'Ask a person to reopen a task of the task graph that passed, so that it runs again. The call names the task, the reason, the commit it passed on, the number of that pass, and the graph it is in, by the body of work it is filed under and the revision it was declared at, and is held for their approval at the prompt. The reopen counts only once the transcript shows a person approved that one call, for that task, that reason and that pass, in that graph as declared then: its files are then no longer frozen, and it starts again, with the reason given. The pass it had is kept.',
    inputSchema: {
      type: 'object',
      properties: {
        node: issue('The issue number of the task to reopen, as the graph names it.'),
        reason: text(`What the task is to do differently when it runs again, on one line of at most ${FEEDBACK_MAX} characters. The person reads it before they approve.`),
        commit: text('The commit of the pass to reopen: the one the task passed on, in full, as the show tool names it. The person reads it before they approve, and the reopen counts for that pass alone.'),
        pass: { type: 'integer', minimum: 1, description: 'The number of the pass to reopen, as the show tool names it ("as pass 2"): the task’s passes are counted over all its runs, from 1. The person reads it before they approve, and the reopen counts for that pass alone, so once the task passes again, on the same commit or another, only another approval reopens it.' },
        graph: text('The body of work the task graph is filed under, as the first line of the show tool names it: <repository>#<issue>, such as github.com/acme/shop#6, or <repository>@<task> for work with no issue. The person reads it before they approve, and the reopen counts in that graph alone.'),
        revision: { type: 'integer', minimum: 1, description: 'The revision the task graph was declared at, as the first line of the show tool names it ("at revision 3"). The person reads it before they approve, and the reopen counts in the graph as declared then alone: once the graph is declared again, and in a later graph of the same body of work, only another approval reopens the task.' },
      },
      required: ['node', 'reason', 'commit', 'pass', 'graph', 'revision'],
      additionalProperties: false,
    },
  },
  {
    name: 'close',
    description: 'Ask a person to close the task graph of this body of work, once the work is done. The call names the body of work the graph is filed under and the revision it was declared at, and is held for their approval at the prompt. The close counts only once the transcript shows a person approved that one call, for that graph as declared then: its tasks then refuse no edit, and a new graph can be declared for the task. What the graph recorded is kept.',
    inputSchema: {
      type: 'object',
      properties: {
        graph: text('The body of work the task graph is filed under, as the first line of the show tool names it: <repository>#<issue>, such as github.com/acme/shop#6, or <repository>@<task> for work with no issue. The person reads it before they approve, and the close counts for that graph alone.'),
        revision: { type: 'integer', minimum: 1, description: 'The revision the task graph was declared at, as the first line of the show tool names it ("at revision 3"). The person reads it before they approve, and the close counts for the graph as declared then alone: a graph declared again, or a later graph of the same body of work, has a revision of its own.' },
      },
      required: ['graph', 'revision'],
      additionalProperties: false,
    },
  },
]

/** What a call that did nothing says it did not do, by tool. */
export const OUTCOME = { declare: 'nothing was declared', show: 'there is nothing to show', start: 'nothing was started', fail: 'nothing was recorded', label: 'nothing was recorded', review: 'nothing was recorded', pass: 'nothing was recorded', reopen: 'nothing was reopened', close: 'nothing was closed' }

/** What a second opinion can find. */
const REVIEW_RESULTS = ['pass', 'fail']
/** How much of the command that showed a second opinion is kept. */
const EVIDENCE_SHOWN = 160

const sentence = (words) => words.charAt(0).toUpperCase() + words.slice(1)
const typeOf = (value) => (value === undefined ? 'missing' : value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'an object' : typeof value === 'string' ? 'text' : `a ${typeof value}`)
const named = (words) => (words.length > 80 ? `${words.slice(0, 79)}…` : words)
/** An argument as a refusal names it: text quoted on one line, anything else by its type. */
const given = (value) => (typeof value === 'string' ? quoted(named(oneLine(value))) : typeOf(value))

/** A call the tool refuses: the text says why and what to send instead. */
export class Refusal extends Error {}

/**
 * What a refusal by the gate `{ label, check }` or the rule `{ rule }` of the
 * task graph adds for the lessons that point at it, as a sentence, or `''`:
 * the agent reads which failure the graph is there to stop (#15). Naming a
 * lesson never stops a refusal: whatever goes wrong here, the sentence is
 * left out, the reason goes to the error log, and the refusal stands.
 */
function lessonsSaid(artifact) {
  try {
    const said = graphLessonsSaid(lessonsForNaming(), artifact)
    return said ? ` ${said.charAt(0).toUpperCase()}${said.slice(1)}.` : ''
  } catch (error) {
    logError('graph', error, { note: 'a refusal was made without naming its lessons' })
    return ''
  }
}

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
 * caller's issue as one of its tasks. `{ ctx, task, label, file, record,
 * closed }`: `label` names the graph's task, `record` is `null` when no open
 * graph is found, and `closed` is the close of the caller's own graph when a
 * person closed it.
 */
export function graphFor(caller, tool) {
  const { ctx, task } = placeOf({ cwd: caller.cwd, transcriptPath: caller.transcript_path, agentId: caller.agent_id }, OUTCOME[tool])
  const label = taskLabel({ task: task.key, issue: task.issue, branch: task.branch })
  const file = graphPath(harnessHome(), ctx.name, task.key)
  const record = readFor(file, label, ctx.name, tool)
  const closed = record && isClosed(record) ? record.closed : null
  if (record && !closed) return { ctx, task, label, file, record, closed }
  if (task.issue !== null) {
    for (const found of graphsOf(harnessHome(), ctx.name)) {
      if (found.record && found.record.nodes.some((node) => node.issue === task.issue) && !isClosed(found.record)) return { ctx, task, label: graphLabel(found.record), file: found.file, record: found.record, closed: null }
    }
  }
  return { ctx, task, label, file, record: null, closed }
}

/**
 * The first open graph of the repository of `ctx`, besides the one in
 * `file`, that has a task of `nodes`: `{ record, held }`, where `held` are
 * its nodes of those tasks, or `null`. A task is in one open graph of a
 * repository at a time, so a task that passed in one is not run again by
 * declaring it into another. The repository is one however it is spelled,
 * in any letter case and with or without its host (`graphsOfRepository()`).
 * Every task of the declaration is looked for, those the graph in `file` has
 * already included: two open graphs that share a task, as an older file can
 * leave them, are each refused it until a person closes the other. A graph
 * file that cannot be read is passed over, as `startFor()` passes it over.
 */
function heldElsewhere(ctx, file, nodes) {
  const asked = new Set(nodes.map((node) => node.issue))
  for (const found of graphsOfRepository(harnessHome(), ctx)) {
    if (!found.record || found.file === file) continue
    const held = found.record.nodes.filter((node) => asked.has(node.issue))
    if (held.length && !isClosed(found.record)) return { record: found.record, held }
  }
  return null
}

/**
 * The refusal of a declaration by a `HARNESS-TASK` line that names no host,
 * for a repository whose owner and name the harness home files under more
 * than one host, `hosts`: which repository the line means cannot be told, so
 * nothing is declared until the line names the host (Bear, 2026-11-14).
 * `place` is where the line was filed (`placeOf()`).
 */
function hostToName(place, hosts) {
  const { ctx, line } = place
  const forms = hosts.map((host) => quoted(line ? lineText({ ...line, host }) : `HARNESS-TASK ${host}/${ctx.remote}`))
  const either = forms.length < 2 ? forms.join('') : `${forms.slice(0, -1).join(', ')} or ${forms.at(-1)}`
  return new Refusal(`The HARNESS-TASK line names ${ctx.remote} with no host, and the harness home files ${ctx.remote} under ${hosts.length} hosts, ${listed(hosts)}, so which repository it means cannot be told. A line that names no host is the repository on the host that has the same owner and name, so this line must name the host: ${either}. Nothing was declared.`)
}

function declareFor(caller, args) {
  const place = placeOf({ cwd: caller.cwd, transcriptPath: caller.transcript_path, agentId: caller.agent_id }, OUTCOME.declare)
  const { ctx, task } = place
  const hosts = hostUnknown(ctx) ? hostsHolding(harnessHome(), HOST_LOOKED_IN, ctx.remote).map((held) => held.host) : []
  if (hosts.length > 1) throw hostToName(place, hosts)
  const label = taskLabel({ task: task.key, issue: task.issue, branch: task.branch })
  const file = graphPath(harnessHome(), ctx.name, task.key)
  const existing = readFor(file, label, ctx.name, 'declare')
  // A graph a person closed is kept beside the new one; a close no person approved leaves it open (`declareGraph()`).
  const closedBy = existing && isClosed(existing) ? existing.closed.tool_use_id : null
  let result
  try {
    const nodes = checkNodes(args.nodes)
    const other = heldElsewhere(ctx, file, nodes)
    if (other) {
      const name = quoted(graphName(other.record))
      throw new Refusal(`${listed(other.held.map(nodeLabel))} ${other.held.length === 1 ? 'is a task' : 'are tasks'} of the task graph of ${graphLabel(other.record)} in ${ctx.name}, filed under ${name}, which is open. A task is in one open graph of a repository at a time, so a task that passed in one is not run again by declaring it into another. A person closes the graph filed under ${name} first, with the ${CLOSE_TOOL} tool, which is held for their approval. Nothing was declared. ${DECLARED_IS_DATA}`)
    }
    result = declareGraph(file, { ctx, task, closedBy }, nodes, caller)
  } catch (error) {
    if (error instanceof RefusedGraph) throw new Refusal(`${error.message}${error.message.includes(NEVER_SHARED) ? lessonsSaid({ rule: SPLIT_RULE }) : ''} Nothing was declared.`)
    throw error
  }
  const { record, outcome } = result
  if (outcome === 'same') return { text: `The task graph of ${label} in ${ctx.name} is already this one: nothing changed.`, isError: false }
  const view = graphView(record)
  const start = view.startable.length ? `${view.startable.length} can start now: ${listed(view.startable.map(({ node }) => nodeLabel(node)))}.` : 'None can start now.'
  return { text: `Task graph ${outcome === 'redeclared' ? 'declared again' : 'declared'} for ${label} in ${ctx.name}: ${record.nodes.length === 1 ? '1 task' : `${record.nodes.length} tasks`}. ${start} Ask what can start at any time with the show tool.`, isError: false }
}

function showFor(caller) {
  const { ctx, label, record, closed } = graphFor(caller, 'show')
  const before = closed ? ` The one declared before was closed by a person, at ${closed.at}; it is kept in the file.` : ''
  if (!record) return { text: `No task graph is declared for ${label} in ${ctx.name}.${before} An orchestrator declares one with the ${DECLARE_TOOL} tool.`, isError: false }
  return { text: renderGraph(record, liveView(record, ctx.root)), isError: false }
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

/**
 * What can start now, in one sentence, or nothing. It asks git, so it is
 * worked out after a change is written and its lock let go, never under it.
 */
function startable(record, root) {
  const view = liveView(record, root)
  return view.startable.length ? ` Can start now: ${listed(view.startable.map(({ node }) => nodeLabel(node)))}.` : ''
}

function startFor(caller, args) {
  const where = openGraph(caller, 'start')
  const node = nodeFor(where, args.node, 'start')
  const name = nodeLabel(node)
  const at = liveView(where.record, where.ctx.root).nodes.find((each) => each.node.issue === node.issue)
  const refuse = (why, artifact = null) => {
    throw new Refusal(`${name} ${why}.${artifact ? lessonsSaid(artifact) : ''} Nothing was started. ${DECLARED_IS_DATA}`)
  }
  if (at.state === 'running') refuse(`is running already, since ${lastRun(node).started.at}`)
  if (at.state === 'needs_review') refuse(`needs review: ${afterPass(standingPass(node), at)}. It does not run again: its check reruns on the commit it is at now, then its pass is recorded again with the ${PASS_TOOL} tool. Only a person reopens it, with the ${REOPEN_TOOL} tool`)
  if (at.state === 'passed') refuse(`passed on commit ${short(standingPass(node).commit)}, so it does not run again: a passed task is frozen, and only a person reopens it, with the ${REOPEN_TOOL} tool, which is held for their approval`)
  if (at.waitingFor.length) refuse(`cannot start: it waits for ${listed(at.waitingFor.map((issue) => nodeLabel(nodeIn(where.record, issue))))}, which ${has(at.waitingFor.length)} not passed`)
  // Within a graph no two tasks own the same file (`checkNodes()`); across the graphs of a repository, no two run on one.
  for (const { file, record } of graphsOf(harnessHome(), where.ctx.name)) {
    if (!record || file === where.file || isClosed(record)) continue
    for (const other of record.nodes) {
      if (recordedState(other) !== 'running') continue
      const shared = sharedFile(node.files, other.files)
      if (shared) refuse(`cannot start: ${quoted(shared[0])} of #${node.issue} and ${quoted(shared[1])} of ${nodeLabel(other)} of the task graph of ${graphLabel(record)} can match the same file, and #${other.issue} is running. ${NEVER_SHARED}. It starts once #${other.issue} has passed or failed`, { rule: SPLIT_RULE })
    }
  }
  // A failed task runs again with the feedback it failed with, and a reopened one with the reason a person approved.
  const feedback = at.state === 'failed' ? lastRun(node).failed.feedback : at.state === 'reopened' ? at.reopen.reason : null
  write(where, 'start', (record, now) => {
    nodeIn(record, node.issue).runs.push({ started: stampOf(caller, now), feedback, after: at.state === 'reopened' ? { reopen: at.reopen.tool_use_id } : null, failed: null, passes: [], reviews: [], reopens: [] })
  })
  const again = !feedback ? '' : at.state === 'reopened' ? ` It runs again, with the reason it was reopened: ${quoted(feedback)}.` : ` It runs again, with the feedback it failed with: ${quoted(feedback)}.`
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
  const state = liveState(where.record, node, where.ctx.root)
  if (state === 'waiting') refuse(`has not started, so it cannot fail: only a running task fails`)
  if (hasPassed(state)) refuse(`passed on commit ${short(standingPass(node).commit)}, so it cannot fail: only a person reopens it, with the ${REOPEN_TOOL} tool, which is held for their approval`)
  if (state === 'failed') refuse(`failed already, at ${lastRun(node).failed.at}: start it again with the ${START_TOOL} tool`)
  if (state === 'reopened') refuse(`is reopened and has not started again, so it cannot fail: start it with the ${START_TOOL} tool`)
  const written = write(where, 'fail', (record, now) => {
    lastRun(nodeIn(record, node.issue)).failed = { ...stampOf(caller, now), feedback }
    return record
  })
  const next = startable(written, where.ctx.root)
  return { text: `${name} failed. It runs again when it is started with the ${START_TOOL} tool, with the feedback ${quoted(feedback)}; the tasks that passed keep the commit they passed on.${next} ${DECLARED_IS_DATA}`, isError: false }
}

/**
 * What the check of the issue of `node` (#14) proves now: `{ check,
 * evaluation }`, read against the checkout of the branch it was declared
 * on. Calls `refuse` with why it proves nothing, and with the gate of its
 * label that refuses it when that is the gate for a verified check.
 */
function proofOf(where, node, refuse, transcriptPath = null) {
  const issue = `issue #${node.issue}`
  const { check, evaluation } = workOf(where, node, refuse, transcriptPath)
  if (evaluation.state !== 'verified') refuse(`the check of ${issue} is ${evaluation.state}, not verified. The ${CHECK_SHOW_TOOL} tool, called in the checkout of its branch, says what is missing`, { label: node.label, check: 'verified' })
  const outside = evaluation.scope.changed.filter((file) => !inFiles(node.files, file))
  if (outside.length) refuse(`the diff of its check touches ${outside.length === 1 ? 'a file' : `${outside.length} files`} the task does not own: ${outside.slice(0, 10).map(quoted).join(', ')}. The files it owns are ${node.files.map(quoted).join(', ')}`)
  return { check, evaluation }
}

/**
 * The check of the issue of `node` (#14) and where it stands now, read
 * against the checkout filed under its task, or else one filed under no
 * other task with the branch it was declared on checked out
 * (`checkoutSearch()`), with the transcript
 * `transcriptPath` read besides the ones it names: `{ check, evaluation }`.
 * Calls `refuse` when there is no check or no such checkout, and when none
 * is filed under its task while the record of a checkout of the repository
 * cannot be read (`checkoutSearch()`): that one may be the task's, so no
 * checkout is taken for its work by its branch.
 */
function workOf(where, node, refuse, transcriptPath = null) {
  const issue = `issue #${node.issue}`
  let check
  try {
    check = readCheck(checkPath(harnessHome(), where.ctx.name, String(node.issue)))
  } catch (error) {
    if (!(error instanceof UnreadableCheck)) throw error
    refuse(`the check of ${issue} could not be read: ${error.message}`)
  }
  if (!check) refuse(`no check is declared for ${issue}. Its builder declares one with the ${CHECK_DECLARE_TOOL} tool, in the checkout of its branch, and a person agrees to it`)
  const found = check.branch ? checkoutSearch(where.ctx.root, check.branch) : null
  if (found?.unreadable) refuse(unreadableWork(issue, check.branch, found.unreadable, where.ctx.name))
  const checkout = found?.path ?? null
  if (!checkout) refuse(`the check of ${issue} was declared on the branch ${quoted(check.branch ?? 'none')}, and no checkout of the repository is filed under its task or has that branch checked out, so its work cannot be read`)
  return { check, evaluation: evaluate(check, { root: checkout, transcriptPath }) }
}

/** Why the work of `issue`, whose check was declared on `branch`, cannot be read while the record of the checkout `unreadable` (`checkoutSearch()`) in `repo` cannot. */
function unreadableWork(issue, branch, { file, why, root }, repo) {
  return `the record of which task the checkout ${tildify(root)} in ${repo} is filed under cannot be read: ${why}. It is ${tildify(file)}, where no agent may write. That checkout may be the one filed under ${issue}, so the harness does not take a checkout of the branch ${quoted(branch)} for its work instead, and the work of ${issue} cannot be read until a person puts the file right or removes it from their own terminal. Do not change, move or remove the file: tell the person`
}

/**
 * Whether `node` shows every check its label requires besides a verified
 * check, on the commit `head`: calls `refuse` with the first it does not, and
 * with the gate of its label that refuses it. `check` is the check of its
 * issue, and `builders` the agents that built its work.
 */
function requiredChecks(node, { head, check, builders }, refuse) {
  if (!requiredBy(node.label).includes('second-opinion')) return
  const needs = `its label ${node.label} requires second-opinion, ${CHECKS['second-opinion']}`
  const gate = { label: node.label, check: 'second-opinion' }
  const review = lastRun(node).reviews.at(-1) ?? null
  if (!review) refuse(`${needs}, and none is recorded on commit ${short(head)}. An agent that neither built nor verified the work records one with the ${REVIEW_TOOL} tool`, gate)
  if (review.commit !== head) refuse(`${needs}, and the one recorded is on commit ${short(review.commit)}, while the work is now at ${short(head)}. A second opinion counts only on the commit it was given on`, gate)
  if (review.result !== 'pass') refuse(`${needs}, and the second opinion recorded on commit ${short(head)} is a ${review.result}`, gate)
  if (builders.some((builder) => sameAgent(builder, review))) refuse(`${needs}, and the agent that gave the one recorded built the work too`, gate)
  if (check.verifications.some((verification) => sameAgent(verification, review))) refuse(`${needs}, and the agent that gave the one recorded verified the check of issue #${node.issue} too`, gate)
}

function labelFor(caller, args) {
  const where = openGraph(caller, 'label')
  const node = nodeFor(where, args.node, 'label')
  const name = nodeLabel(node)
  const label = args.label
  if (typeof label !== 'string' || !requiredBy(label)) throw new Refusal(`${quoted(typeof label === 'string' ? oneLine(label).slice(0, 40) : typeOf(label))} is not a label the harness knows. The labels are ${listed(LABEL_NAMES)}. Nothing was recorded.`)
  const refuse = (why) => {
    throw new Refusal(`${name} ${why}. Nothing was recorded. ${DECLARED_IS_DATA}`)
  }
  if (hasPassed(liveState(where.record, node, where.ctx.root))) refuse(`passed on commit ${short(standingPass(node).commit)}, so its label stays as it passed`)
  if (label === node.label) return { text: `${name} is labelled ${label} already: nothing changed. ${DECLARED_IS_DATA}`, isError: false }
  if (!asStrict(node.label, label)) refuse(`is labelled ${node.label}, which requires ${listed(requiredBy(node.label))}, and ${label} requires ${listed(requiredBy(label))}: a label is only made stricter`)
  write(where, 'label', (record, now) => {
    const changed = nodeIn(record, node.issue)
    changed.label = label
    changed.labels = [...(changed.labels ?? []), { label, ...stampOf(caller, now) }]
  })
  return { text: `${name} is labelled ${label}: it passes only once it shows ${listed(requiredBy(label))}. ${DECLARED_IS_DATA}`, isError: false }
}

function reviewFor(caller, args) {
  const where = openGraph(caller, 'review')
  const node = nodeFor(where, args.node, 'review')
  const name = nodeLabel(node)
  const nothing = 'Nothing was recorded.'
  if (!REVIEW_RESULTS.includes(args.result)) throw new Refusal(`\`result\` is pass or fail, and ${quoted(typeof args.result === 'string' ? named(oneLine(args.result)) : typeOf(args.result))} is neither. ${nothing}`)
  if (typeof args.evidence !== 'string') throw new Refusal(`\`evidence\` is the id of the tool call in your own transcript that showed the result. ${nothing}`)
  const note = typeof args.note === 'string' ? oneLine(args.note) : null
  if (Object.hasOwn(args, 'note') && typeof args.note !== 'string') throw new Refusal(`\`note\` is text. ${nothing}`)
  if (note !== null && note.length > NOTE_MAX) throw new Refusal(`\`note\` is ${note.length} characters, and at most ${NOTE_MAX} are kept. ${nothing}`)
  const refuse = (why) => {
    throw new Refusal(`The second opinion on ${name} is refused: ${why}. ${nothing} ${DECLARED_IS_DATA}`)
  }
  const state = liveState(where.record, node, where.ctx.root)
  if (state === 'waiting') refuse('it has not started')
  if (state === 'passed') refuse(`it passed on commit ${short(standingPass(node).commit)}, and nothing it owns changed since`)
  if (state === 'failed') refuse(`it failed, and a second opinion is given on a task that is running`)
  if (state === 'reopened') refuse(`it is reopened and has not started again, and a second opinion is given on a task that is running`)
  const issue = `issue #${node.issue}`
  const { check, evaluation } = workOf(where, node, refuse, caller.transcript_path)
  const own = `A second opinion comes from an agent that neither built the work nor verified the check`
  if (evaluation.evidence.builders.some((builder) => sameAgent(builder, caller))) refuse(`this agent built the work of ${issue}: its own transcript holds edits to the repository, or the red run. ${own}`)
  if (check.verifications.some((verification) => sameAgent(verification, caller))) refuse(`this agent verified the check of ${issue}. ${own}`)
  const call = ownCall(caller, args.evidence)
  if (!call || call.name.startsWith(TOOL_PREFIX)) refuse(`${quoted(named(oneLine(args.evidence)))} is not a tool call of this agent that ran and came back. \`evidence\` is the id of the command or tool use in your own transcript that showed the result`)
  const lastEdit = evaluation.evidence.last_edit
  if (lastEdit && new Date(call.finished).toISOString() < lastEdit.at) refuse(`the tool call ${call.id} ran before the last edit (${quoted(lastEdit.file)}, ${lastEdit.at}), so it shows nothing about the work as it is now`)
  if (args.result === 'pass' && call.failed) refuse(`the tool call ${call.id} failed${call.exit === null ? '' : ` (it exited ${call.exit})`}, and a call that failed does not show a pass`)
  if (!evaluation.head || !evaluation.clean) refuse(`a second opinion is recorded against a commit, and the checkout of the branch of ${issue} ${evaluation.head ? 'has uncommitted changes' : 'has no commit yet'}`)
  const shownAs = oneLine(typeof call.input.command === 'string' ? call.input.command : call.name)
  const evidence = { tool_use_id: call.id, tool: call.name, shown: shownAs.length > EVIDENCE_SHOWN ? `${shownAs.slice(0, EVIDENCE_SHOWN - 1)}…` : shownAs }
  write(where, 'review', (record, now) => {
    lastRun(nodeIn(record, node.issue)).reviews.push({ ...stampOf(caller, now), transcript_path: caller.transcript_path ?? null, result: args.result, evidence, note, commit: evaluation.head })
  })
  return { text: `The second opinion on ${name} recorded as ${args.result} on commit ${short(evaluation.head)}. It counts for the task's pass on that commit only. ${DECLARED_IS_DATA}`, isError: false }
}

function passFor(caller, args) {
  const where = openGraph(caller, 'pass')
  const node = nodeFor(where, args.node, 'pass')
  const name = nodeLabel(node)
  const state = liveState(where.record, node, where.ctx.root)
  // A refusal by a gate of the task's label names the lessons behind that gate (#15).
  const refuse = (why, gate = null) => {
    throw new Refusal(`${name} cannot pass: ${why}.${gate ? lessonsSaid(gate) : ''} Nothing was recorded. ${DECLARED_IS_DATA}`)
  }
  if (state === 'waiting') throw new Refusal(`${name} has not started, so it cannot pass: start it with the ${START_TOOL} tool, and record its pass once the check of issue #${node.issue} is verified. Nothing was recorded. ${DECLARED_IS_DATA}`)
  if (state === 'failed') throw new Refusal(`${name} failed, so it cannot pass: start it again with the ${START_TOOL} tool, with the feedback it failed with. Nothing was recorded. ${DECLARED_IS_DATA}`)
  if (state === 'reopened') throw new Refusal(`${name} is reopened, so it cannot pass until it runs again: start it with the ${START_TOOL} tool. Nothing was recorded. ${DECLARED_IS_DATA}`)
  if (state === 'passed') {
    const pass = standingPass(node)
    return { text: `${name} passed already, on commit ${short(pass.commit)} (${pass.at}): nothing changed. ${DECLARED_IS_DATA}`, isError: false }
  }
  const review = lastRun(node).reviews.at(-1) ?? null
  const { check, evaluation } = proofOf(where, node, refuse, review?.transcript_path ?? null)
  requiredChecks(node, { head: evaluation.head, check, builders: evaluation.evidence.builders }, refuse)
  const before = standingPass(node)
  // A pass again on the commit it already passed on would not be a rerun: the files changed after it, or the commit is gone.
  if (state === 'needs_review' && before.commit === evaluation.head) refuse(`it needs review, and the check of issue #${node.issue} is verified on commit ${short(before.commit)}, which it passed on already. It passes again on the commit it is at now`)
  const written = write(where, 'pass', (record, now) => {
    const run = lastRun(nodeIn(record, node.issue))
    run.passes.push({ ...stampOf(caller, now), commit: evaluation.head, clean: evaluation.clean, branch: check.branch, check_digest: check.digest, label: node.label, checks: requiredBy(node.label) })
    return record
  })
  const answer = startable(written, where.ctx.root)
  const again = state === 'needs_review' ? ` again on commit ${short(evaluation.head)}, after ${short(before.commit)}: the check of issue #${node.issue} was run again and is verified there, with a clean tree. The pass on ${short(before.commit)} is kept beside it` : ` on commit ${short(evaluation.head)}: the check of issue #${node.issue} is verified there, with a clean tree`
  return { text: `${name} passed${again}. Its files are frozen from now: an edit to them is refused, and only a person reopens it.${answer} ${DECLARED_IS_DATA}`, isError: false }
}

/**
 * The reason a reopen gives, checked: one line, not empty, at most
 * `FEEDBACK_MAX` characters. Throws `Refusal`. The hook checks it the same
 * way before it holds the call (`hooks/graph.mjs`).
 */
export function reasonOf(value) {
  const reason = typeof value === 'string' ? oneLine(value) : ''
  if (!reason) throw new Refusal(`\`reason\` is what the task is to do differently when it runs again, on one line, and this is ${typeof value === 'string' ? 'empty' : typeOf(value)}. Nothing was reopened.`)
  if (reason.length > FEEDBACK_MAX) throw new Refusal(`\`reason\` is ${reason.length} characters, and at most ${FEEDBACK_MAX} are kept. Nothing was reopened.`)
  return reason
}

/** Where `node` of the graph `where` stands now (`liveStatus()`), with what it waits for. */
export const standingOf = (where, node) => liveView(where.record, where.ctx.root).nodes.find((each) => each.node.issue === node.issue)

function reopenFor(caller, args) {
  const where = openGraph(caller, 'reopen')
  const node = nodeFor(where, args.node, 'reopen')
  const name = nodeLabel(node)
  const reason = reasonOf(args.reason)
  const refuse = (why) => {
    throw new Refusal(`${name} ${why}. Nothing was reopened. ${DECLARED_IS_DATA}`)
  }
  const at = standingOf(where, node)
  if (at.state === 'reopened') refuse(`is reopened already, at ${at.reopen.at}: start it with the ${START_TOOL} tool`)
  if (!hasPassed(at.state)) refuse(`has not passed, so there is nothing to reopen: it is ${at.state}`)
  const pass = standingPass(node)
  const number = passNumber(node)
  const graph = graphName(where.record)
  const revision = declaredRevision(where.record)
  // A reopen names the graph its task is in, by its name and the revision it was declared at, and the pass it reopens, by its commit and its number, so a person approves the reopen of that one pass in that one graph; the hook does not hold one that names another.
  if (args.graph !== graph) refuse(`was not reopened: \`graph\` names ${given(args.graph)}, and its task graph is filed under ${quoted(graph)}. A reopen names the body of work the graph of its task is filed under, as the first line of the ${SHOW_TOOL} tool names it`)
  if (args.revision !== revision) refuse(`was not reopened: \`revision\` names ${Number.isInteger(args.revision) ? args.revision : given(args.revision)}, and its task graph was declared at revision ${revision}. A reopen names the revision the graph of its task was declared at, as the first line of the ${SHOW_TOOL} tool names it`)
  if (args.commit !== pass.commit) refuse(`was not reopened: \`commit\` names ${given(args.commit)}, and it passed on commit ${pass.commit}. A reopen names the commit of the pass it reopens, in full, as the ${SHOW_TOOL} tool names it`)
  if (args.pass !== number) refuse(`was not reopened: \`pass\` names ${Number.isInteger(args.pass) ? args.pass : given(args.pass)}, and the pass that stands for it, on commit ${short(pass.commit)}, is pass ${number}. A reopen names the number of the pass it reopens, as the ${SHOW_TOOL} tool names it`)
  // Only the call the hook held at the prompt for this very task, reason and pass, in this graph as declared at this revision, reopens it; a person approved what they read there.
  if (caller.held !== 'reopen' || caller.file !== where.file || caller.revision !== revision || caller.node !== node.issue || caller.reason !== reason || caller.commit !== pass.commit || caller.pass !== number) {
    refuse(`was not reopened: a reopen is held for a person's approval at the prompt, and this call was not held there for this task, this reason and its pass ${number}, on commit ${short(pass.commit)}, in this graph as declared at revision ${revision}. Call it again`)
  }
  write(where, 'reopen', (record, now) => {
    const run = lastRun(nodeIn(record, node.issue))
    run.reopens = [...(run.reopens ?? []), { ...stampOf(caller, now), tool_use_id: caller.tool_use_id, transcript_path: caller.transcript_path ?? null, reason, commit: pass.commit, pass: number, graph, revision }]
  })
  return { text: `${name} is reopened, once the transcript shows a person approved this call at the prompt: its files are no longer frozen, and it starts again with the ${START_TOOL} tool, with the reason ${quoted(reason)}. Its pass on commit ${short(pass.commit)} is kept. ${DECLARED_IS_DATA}`, isError: false }
}

function closeFor(caller, args) {
  const where = openGraph(caller, 'close')
  const name = graphName(where.record)
  const revision = declaredRevision(where.record)
  // A close names the graph it closes, by its name and the revision it was declared at, so a person approves the close of that one declaration; the hook does not hold one that names another.
  if (args.graph !== name) throw new Refusal(`The task graph of ${where.label} in ${where.ctx.name} was not closed: \`graph\` names ${given(args.graph)}, and this graph is filed under ${quoted(name)}. A close names the body of work its graph is filed under, as the first line of the ${SHOW_TOOL} tool names it. Nothing was closed.`)
  if (args.revision !== revision) throw new Refusal(`The task graph of ${where.label} in ${where.ctx.name} was not closed: \`revision\` names ${Number.isInteger(args.revision) ? args.revision : given(args.revision)}, and this graph was declared at revision ${revision}. A close names the revision its graph was declared at, as the first line of the ${SHOW_TOOL} tool names it. Nothing was closed.`)
  // Only the call the hook held at the prompt for this graph, as declared at this revision, closes it.
  if (caller.held !== 'close' || caller.file !== where.file || caller.revision !== revision) {
    throw new Refusal(`The task graph of ${where.label} in ${where.ctx.name} was not closed: a close is held for a person's approval at the prompt, and this call was not held there for this graph as declared at revision ${revision}. Call it again. Nothing was closed.`)
  }
  write(where, 'close', (record, now) => {
    const close = { ...stampOf(caller, now), tool_use_id: caller.tool_use_id, transcript_path: caller.transcript_path ?? null, graph: name, revision }
    record.closes = [...(record.closes ?? []), close]
    record.closed = close
  })
  return { text: `The task graph of ${where.label} in ${where.ctx.name} is closed, once the transcript shows a person approved this call at the prompt: its tasks refuse no edit from then on, and a new graph can be declared for the task with the ${DECLARE_TOOL} tool. What it recorded is kept in the file.`, isError: false }
}

const CARRY_OUT = { declare: declareFor, show: showFor, start: startFor, fail: failFor, label: labelFor, review: reviewFor, pass: passFor, reopen: reopenFor, close: closeFor }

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
