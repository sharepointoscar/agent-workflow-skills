/**
 * Which task's state an agent is working on: where what it records is filed,
 * and which record it is handed.
 *
 * The task is named the way the receipt names it. A `HARNESS-TASK` line
 * names it first: the first line of a subagent's own brief, else, for a
 * subagent with no line of its own that works where its session does, the
 * first line of the session's first prompt, which is also the line of the
 * session's own agent. With no line, the directory the agent works in names
 * it: the issue its branch is named for, else the feature number, else the
 * branch itself. A directory outside any repository, and a detached HEAD,
 * name no task, so nothing is filed for them without a line.
 *
 * The receipt hook files a line in `byLine()` and finds a host for it in
 * `withHost()` (`hooks/receipt.mjs`). Neither is exported, so their rules are
 * followed here with the exports they are built from.
 */

import { join } from 'node:path'
import { repoContext, workTreeOf } from './git.mjs'
import { foldersHolding, harnessHome } from './home.mjs'
import { firstPromptOf } from './receipt.mjs'
import { NoTask, TASK_LINE_FORMS, issueFromBranch, parseTaskLine, taskFor } from './task.mjs'
import { readTranscript, subagentsDir } from './transcript.mjs'

/** A reason nothing can be filed for an agent. The message is one sentence, for the agent; `reason` is `outside` or `detached`. */
export class NoPlace extends Error {
  name = 'NoPlace'
  constructor(message, reason) {
    super(message)
    this.reason = reason
  }
}

/** How many checkouts are looked at to find the repository a line names, as for the receipt. */
const MAX_CHECKOUTS = 24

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

/**
 * Where the work named by a `HARNESS-TASK` line is filed: the first checkout
 * of the repository the line names among `dirs`, in any letter case, one on
 * the line's issue or branch first, and only on the host the line names when
 * it names one. When none is found, the names as the line spells them, with
 * no checkout (`root: null`).
 */
export function byLine(line, dirs) {
  const roots = [...new Set(dirs.map(workTreeOf).filter(Boolean))].slice(0, MAX_CHECKOUTS)
  const named = line.repo.toLowerCase()
  const isNamed = (ctx) => ctx && (ctx.remote ?? ctx.name).toLowerCase() === named && (line.host === undefined || ctx.host === line.host)
  const same = roots.map(repoContext).filter(isNamed)
  const unfound = {
    root: null,
    name: line.host ? `${line.host}/${line.repo}` : line.repo,
    host: line.host ?? null,
    remote: line.repo.includes('/') ? line.repo : null,
    branch: null,
    head: null,
  }
  if (line.issue !== undefined) {
    const ctx = same.find((each) => issueFromBranch(each.branch) === line.issue) ?? same[0] ?? withHost(unfound)
    return { ctx, task: { key: String(line.issue), issue: line.issue, feature: null, branch: ctx.branch }, line }
  }
  const task = taskFor({ branch: line.branch })
  const checkedOut = same.find((each) => each.branch === line.branch) ?? (same[0] ? { ...same[0], branch: line.branch } : withHost(unfound))
  return { ctx: checkedOut, task, line }
}

/**
 * The repository a line names with no host, and of which no checkout was
 * found, under the host the harness home already holds it under: the one host
 * folder of the state that holds that owner and name, when exactly one does,
 * as the receipt looks for its own (`withHost()` in `hooks/receipt.mjs`).
 * One task is then one state file. With none, or more than one, no host is
 * guessed: it is filed by owner and name alone. `lookedUp` says the host was
 * found this way.
 */
function withHost(ctx) {
  if (ctx.host !== null || ctx.remote === null) return ctx
  const held = foldersHolding(harnessHome(), 'state', ctx.remote).filter((folder) => folder.host !== null)
  if (held.length !== 1) return ctx
  return { ...ctx, name: held[0].name, host: held[0].host, remote: held[0].remote, lookedUp: true }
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
 * did. `cwd` is where the agent works, `transcriptPath` its session's
 * transcript, `agentId` the subagent's id, `null` for the session's own
 * agent. A line that starts with `HARNESS-TASK` and is in neither form is
 * passed over, as the receipt passes over it.
 *
 * Throws `NoPlace` when nothing names a task; `outcome` ends the sentence
 * that says so ("nothing was recorded").
 */
export function placeOf({ cwd, transcriptPath = null, agentId = null }, outcome) {
  const { session, own } = promptsOf(transcriptPath, agentId)
  const first = parseTaskLine(agentId ? own.text : session.text)
  const malformed = first?.malformed ?? null
  if (first && !malformed) return byLine(first, [cwd, (agentId ? own : session).cwd])

  if (agentId) {
    // No line of its own: one that works where its session does is filed under the session's line, as its receipt is.
    const sessions = parseTaskLine(session.text)
    const here = workTreeOf(cwd)
    if (sessions && !sessions.malformed && here && here === workTreeOf(session.cwd)) return byLine(sessions, [cwd, session.cwd])
  }

  const ctx = repoContext(cwd)
  if (!ctx) throw noPlace('outside', malformed, outcome)
  try {
    return { ctx, task: taskFor(ctx), line: null }
  } catch (error) {
    if (!(error instanceof NoTask)) throw error
    throw noPlace('detached', malformed, outcome)
  }
}
