#!/usr/bin/env node
/**
 * The graph hook.
 *
 * Before a call of a tool of the graph server it leaves the server a ticket
 * for the call, saying which agent is calling and where it works
 * (`lib/state-tickets.mjs`): the body of work a graph belongs to is what
 * Claude Code said of the caller, never an argument. A call that reopens a
 * task that passed, naming the commit it passed on and the number of that
 * pass, or closes a graph, naming the body of work it is filed under and the
 * revision it was declared at, is held for a person's approval at the
 * prompt, with the words of `lib/graph-hold.mjs`, and its ticket says what
 * the person was shown. One that names another pass or another declaration
 * is not held: the server refuses it.
 *
 * Before an edit, a write or a shell command that could write into the
 * folder of the graphs, it holds the call for a person: the graphs are kept
 * outside the model, and an agent changes them with the graph tools alone.
 *
 * Before an edit, a write or a shell command it refuses one that would
 * change a file owned by a node of a task graph that passed its check, or
 * one owned by a running node, outside a checkout of that node's own branch
 * (`lib/graph.mjs`), or in a checkout whose record of its task cannot be read
 * (`lib/checkout.mjs`), which is not taken as the node's by its branch.
 *
 * In a repository with no graph it refuses nothing, and while no graph is
 * kept anywhere it answers before running git at all.
 *
 * If the hook breaks, the call goes ahead, and a graph tool call finds no
 * ticket and does nothing; the reason is one line in
 * `<harness home>/logs/errors.log`.
 */

import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { DECLARED_IS_DATA, quoted } from '../lib/check.mjs'
import { writesOf } from '../lib/check-evidence.mjs'
import { CLOSE_TOOL, REOPEN_TOOL, TOOL_PREFIX, afterPass, declaredRevision, graphDir, graphLabel, graphName, lastRun, nodeIn, nodeLabel, passNumber, short, standingPass } from '../lib/graph.mjs'
import { graphFileCommand, graphFileWrite, heldClose, heldReopen } from '../lib/graph-hold.mjs'
import { hasPassed, liveView, ownersOf } from '../lib/graph-state.mjs'
import { Refusal, graphFor, reasonOf, standingOf } from '../lib/graph-tools.mjs'
import { harnessHome, tildify } from '../lib/home.mjs'
import { askToolCall, denyToolCall, guard, pass } from '../lib/hook.mjs'
import { NoPlace } from '../lib/state-place.mjs'
import { leaveTicket } from '../lib/state-tickets.mjs'

/** The tools that write a file, and the argument that names it. */
const FILE_TOOLS = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }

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
 * Before a call of a graph tool: leave its ticket, and hold a reopen or a
 * close for a person. A call that cannot reopen or close anything as it
 * stands is not held: the server refuses it, and says why.
 */
function beforeGraphTool(input) {
  const caller = callerOf(input)
  const hold = input.tool_name === REOPEN_TOOL || input.tool_name === CLOSE_TOOL ? holdOf(input, caller) : null
  leaveTicket(harnessHome(), input.tool_use_id, hold ? { ...caller, ...hold.ticket } : caller)
  return hold ? askToolCall(hold.text) : pass()
}

/** What a reopen or a close is held with: `{ ticket, text }`, or `null` when it cannot do anything as it stands. */
function holdOf(input, caller) {
  const args = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}
  let where
  try {
    where = graphFor(caller, input.tool_name === REOPEN_TOOL ? 'reopen' : 'close')
  } catch (error) {
    if (error instanceof Refusal || error instanceof NoPlace) return null
    throw error
  }
  if (!where.record) return null
  if (input.tool_name === CLOSE_TOOL) {
    // A close that names another graph than this one, or another declaration of it, is not put to a person: the server refuses it.
    const revision = declaredRevision(where.record)
    if (args.graph !== graphName(where.record) || args.revision !== revision) return null
    return { ticket: { held: 'close', file: where.file, revision }, text: heldClose(where.record, liveView(where.record, where.ctx.root), where.label) }
  }
  const node = Number.isInteger(args.node) ? nodeIn(where.record, args.node) : null
  if (!node) return null
  let reason
  try {
    reason = reasonOf(args.reason)
  } catch (error) {
    if (error instanceof Refusal) return null
    throw error
  }
  const at = standingOf(where, node)
  if (!hasPassed(at.state)) return null
  // A reopen that names another graph than this one, another declaration of it, or another pass than the one that stands for it, by its commit or its number, is not put to a person: the server refuses it.
  const { commit } = standingPass(node)
  const pass = passNumber(node)
  const revision = declaredRevision(where.record)
  if (args.graph !== graphName(where.record) || args.revision !== revision || args.commit !== commit || args.pass !== pass) return null
  return { ticket: { held: 'reopen', file: where.file, node: node.issue, reason, commit, pass, revision }, text: heldReopen(where.record, node, at, reason, where.label, where.ctx.name) }
}

/**
 * The files the call writes, as absolute paths: the file a file tool is
 * handed, or what a Bash line spells out a write to (`writesOf()`). A file a
 * script or a generator changes without the line naming it is not seen here;
 * it is found when the node's files are compared with the commit it passed on.
 */
function targetsOf(input) {
  const cwd = textOf(input.cwd)
  const args = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}
  if (Object.hasOwn(FILE_TOOLS, input.tool_name)) {
    const path = textOf(args[FILE_TOOLS[input.tool_name]])
    if (!path) return []
    if (isAbsolute(path)) return [path]
    return cwd ? [resolve(cwd, path)] : []
  }
  if (input.tool_name === 'Bash' && textOf(args.command)) return writesOf(args.command, cwd)
  return []
}

/** What the agent is told when the file it would change belongs to a node that passed, whether or not it needs review. */
function frozen(owner) {
  const { record, node, state, pass: passed, file } = owner
  const review = state === 'needs_review' ? ` It needs review: ${afterPass(passed, owner)}, so its check reruns before it passes again; until then it stays frozen.` : ''
  return `${quoted(file)} is owned by ${nodeLabel(node)} of the task graph of ${graphLabel(record)} in ${record.repo}, which passed its check on commit ${short(passed.commit)} (${passed.at}).${review} A passed task is frozen: no agent changes its files, and only a person reopens it, with the ${REOPEN_TOOL} tool, which is held for their approval. Nothing was changed. ${DECLARED_IS_DATA}`
}

/** What the agent is told when the file it would change belongs to a node running elsewhere. */
function elsewhere({ record, node, file, ctx }) {
  const run = lastRun(node)
  return `${quoted(file)} is owned by ${nodeLabel(node)}, which is running, since ${run.started.at}, in the task graph of ${graphLabel(record)} in ${record.repo}. Its files are changed only in a checkout of a branch named for issue #${node.issue}, where its own work is done, and this checkout is on ${ctx.branch ? quoted(ctx.branch) : 'no branch'}: two running tasks never own the same file. Nothing was changed. ${DECLARED_IS_DATA}`
}

/**
 * What the agent is told when the file it would change belongs to a running
 * node and the record of which task the checkout that holds it is filed
 * under cannot be read: the checkout is not taken as the node's by its branch.
 */
function unknownCheckout({ record, node, file, ctx, unreadable }) {
  const run = lastRun(node)
  return `${quoted(file)} is owned by ${nodeLabel(node)}, which is running, since ${run.started.at}, in the task graph of ${graphLabel(record)} in ${record.repo}. Its files are changed only in the checkout where its own work is done, and the record of which task the checkout ${tildify(unreadable.root)} in ${ctx.name} is filed under cannot be read: ${unreadable.why}. It is ${tildify(unreadable.file)}, where no agent may write, so the harness does not take this checkout as #${node.issue}'s by its branch. Nothing was changed. Do not change, move or remove the file: tell the person the record cannot be read, and that it is theirs to put right or remove from their own terminal. ${DECLARED_IS_DATA}`
}

/**
 * Before an edit, a write or a command: refuse one that changes a file a
 * passed node owns, anywhere, or a file a running node owns, anywhere but a
 * checkout of the node's own branch, and anywhere the record of the checkout
 * that holds it cannot be read. Which checkout holds the file decides,
 * not where the agent works: an agent can write to any checkout by its path.
 */
function beforeWrite(input) {
  const targets = targetsOf(input)
  if (!targets.length) return pass()
  const cache = new Map()
  for (const target of targets) {
    for (const owner of ownersOf(harnessHome(), target, cache)) {
      if (hasPassed(owner.state)) return denyToolCall(frozen(owner))
      // Which task the checkout is filed under is not known, so it is not taken as the node's by its branch.
      if (owner.state === 'running' && owner.unreadable) return denyToolCall(unknownCheckout(owner))
      if (owner.state === 'running' && !owner.ownCheckout) return denyToolCall(elsewhere(owner))
    }
  }
  return pass()
}

guard('graph', (input) => {
  if (input.hook_event_name !== 'PreToolUse') return pass()
  const tool = typeof input.tool_name === 'string' ? input.tool_name : ''
  if (tool.startsWith(TOOL_PREFIX)) return beforeGraphTool(input)
  if (!Object.hasOwn(FILE_TOOLS, tool) && tool !== 'Bash') return pass()
  // A write into the folder of the graphs is held for a person, the first graph included.
  const args = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}
  const held = tool === 'Bash' ? graphFileCommand(args.command, textOf(input.cwd)) : graphFileWrite(tool, args, textOf(input.cwd))
  if (held) return askToolCall(held)
  // No graph is kept anywhere: nothing can be owned, and git is not asked.
  if (!existsSync(graphDir(harnessHome()))) return pass()
  return beforeWrite(input)
})
