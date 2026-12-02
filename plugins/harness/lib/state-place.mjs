/**
 * Which task's state an agent is working on: where what it records is filed,
 * and which record it is handed.
 *
 * The task is named the way the receipt names it. A `HARNESS-TASK` line
 * names it first: the first line of a subagent's own brief, else, for a
 * subagent with no line of its own that works where its session does, the
 * first line of the session's first prompt, which is also the line of the
 * session's own agent. A line does not win over the record of the checkout
 * it names, though: work it names in a checkout filed under another task is
 * that task's, until a person moves the checkout (`lib/checkout.mjs`). With
 * no line, the checkout the agent works in names it: the task its record
 * says it is filed under, whatever its branch is called now, else the issue
 * its branch is named for, else the feature number, else the branch itself. A directory outside any
 * repository, and a detached HEAD in a checkout with no record, name no
 * task, so nothing is filed for them without a line. Nor does a checkout
 * whose record cannot be read: which task it is filed under is not known, so
 * the task is taken from neither its branch nor a line until a person puts
 * the file right, as the rounds hook holds its changes until then.
 *
 * A line is filed as the receipt hook files it: both ask `receipt-place.mjs`.
 */

import { join } from 'node:path'
import { lineFiledUnder, pinnedTask, unreadableCheckout } from './checkout.mjs'
import { repoContext, workTreeOf } from './git.mjs'
import { tildify } from './home.mjs'
import { firstPromptOf } from './receipt.mjs'
import { byLine as filedByLine, withHost } from './receipt-place.mjs'
import { NoTask, TASK_LINE_FORMS, parseTaskLine, taskFor } from './task.mjs'
import { readTranscript, subagentsDir } from './transcript.mjs'

/**
 * A reason nothing can be filed for an agent. The message is for the agent;
 * `reason` is `outside`, `detached` or `unreadable`, the last with the
 * `file` of the checkout's record.
 */
export class NoPlace extends Error {
  name = 'NoPlace'
  constructor(message, reason) {
    super(message)
    this.reason = reason
  }
}

/** What an agent id looks like: it is put into a path, so nothing else is. */
const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/

/**
 * The first prompt of a subagent's own transcript, its brief, as
 * `{ text, cwd }`. Every line of that transcript is marked `isSidechain`
 * (seen live on 2.1.311), and `firstPromptOf()` passes over such lines, which
 * is right for a session's transcript and not for a subagent's. The rules are
 * otherwise the same: the first `user` line that is not meta and holds no tool
 * result.
 */
export function briefOf(path) {
  const first = { text: null, cwd: null }
  readTranscript(path, (entry) => {
    if (typeof entry.cwd === 'string' && entry.cwd) first.cwd ??= entry.cwd
    if (entry.type !== 'user' || entry.isMeta === true) return
    const content = entry.message?.content
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : [].concat(content ?? [])
    if (blocks.some((block) => block?.type === 'tool_result')) return
    first.text = blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n')
    return false
  })
  return first
}

const NONE = { text: null, cwd: null }

/** The session's first prompt and, for a subagent, its own brief: `{ session, own }`, each `{ text, cwd }`. */
function promptsOf(transcriptPath, agentId) {
  if (typeof transcriptPath !== 'string' || !transcriptPath) return { session: NONE, own: agentId ? NONE : null }
  const session = firstPromptOf(transcriptPath)
  if (!agentId) return { session, own: null }
  const own = AGENT_ID.test(agentId) ? briefOf(join(subagentsDir(transcriptPath), `agent-${agentId}.jsonl`)) : NONE
  return { session, own }
}

/** A line as it is written: `HARNESS-TASK acme/shop#41`. */
export function lineText(line) {
  return `HARNESS-TASK ${line.host ? `${line.host}/` : ''}${line.repo}${line.issue !== undefined ? `#${line.issue}` : `@${line.branch}`}`
}

/** What the harness home is looked through for the host of a line that names none: the state and the task graph of the owner and name. */
export const HOST_LOOKED_IN = ['state', 'graph']

/**
 * Where the state, the check and the task graph of the work a `HARNESS-TASK`
 * line names are filed: as its receipt is (`byLine()` in
 * `receipt-place.mjs`). A line that names no host, for a repository of which
 * no checkout was found, is filed under the one host the harness home already
 * holds that owner and name's state or task graph under, when exactly one
 * does: one task is then one state file and one task graph. When more than
 * one does, none is guessed, and the declare tool of the graph asks for a
 * line that names the host.
 */
export function byLine(line, dirs) {
  return withHost(filedByLine(line, dirs), [], HOST_LOOKED_IN)
}

/**
 * The place a line named, `{ ctx, task, line, lineTask }`: `task` is the one
 * the record of its checkout is filed under when that is another, and
 * `lineTask` the line's own.
 */
function lined(place, transcriptPath, outcome) {
  unreadableHere(place.ctx, outcome)
  return { ...place, task: lineFiledUnder(place.ctx, place.task, { transcriptPath }), lineTask: place.task }
}

/** Throw `unreadablePlace()` when there is one. */
function unreadableHere(ctx, outcome) {
  const error = unreadablePlace(ctx, outcome)
  if (error) throw error
}

/**
 * The `NoPlace` that says the record of the checkout `ctx` cannot be read,
 * with the file as `file`, or `null` when it can, or there is none. The
 * record is the only source of which task a checkout is filed under, so the
 * task is not taken from its branch or a line instead: that would show and
 * file the work under another task while its changes are held for a person.
 * `outcome` ends the sentence that says so.
 */
export function unreadablePlace(ctx, outcome) {
  if (!ctx?.root) return null
  const unreadable = unreadableCheckout(ctx)
  if (!unreadable) return null
  const error = new NoPlace(
    `The record of which task the checkout ${tildify(ctx.root)} in ${ctx.name} is filed under cannot be read: ${unreadable.why}. It is ${tildify(unreadable.file)}, where no agent may write. Until a person puts it right or removes it, the harness takes the task from neither the branch nor a HARNESS-TASK line, so ${outcome}.`,
    'unreadable',
  )
  error.file = unreadable.file
  return error
}

/** The sentence said when nothing names a task, for an agent `outside` any repository or on a `detached` HEAD. */
function noPlace(reason, malformed, outcome) {
  const where = reason === 'outside' ? 'This agent is not working inside a git repository and' : 'HEAD is on no branch (a detached HEAD) and'
  const whose = reason === 'outside' ? 'its' : "this agent's"
  const line = malformed
    ? `the first line of ${whose} prompt or brief starts with HARNESS-TASK but is not in the form ${TASK_LINE_FORMS}`
    : `${whose} prompt or brief does not start with a HARNESS-TASK line`
  return new NoPlace(`${where} ${line}, so there is no task to keep state for and ${outcome}.`, reason)
}

/**
 * The repository and task of an agent: `{ ctx, task, line }`, `line` being
 * the `HARNESS-TASK` line that named the task, or `null` when its directory
 * did; a place a line named also has `lineTask`, the task the line names
 * (`lined()`). `cwd` is where the agent works, `transcriptPath` its session's
 * transcript, `agentId` the subagent's id, `null` for the session's own
 * agent. A line that starts with `HARNESS-TASK` and is in neither form is
 * passed over, as the receipt passes over it.
 *
 * Throws `NoPlace` when nothing names a task, or the record of the checkout
 * that would cannot be read; `outcome` ends the sentence that says so
 * ("nothing was recorded").
 */
export function placeOf({ cwd, transcriptPath = null, agentId = null }, outcome) {
  const { session, own } = promptsOf(transcriptPath, agentId)
  const first = parseTaskLine(agentId ? own.text : session.text)
  const malformed = first?.malformed ?? null
  if (first && !malformed) return lined(byLine(first, [cwd, (agentId ? own : session).cwd]), transcriptPath, outcome)

  if (agentId) {
    // No line of its own: one that works where its session does is filed under the session's line, as its receipt is.
    const sessions = parseTaskLine(session.text)
    const here = workTreeOf(cwd)
    if (sessions && !sessions.malformed && here && here === workTreeOf(session.cwd)) return lined(byLine(sessions, [cwd, session.cwd]), transcriptPath, outcome)
  }

  const ctx = repoContext(cwd)
  if (!ctx) throw noPlace('outside', malformed, outcome)
  // A checkout keeps the task it was filed under, whatever its branch is renamed to, and one whose record cannot be read names none.
  unreadableHere(ctx, outcome)
  const pinned = pinnedTask(ctx, { transcriptPath })
  if (pinned) return { ctx, task: pinned, line: null }
  try {
    return { ctx, task: taskFor(ctx), line: null }
  } catch (error) {
    if (!(error instanceof NoTask)) throw error
    throw noPlace('detached', malformed, outcome)
  }
}
