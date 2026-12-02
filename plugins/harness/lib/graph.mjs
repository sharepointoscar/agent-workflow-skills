/**
 * The task graph of a body of work: its shape, kept as a record outside the
 * model.
 *
 * One graph per body of work, filed under the task the declaring agent works
 * on, in `<harness home>/graph/<host>/<owner>/<repo>/<task>.json`, filed as
 * the receipt and the state of the task are (`taskFolder()`). Each node
 * is one bounded task: its issue, the files it owns, the label of its change
 * and the nodes it depends on. What happened to a node is kept as its runs:
 * when it started, when it failed and with what feedback, when it passed and
 * on which commit. Nothing is deleted: a later run, a second pass or a person
 * reopening a node is added beside what came before.
 *
 * The state of a node is never stored. It is read off its runs each time it
 * is asked:
 *
 *   waiting   declared, and no run has started
 *   running   a run started, and has neither failed nor passed
 *   failed    its run failed: it runs again, with the feedback it failed with
 *   passed    its run passed, on the commit its issue's check was verified on
 *   needs_review  it passed, and a file it owns changed after that commit,
 *             or the commit is gone: its check reruns, then it passes again
 *             on the new commit, the earlier pass kept beside it. Its files
 *             stay frozen meanwhile (`liveStatus()` in `graph-state.mjs`)
 *   reopened  a person reopened it after it passed, at the prompt the call
 *             was held at: it can start again, and runs with their reason.
 *             A reopen counts only when the transcript shows that a person
 *             approved that one call (`liveStatus()` in `graph-state.mjs`),
 *             so a run's reopens are kept, and its state read, every time
 *
 * A person closes a graph when its body of work is done, held the same way:
 * its tasks then refuse nothing, and a new graph can be declared for the
 * task. Every close is kept, under `closes`; `closed` is the last. A close
 * names the body of work the graph is filed under (`graphName()`) and the
 * revision it was declared at (`declaredRevision()`), and a reopen names
 * both as well, with the commit of the pass it reopens and the number of
 * that pass (`passNumber()`): a task can pass again on the same commit, the
 * passes of a task in a later graph, or in another graph, are counted from 1
 * again, and a body of work can have a second graph under the same name, so
 * a commit, a number or a name alone is not one pass or one graph.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DECLARED_IS_DATA, RefusedContract, filePatterns, quoted } from './check.mjs'
import { LABEL_NAMES, asStrict, requiredBy } from './graph-labels.mjs'
import { tildify } from './home.mjs'
import { hostsHolding, taskFiles, taskFolder } from './receipt-place.mjs'
import { oneLine, taskLabel } from './state.mjs'
import { withLock, writeJsonAtomic } from './store.mjs'
import { fileSafe } from './task.mjs'

export const GRAPH_SCHEMA = 'harness-graph/1'

/** The tools of the graph server, as the model is given them. */
export const TOOL_PREFIX = 'mcp__plugin_harness_graph__'
export const DECLARE_TOOL = `${TOOL_PREFIX}declare`
export const SHOW_TOOL = `${TOOL_PREFIX}show`
export const START_TOOL = `${TOOL_PREFIX}start`
export const PASS_TOOL = `${TOOL_PREFIX}pass`
export const REOPEN_TOOL = `${TOOL_PREFIX}reopen`
export const REVIEW_TOOL = `${TOOL_PREFIX}review`
export const CLOSE_TOOL = `${TOOL_PREFIX}close`

/** A commit as it is named to a person. */
export const short = (sha) => (typeof sha === 'string' ? sha.slice(0, 7) : 'none')

export const NODES_MAX = 50
export const TITLE_MAX = 120
const ISSUE_MAX = 999999999

/** The folder every graph is kept in. */
export const graphDir = (home) => join(home, 'graph')

/**
 * The file the graph of the task `taskKey` in the repository `repoName` is
 * kept in: in lower case, where a graph filed in a mixed-case folder before
 * is still found (`taskFolder()`). `disk` stands in for the disk in a test.
 */
export function graphPath(home, repoName, taskKey, disk) {
  const file = `${fileSafe(taskKey)}.json`
  return join(taskFolder(home, 'graph', repoName, file, disk), file)
}

/** A graph the harness refuses to take, with why. */
export class RefusedGraph extends Error {}

/** A graph file that is there and is not a graph this version wrote. */
export class UnreadableGraph extends Error {}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const typeOf = (value) => (value === undefined ? 'missing' : value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'an object' : typeof value === 'string' ? 'text' : `a ${typeof value}`)
export const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

/** How a node is named to a person: its issue and its title, which an agent declared and is quoted. */
export const nodeLabel = (node) => `#${node.issue} · ${quoted(node.title)}`

/** How the graph of `record` is named: by the task it is filed under. */
export const graphLabel = (record) => taskLabel({ task: record.task, issue: record.issue, branch: record.branch })

/**
 * The body of work the graph `record` is filed under, as the close tool
 * takes it: its repository and its task, as a `HARNESS-TASK` line spells
 * them, `<repository>#<issue>`, or `<repository>@<task>` for work with no
 * issue. Two graphs of one repository, or of two repositories, never share it.
 */
export const graphName = (record) => `${record.repo}${Number.isInteger(record.issue) ? '#' : '@'}${record.task}`

/**
 * The revision the graph `record` was declared at, or declared again at, as
 * the close tool takes it. Every declaration of a graph file gets a revision
 * of its own, as revisions only go up in a file, so a close approved for one
 * declaration names no later one, of this graph or of a graph declared after
 * it was closed. It is kept on the stamp of the declaration, `declared`:
 * `revision`, which goes up with every change, is not it. A graph declared
 * before the stamp kept it is taken to be at the revision its first
 * declaration got, one after the last graph kept under `earlier`, or 1.
 */
export function declaredRevision(record) {
  if (Number.isInteger(record.declared?.revision)) return record.declared.revision
  const before = Array.isArray(record.earlier) ? record.earlier.at(-1)?.revision : undefined
  return (Number.isInteger(before) ? before : 0) + 1
}

const NODE_KEYS = ['issue', 'title', 'files', 'label', 'depends_on']

/** One node of a `declare` call, checked, with every text on one line. Throws `RefusedGraph`. */
function checkNode(value, at) {
  const where = `nodes[${at}]`
  if (!isRecord(value)) throw new RefusedGraph(`\`${where}\` is a task: an object with its \`issue\`, its \`title\`, the \`files\` it owns, its \`label\` and the tasks it \`depends_on\`, and this is ${typeOf(value)}.`)
  const unknown = Object.keys(value).filter((key) => !NODE_KEYS.includes(key))
  if (unknown.length) throw new RefusedGraph(`\`${where}\` takes no \`${oneLine(unknown[0]).slice(0, 40)}\`. It takes ${listed(NODE_KEYS)}.`)
  const { issue } = value
  if (!Number.isInteger(issue) || issue < 1 || issue > ISSUE_MAX) throw new RefusedGraph(`\`${where}.issue\` is the number of the task's GitHub issue, such as 13, and this is ${typeof issue === 'number' ? issue : typeOf(issue)}.`)
  if (typeof value.title !== 'string' || !oneLine(value.title)) throw new RefusedGraph(`The \`title\` of #${issue} is the title of its issue, on one line, and this is ${typeof value.title === 'string' ? 'empty' : typeOf(value.title)}.`)
  const title = oneLine(value.title)
  if (title.length > TITLE_MAX) throw new RefusedGraph(`The \`title\` of #${issue} is ${title.length} characters, and at most ${TITLE_MAX} are kept.`)
  let files
  try {
    files = filePatterns(value.files)
  } catch (error) {
    if (error instanceof RefusedContract) throw new RefusedGraph(`The files #${issue} owns are refused: ${error.message}`)
    throw error
  }
  const label = value.label
  if (typeof label !== 'string' || !requiredBy(label)) throw new RefusedGraph(`${quoted(typeof label === 'string' ? oneLine(label).slice(0, 40) : typeOf(label))} is not a label the harness knows. The labels are ${listed(LABEL_NAMES)}: the \`label\` of #${issue} is one of them.`)
  const depends = value.depends_on ?? []
  if (!Array.isArray(depends) || !depends.every((each) => Number.isInteger(each))) throw new RefusedGraph(`The \`depends_on\` of #${issue} is the list of the issue numbers of the tasks it depends on, and this is ${typeOf(depends)}.`)
  if (depends.includes(issue)) throw new RefusedGraph(`#${issue} depends on itself.`)
  return { issue, title, files, depends_on: [...new Set(depends)], label }
}

/** A cycle among `nodes`, as the issue numbers on it with the first again at the end, or `null`. */
function cycleOf(nodes) {
  const byIssue = new Map(nodes.map((node) => [node.issue, node]))
  const done = new Set()
  const walk = (issue, path) => {
    if (path.includes(issue)) return [...path.slice(path.indexOf(issue)), issue]
    if (done.has(issue)) return null
    for (const next of byIssue.get(issue).depends_on) {
      const found = walk(next, [...path, issue])
      if (found) return found
    }
    done.add(issue)
    return null
  }
  for (const node of nodes) {
    const found = walk(node.issue, [])
    if (found) return found
  }
  return null
}

const WILD = /[*?]/
const segmentPattern = (segment) => new RegExp(`^${[...segment].map((char) => (char === '*' ? '[^/]*' : char === '?' ? '[^/]' : char.replace(/[.+^${}()|[\]\\]/, '\\$&'))).join('')}$`)

/** Whether one folder or file name could match both `a` and `b`, names with `*` and `?` but no `/`: true whenever it cannot be ruled out. */
function namesMeet(a, b) {
  const [wildA, wildB] = [WILD.test(a), WILD.test(b)]
  if (!wildA && !wildB) return a === b
  if (!wildA) return segmentPattern(b).test(a)
  if (!wildB) return segmentPattern(a).test(b)
  const head = (name) => name.slice(0, name.search(WILD))
  const tail = (name) => name.slice(Math.max(name.lastIndexOf('*'), name.lastIndexOf('?')) + 1)
  const meet = (x, y, fits) => fits(x, y) || fits(y, x)
  return meet(head(a), head(b), (x, y) => x.startsWith(y)) && meet(tail(a), tail(b), (x, y) => x.endsWith(y))
}

/**
 * Whether some file of a repository could be among the files of both
 * patterns `p` and `q` (as `inFiles()` reads them, a folder standing for
 * everything in it). It errs one way only: it says they can meet whenever
 * that cannot be ruled out, so two tasks are never let own the same file.
 * A pattern with `**` is compared by what it names before its first `*` or
 * `?`; one without, name by name down to the shorter of the two.
 */
export function mayOverlap(p, q) {
  const [a, b] = [p.replace(/\/+$/, ''), q.replace(/\/+$/, '')]
  if (a.includes('**') || b.includes('**')) {
    const literal = (pattern) => (WILD.test(pattern) ? pattern.slice(0, pattern.search(WILD)) : pattern)
    const [x, y] = [literal(a), literal(b)]
    return x.startsWith(y) || y.startsWith(x)
  }
  const [x, y] = [a.split('/'), b.split('/')]
  for (let at = 0; at < Math.min(x.length, y.length); at++) if (!namesMeet(x[at], y[at])) return false
  return true
}

/** The first pair of patterns, one of `mine` and one of `theirs`, that can match the same file: `[p, q]`, or `null`. */
export function sharedFile(mine, theirs) {
  for (const p of mine) for (const q of theirs) if (mayOverlap(p, q)) return [p, q]
  return null
}

/** Why two tasks may not own the same file, as a person reads it. */
export const NEVER_SHARED = 'Two tasks never own the same file: a passed task’s files are frozen, and a running task’s files are changed by its own agents alone'

/**
 * The nodes in the arguments of a `declare` call, checked: every task once,
 * every dependency on a task of the graph, no cycle, and no two tasks that
 * can own the same file. Throws `RefusedGraph`.
 */
export function checkNodes(value) {
  if (!Array.isArray(value) || !value.length) throw new RefusedGraph('`nodes` is the list of the tasks of the body of work, and it holds at least one task.')
  if (value.length > NODES_MAX) throw new RefusedGraph(`\`nodes\` holds ${value.length} tasks, and at most ${NODES_MAX} are kept.`)
  const nodes = value.map(checkNode)
  const seen = new Set()
  for (const node of nodes) {
    if (seen.has(node.issue)) throw new RefusedGraph(`\`nodes\` names #${node.issue} twice. Each task is one node.`)
    seen.add(node.issue)
  }
  for (const node of nodes) {
    const unknown = node.depends_on.find((issue) => !seen.has(issue))
    if (unknown !== undefined) throw new RefusedGraph(`#${node.issue} depends on #${unknown}, which is not a task of this graph.`)
  }
  const cycle = cycleOf(nodes)
  if (cycle) throw new RefusedGraph(`The tasks depend on each other in a cycle: ${cycle.map((issue) => `#${issue}`).join(' → ')}, so none of them could ever start.`)
  for (const [at, one] of nodes.entries()) {
    for (const other of nodes.slice(at + 1)) {
      const shared = sharedFile(one.files, other.files)
      if (shared) throw new RefusedGraph(`${quoted(shared[0])} of #${one.issue} and ${quoted(shared[1])} of #${other.issue} can match the same file. ${NEVER_SHARED}. Give each file to one task.`)
    }
  }
  return nodes
}

const isStamp = (value) => isRecord(value) && typeof value.at === 'string'
const isRun = (value) => isRecord(value) && isStamp(value.started) && Array.isArray(value.passes) && value.passes.every(isStamp) && Array.isArray(value.reviews)
const isNode = (value) =>
  isRecord(value) &&
  Number.isInteger(value.issue) &&
  typeof value.title === 'string' &&
  Array.isArray(value.files) &&
  value.files.every((file) => typeof file === 'string') &&
  Array.isArray(value.depends_on) &&
  typeof value.label === 'string' &&
  Boolean(requiredBy(value.label)) &&
  Array.isArray(value.runs) &&
  value.runs.every(isRun)

/** Whether `value` is a graph this version wrote. */
export function isGraph(value) {
  return isRecord(value) && value.schema === GRAPH_SCHEMA && typeof value.task === 'string' && isStamp(value.declared) && Array.isArray(value.nodes) && value.nodes.every(isNode)
}

/**
 * The graph in `file`, or `null` when there is no file. Throws
 * `UnreadableGraph` when there is a file and it is not a graph. Reading takes
 * no lock: the file is only ever replaced whole.
 */
export function readGraph(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new UnreadableGraph(`it could not be opened (${error.code ?? 'no reason given'})`)
  }
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new UnreadableGraph('it is not valid JSON')
  }
  if (!isGraph(value)) throw new UnreadableGraph('it is not a task graph this version of the harness wrote')
  return value
}

/**
 * Every graph file of the repository `repoName`: `{ file, record }` each, or
 * `{ file, error }` for one that cannot be read. Those of every folder the
 * repository is filed in are read, a mixed-case one made before names were
 * folded beside the lower-case one, the lower-case one first (`taskFiles()`).
 * `disk` stands in for the disk in a test.
 */
export function graphsOf(home, repoName, disk) {
  return taskFiles(home, 'graph', repoName, disk).map((file) => {
    try {
      return { file, record: readGraph(file) }
    } catch (error) {
      if (error instanceof UnreadableGraph) return { file, error }
      throw error
    }
  }).filter((each) => each.error || each.record)
}

/**
 * Every graph file of the repository of `ctx` (`repoContext()`, or the place
 * a `HARNESS-TASK` line named), however it is spelled: one repository is one
 * repository whatever letter case its owner and name are written in, and
 * with or without its host (Bear, 2026-11-14). A line that names `acme/shop`
 * and no host means the repository a checkout whose remote is
 * `github.com/acme/shop` files its graphs under, so a repository on a host
 * has those filed under its host and those filed with no host, and one whose
 * host nothing told has those filed with no host and under every host the
 * harness home files that owner and name under (`hostsHolding()`). Those
 * filed with no host come first, then each host's, by name. A repository with
 * no remote has those of its folder. `disk` stands in for the disk in a test;
 * which hosts there are is read from the disk itself.
 */
export function graphsOfRepository(home, ctx, disk) {
  if (!ctx.remote) return graphsOf(home, ctx.name, disk)
  const hosts = ctx.host ? [ctx.host] : hostsHolding(home, 'graph', ctx.remote).map((held) => held.host)
  return [null, ...hosts].flatMap((host) => graphsOf(home, host ? `${host}/${ctx.remote}` : ctx.remote, disk))
}

/** Who made a call, as it is stamped: the session and, for a subagent, its id and type. Never a person's name. */
export const stampOf = (by, now) => ({ at: now, session_id: by.session_id ?? null, agent_id: by.agent_id ?? null, agent_type: by.agent_type ?? null })

const shapeOf = ({ issue, title, files, depends_on, label }) => JSON.stringify({ issue, title, files, depends_on, label })

/**
 * Declare `nodes` as the graph of a task. `by` is the agent Claude Code said
 * made the call.
 *
 * A graph declared again keeps what happened to its tasks. A task that has
 * started stays in it with the files it owns and the tasks it depends on as
 * they were, and its label is only made stricter: what has run is not
 * reshaped after the fact. A graph a person closed is kept under `earlier`,
 * and the new one starts with nothing run. `closedBy` is the tool call of
 * the close a person was seen to approve, or `null`: a close no person
 * approved leaves the graph open, and is kept in it.
 *
 * Returns `{ record, outcome }`: `declared`, `redeclared` or `same`. Throws
 * `RefusedGraph`.
 */
export function declareGraph(file, { ctx, task, closedBy = null }, nodes, by, now = new Date().toISOString()) {
  return withLock(file, () => {
    const existing = readGraph(file)
    // Closed only by the close a person was seen to approve, which was read outside the lock (`isClosed()` in `graph-state.mjs`).
    const closed = Boolean(existing?.closed) && closedBy !== null && existing.closed.tool_use_id === closedBy
    const open = existing && !closed ? existing : null
    const kept = new Map((open?.nodes ?? []).map((node) => [node.issue, node]))
    for (const old of kept.values()) {
      if (!old.runs.length) continue
      const named = nodes.find((node) => node.issue === old.issue)
      const why = !named
        ? 'a declaration that leaves it out'
        : JSON.stringify(named.files) !== JSON.stringify(old.files)
          ? `a declaration that changes the files it owns (${old.files.map(quoted).join(', ')})`
          : JSON.stringify(named.depends_on) !== JSON.stringify(old.depends_on)
            ? 'a declaration that changes the tasks it depends on'
            : !asStrict(old.label, named.label)
              ? `a label that requires less than ${quoted(old.label)} does`
              : null
      if (why) throw new RefusedGraph(`${nodeLabel(old)} has started, so it keeps the shape it ran with, and ${why} is refused.`)
    }
    const merged = nodes.map((node) => {
      const old = kept.get(node.issue)
      const labels = old && old.label === node.label ? old.labels : [...(old?.labels ?? []), { label: node.label, ...stampOf(by, now) }]
      return { ...node, labels, runs: old?.runs ?? [] }
    })
    if (open && open.nodes.length === merged.length && open.nodes.every((node, at) => shapeOf(node) === shapeOf(merged[at]))) return { record: open, outcome: 'same' }
    const revision = (existing?.revision ?? 0) + 1
    const record = {
      schema: GRAPH_SCHEMA,
      revision,
      task: task.key,
      issue: task.issue,
      repo: ctx.name,
      branch: ctx.branch,
      // The revision it is declared at is its own: a close names it (`declaredRevision()`).
      declared: { ...stampOf(by, now), revision },
      closed: open?.closed ?? null,
      closes: open?.closes ?? [],
      nodes: merged,
      earlier: closed ? [...(existing.earlier ?? []), { ...existing, earlier: undefined }] : (existing?.earlier ?? []),
      updated_at: now,
    }
    writeJsonAtomic(file, record)
    return { record, outcome: open ? 'redeclared' : 'declared' }
  })
}

/** A change that was checked against a graph that has changed since. */
export class ChangedGraph extends Error {}

/**
 * Change the graph in `file` under its lock. `revision` is the revision of
 * the graph the change was checked against, outside the lock: a graph that
 * has changed since is left as it is, and `ChangedGraph` is thrown.
 * `apply(record, now)` changes the record in place and returns what the call
 * answers.
 */
export function changeGraph(file, revision, apply, now = new Date().toISOString()) {
  return withLock(file, () => {
    const record = readGraph(file)
    if (!record || (record.revision ?? 0) !== revision) throw new ChangedGraph('the task graph changed while the call was being checked')
    const answer = apply(record, now)
    record.revision = revision + 1
    record.updated_at = now
    writeJsonAtomic(file, record)
    return answer
  })
}

/** The last run of `node`, or `null` before its first. */
export const lastRun = (node) => node.runs.at(-1) ?? null

/** The pass that stands for `node`: the last pass of its last run, or `null`. */
export const standingPass = (node) => lastRun(node)?.passes.at(-1) ?? null

/**
 * The number of the pass that stands for `node`, as the reopen tool takes
 * it: its passes counted over all its runs, from 1, or `null` when none
 * stands. Passes are only ever added, so each has a number of its own, and
 * a pass again on the commit of an earlier one is a later number.
 */
export const passNumber = (node) => (standingPass(node) ? node.runs.reduce((count, run) => count + run.passes.length, 0) : null)

/**
 * The state of `node` as its runs record it (see the top of this file),
 * short of a reopen: whether one counts takes the transcript, and
 * `liveStatus()` in `graph-state.mjs` reads it.
 */
export function recordedState(node) {
  const run = lastRun(node)
  if (!run) return 'waiting'
  if (run.passes.length) return 'passed'
  if (run.failed) return 'failed'
  return 'running'
}

/** The node of `record` for `issue`, or `null`. */
export const nodeIn = (record, issue) => record.nodes.find((node) => node.issue === issue) ?? null

/**
 * Where every node of the graph `record` stands: `{ nodes, startable }`.
 * Each of `nodes` is `{ node, state, changed, lost, damaged, waitingFor }`, where
 * `waitingFor` are the tasks it depends on that have not passed; a task that
 * needs review has not. `startable` are the nodes that can start now:
 * waiting, reopened or failed, with every task they depend on passed.
 * `stateOf` gives the state of a node, or `{ state, changed, lost, damaged }` as
 * `liveStatus()` in `graph-state.mjs` does: by default as its runs record it.
 */
export function graphView(record, stateOf = recordedState) {
  const statuses = new Map(record.nodes.map((node) => {
    const found = stateOf(node)
    return [node.issue, typeof found === 'string' ? { state: found, changed: [], lost: false, damaged: null } : found]
  }))
  const nodes = record.nodes.map((node) => {
    const waitingFor = node.depends_on.filter((issue) => statuses.get(issue).state !== 'passed')
    return { node, ...statuses.get(node.issue), waitingFor }
  })
  const startable = nodes.filter(({ state, waitingFor }) => ['waiting', 'reopened', 'failed'].includes(state) && !waitingFor.length)
  return { nodes, startable }
}

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

/** How many changed files are named; the rest are counted. */
const CHANGED_SHOWN = 10

/**
 * What changed after the commit `pass` was recorded on, as a person reads
 * it: `"a" and "b" changed after commit abc1234, which it passed on`. `at` is
 * where the node stands (`liveStatus()` in `graph-state.mjs`): its
 * `changed`, `lost` and `damaged`.
 */
export function afterPass(pass, { changed, lost, damaged = null }) {
  if (lost) return `the commit it passed on, ${short(pass.commit)}, is not in the repository any more, so nothing it was verified on is there`
  if (damaged) return `whether its files changed after commit ${short(pass.commit)}, which it passed on, cannot be told: the record of which task the checkout ${tildify(damaged.root)} is filed under cannot be read (${damaged.why}), and that checkout may hold its work. The file is ${tildify(damaged.file)}, where no agent may write, and until a person puts it right or removes it from their own terminal, the work is taken as changed`
  const named = changed.slice(0, CHANGED_SHOWN).map(quoted)
  const rest = changed.length - named.length
  const files = rest ? `${named.join(', ')} and ${plural(rest, 'other file')}` : listed(named)
  return `${files} changed after commit ${short(pass.commit)}, which it passed on`
}

/**
 * The graph as a person or an agent reads it: the body of work it is filed
 * under, every task with its state, the commit its pass stands on, the files
 * it owns, its label and what that requires, what it depends on, then what
 * can start now and what waits. Every text an agent declared is quoted, and
 * said to be data.
 */
export function renderGraph(record, view) {
  const byIssue = new Map(record.nodes.map((node) => [node.issue, node]))
  const named = (issues) => listed(issues.map((issue) => nodeLabel(byIssue.get(issue))))
  const lines = [`Task graph of ${graphLabel(record)} in ${record.repo}: ${plural(record.nodes.length, 'task')}, declared ${record.declared.at} at revision ${declaredRevision(record)}, filed under ${quoted(graphName(record))}.`, '']
  if (view.unclosed) lines.push(`Not closed: a close was recorded at ${view.unclosed.at}, and it does not count: ${view.unclosed.why}.`, '')
  for (const { node, state, changed, lost, damaged, reopen, unproven } of view.nodes) {
    const run = lastRun(node)
    const pass = standingPass(node)
    lines.push(`${nodeLabel(node)}: ${state}`)
    if (state === 'running') lines.push(`  started ${run.started.at}${run.feedback ? `, again, with the feedback ${quoted(run.feedback)}` : ''}`)
    if (state === 'failed') lines.push(`  failed ${run.failed.at}, feedback ${quoted(run.failed.feedback)}`)
    // In full, and numbered: a reopen names the commit of the pass it reopens, and its number.
    if (pass) lines.push(`  passed on commit ${pass.commit}, ${pass.at}${pass.clean ? ', with a clean tree' : ''}, as pass ${passNumber(node)}`)
    if (state === 'reopened') lines.push(`  reopened ${reopen.at}, by a person at the prompt, with the reason ${quoted(reopen.reason)}`)
    if (unproven) lines.push(`  a reopen was recorded at ${unproven.at}, and it does not count: ${unproven.why}`)
    if (state === 'needs_review') lines.push(`  ${afterPass(pass, { changed, lost, damaged })}: its check reruns before it passes again, with the ${PASS_TOOL} tool`)
    lines.push(`  label ${node.label}: requires ${listed(requiredBy(node.label))}`)
    lines.push(`  owns ${node.files.map(quoted).join(', ')}`)
    lines.push(`  depends on ${node.depends_on.length ? named(node.depends_on) : 'nothing'}`)
  }
  lines.push('')
  if (view.startable.length) {
    lines.push('Can start now, all of them at once:')
    for (const { node } of view.startable) lines.push(`  ${nodeLabel(node)}`)
  } else lines.push('Nothing can start now.')
  const waiting = view.nodes.filter(({ state, waitingFor }) => ['waiting', 'reopened', 'failed'].includes(state) && waitingFor.length)
  if (waiting.length) {
    lines.push('', 'Waiting on other tasks:')
    for (const { node, waitingFor } of waiting) lines.push(`  ${nodeLabel(node)} waits for ${named(waitingFor)}`)
  }
  lines.push('', DECLARED_IS_DATA)
  return lines.join('\n')
}
