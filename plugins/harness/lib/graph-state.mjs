/**
 * Where the nodes of a task graph stand now, and which node owns a file.
 *
 * What a node's runs record (`lib/graph.mjs`) is read against git here: a
 * node is found by the checkout filed under its task, and a file an agent is
 * about to change is matched against the files the nodes of every open graph
 * of its repository own.
 */

import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { inFiles, quoted } from './check.mjs'
import { changedSince } from './check-tree.mjs'
import { git, repoContext, workTreeOf } from './git.mjs'
import { personApproval } from './check-state.mjs'
import { CLOSE_TOOL, REOPEN_TOOL, declaredRevision, graphName, graphView, graphsOf, lastRun, passNumber, recordedState, short, standingPass } from './graph.mjs'
import { oneLine } from './state.mjs'
import { pinnedTask, unreadableCheckout } from './checkout.mjs'
import { taskFor } from './task.mjs'

/**
 * Every checkout of the repository `root` is part of: `{ path, head, branch }`
 * each, as `git worktree list` gives them, or `[]` when git cannot say.
 */
export function checkoutsOf(root) {
  const out = root ? git(root, 'worktree', 'list', '--porcelain') : null
  if (!out) return []
  return out.split(/\n\n+/).map((block) => {
    const entry = { path: null, head: null, branch: null }
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) entry.path = line.slice('worktree '.length)
      else if (line.startsWith('HEAD ')) entry.head = line.slice('HEAD '.length)
      else if (line.startsWith('branch refs/heads/')) entry.branch = line.slice('branch refs/heads/'.length)
    }
    return entry
  }).filter((entry) => entry.path)
}

/**
 * The checkout of the repository `root` is part of whose work is the task
 * `branch` names, as `{ path, unreadable }`. `path` is the one filed under
 * that task (`lib/checkout.mjs`), whatever is checked out in it now, else one
 * with `branch` checked out that is filed under no other task, else `null`. A
 * rename does not lose a node's checkout, and a checkout of another task that
 * checks out a branch of that name is not taken for it.
 *
 * When none is found filed under the task while the record of a checkout of
 * the repository cannot be read, `path` is `null` and `unreadable` is `{
 * file, why, root }` for that checkout, else `unreadable` is `null`. The
 * harness cannot tell whether that checkout is the one filed under the task,
 * whatever its branch is called now, so no checkout is taken for the task's
 * work by its branch: `workOf()` in `lib/graph-tools.mjs` refuses, and
 * `changedAfterPass()` takes the work as changed.
 */
export function checkoutSearch(root, branch) {
  let key = null
  try {
    key = taskFor({ branch }).key
  } catch {
    // A branch that names no task has no checkout filed under it.
  }
  const entries = checkoutsOf(root).map((entry) => ({ ...entry, filed: pinnedTask({ root: entry.path, branch: entry.branch }) }))
  const filed = key === null ? null : entries.find((entry) => entry.filed?.key === key)
  if (filed) return { path: filed.path, unreadable: null }
  for (const entry of entries) {
    const unreadable = entry.filed ? null : unreadableCheckout({ root: entry.path })
    if (unreadable) return { path: null, unreadable: { ...unreadable, root: entry.path } }
  }
  return { path: entries.find((entry) => entry.branch === branch && (!entry.filed || entry.filed.key === key))?.path ?? null, unreadable: null }
}

/** The task the checkout `ctx` is filed under, else the one its branch names, else `null`. */
function taskOfCheckout(ctx) {
  return pinnedTask(ctx) ?? (ctx.branch ? taskFor(ctx) : null)
}

/**
 * The files `node` owns that changed after the commit of the pass that
 * stands for it: `{ changed, lost, damaged }`. They are read in the checkout
 * filed under the task of the branch it passed on, whatever its branch is
 * called now, or else the checkout of that branch (`checkoutSearch()`),
 * committed or not, and new files git does not ignore; with no such
 * checkout, on that branch. `lost` says the commit it passed on
 * is not in the repository any more, so nothing can be compared with it. A
 * branch that is gone leaves nothing to compare, and nothing is said to have
 * changed. `damaged` is `{ file, why, root }` when no checkout is filed under
 * the task and the record of one of the repository's checkouts cannot be
 * read, else `null`: that checkout may hold its work, so nothing is compared,
 * in a checkout or on the branch, and the work is taken as changed until a
 * person puts the file right. `root` is any checkout of the repository.
 */
export function changedAfterPass(node, root) {
  const passed = standingPass(node)
  const none = { changed: [], lost: false, damaged: null }
  if (!passed?.commit || !passed.branch || !root) return none
  if (git(root, 'cat-file', '-e', `${passed.commit}^{commit}`) === null) return { ...none, lost: true }
  const found = checkoutSearch(root, passed.branch)
  // Which checkout holds its work is not known, so it is not looked for by its branch.
  if (found.unreadable) return { ...none, damaged: found.unreadable }
  const checkout = found.path
  let files
  if (checkout) files = changedSince(checkout, passed.commit)
  else {
    const branch = `refs/heads/${passed.branch}`
    if (git(root, 'rev-parse', '--verify', '--quiet', branch) === null) return none
    const out = git(root, 'diff', '--name-only', '--no-renames', '-z', passed.commit, branch)
    files = out === null ? null : out.split('\0').filter(Boolean)
  }
  if (files === null) return { ...none, lost: true }
  return { ...none, changed: files.filter((file) => inFiles(node.files, file)).sort() }
}

/**
 * Where `node` of the graph `record` stands now: `{ state, changed, lost, damaged, reopen,
 * unproven }`. It is the state its runs record (see the top of
 * `lib/graph.mjs`), except that a passed node a person reopened is
 * `reopened` (`reopen` is that reopen), and a passed node a file of which
 * changed after the commit it passed on, whose commit is gone, or whose
 * checkout is not known (`changedAfterPass()`), is `needs_review`: its check reruns before it
 * passes again. `unproven` is the last reopen recorded that does not count,
 * as `{ at, why }`. `root` is any checkout of the repository; without one,
 * nothing is compared with the commit it passed on.
 */
export function liveStatus(record, node, root) {
  const state = recordedState(node)
  if (state !== 'passed') return { state, changed: [], lost: false, damaged: null, reopen: null, unproven: null }
  const reopens = lastRun(node).reopens ?? []
  let unproven = null
  for (const reopen of [...reopens].reverse()) {
    const approval = reopenApproval(reopen, node, record)
    if (approval.counts) return { state: 'reopened', changed: [], lost: false, damaged: null, reopen, unproven: null }
    unproven ??= { at: reopen.at, why: approval.why }
  }
  const after = changedAfterPass(node, root)
  return { state: after.changed.length || after.lost || after.damaged ? 'needs_review' : 'passed', ...after, reopen: null, unproven }
}

/**
 * Whether a person approved, at the prompt, the one held call `stamp`
 * records, a call of `tool` that `did` something ("reopened it"): `{ counts,
 * why }`, by the rule an agreement to a check is held to
 * (`personApproval()` in `check-state.mjs`). The transcript it is read in is
 * the one Claude Code named for the agent that made the call, and those of
 * its subagents.
 */
export function approvedByPerson(stamp, tool, did) {
  const id = stamp?.tool_use_id
  if (typeof id !== 'string' || !id) return { counts: false, why: 'it names no tool call, so no transcript can show that a person approved it' }
  const transcripts = typeof stamp.transcript_path === 'string' && stamp.transcript_path ? [{ session_id: stamp.session_id ?? null, path: stamp.transcript_path }] : []
  return personApproval(transcripts, id, { tools: [tool], toolsSaid: `the ${tool} tool`, did, where: 'the transcript of the agent that made it' })
}

/** A commit as a transcript names it, shown only when it is one. */
const COMMIT = /^[0-9a-f]{7,64}$/

/** Text read off a transcript, on one line and cut short, to be quoted. */
const shown = (text) => {
  const line = oneLine(text)
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

/**
 * Whether the reopen recorded on `node` of the graph `record` counts:
 * `approvedByPerson()`, and the call the person approved is the reopen of a
 * task of this very graph, by the body of work it is filed under
 * (`graphName()`) and the revision it was declared at
 * (`declaredRevision()`), of this very node, with the reason recorded with
 * it, of the pass that stands for it now: by its commit, and by its number
 * counted over all the task's runs (`passNumber()`). The stamp is only read
 * off the graph file, so the transcript says in which graph the person
 * agreed to reopen which task, why, on which commit it had passed and as
 * which pass: a reopen approved for one pass, copied onto a later one, does
 * not count, even when the later one is on the same commit, nor copied onto
 * the task in another graph, or in a later graph of the same body of work,
 * where its passes are counted from 1 again.
 */
function reopenApproval(reopen, node, record) {
  const approval = approvedByPerson(reopen, REOPEN_TOOL, 'reopened it')
  if (!approval.counts) return approval
  const graph = approval.input?.graph
  const name = graphName(record)
  if (graph !== name) return { counts: false, why: `the tool call ${reopen.tool_use_id} a person approved reopened ${typeof graph === 'string' && graph.trim() ? `a task of the graph filed under ${quoted(shown(graph))}` : 'a task of no graph named by what it is filed under'}, not of the one filed under ${quoted(name)}` }
  const revision = approval.input?.revision
  const declared = declaredRevision(record)
  if (revision !== declared) return { counts: false, why: `the tool call ${reopen.tool_use_id} a person approved reopened a task of the graph filed under ${quoted(name)} ${Number.isInteger(revision) ? `as declared at revision ${revision}` : 'with no revision named'}, not as declared at revision ${declared}, which is this one` }
  const asked = approval.input?.node
  if (asked !== node.issue) return { counts: false, why: `the tool call ${reopen.tool_use_id} a person approved reopened ${Number.isInteger(asked) ? `#${asked}` : 'no task'}, not #${node.issue}` }
  const reason = typeof approval.input?.reason === 'string' ? oneLine(approval.input.reason) : null
  if (reason !== reopen.reason) return { counts: false, why: `the tool call ${reopen.tool_use_id} a person approved gave another reason than the one recorded with this reopen` }
  const commit = approval.input?.commit
  const standing = standingPass(node).commit
  if (commit !== standing) return { counts: false, why: `the tool call ${reopen.tool_use_id} a person approved reopened ${typeof commit === 'string' && COMMIT.test(commit) ? `its pass on commit ${short(commit)}` : 'no pass named by its commit'}, not the pass on commit ${short(standing)} that stands for it now` }
  const pass = approval.input?.pass
  const number = passNumber(node)
  if (pass !== number) return { counts: false, why: `the tool call ${reopen.tool_use_id} a person approved reopened ${Number.isInteger(pass) && pass > 0 ? `its pass ${pass}` : 'no pass named by its number'} on commit ${short(standing)}, not its pass ${number} on that commit, which stands for it now` }
  return approval
}

/**
 * Whether the close recorded on `record` counts: `approvedByPerson()`, and
 * the call the person approved is the close of this very graph, by the body
 * of work it is filed under (`graphName()`), as declared at the revision it
 * was declared at (`declaredRevision()`). The stamp is only read off the
 * graph file, so the transcript says which graph the person agreed to close:
 * a close approved for one graph, copied onto another, does not count, even
 * onto a later graph of the same body of work.
 */
function closeApproval(record) {
  const close = record.closed
  const approval = approvedByPerson(close, CLOSE_TOOL, 'closed it')
  if (!approval.counts) return approval
  const asked = approval.input?.graph
  const name = graphName(record)
  if (asked !== name) return { counts: false, why: `the tool call ${close.tool_use_id} a person approved closed ${typeof asked === 'string' && asked.trim() ? `the graph filed under ${quoted(shown(asked))}` : 'no graph named by what it is filed under'}, not the one filed under ${quoted(name)}` }
  const revision = approval.input?.revision
  const declared = declaredRevision(record)
  if (revision !== declared) return { counts: false, why: `the tool call ${close.tool_use_id} a person approved closed the graph filed under ${quoted(name)} ${Number.isInteger(revision) ? `as declared at revision ${revision}` : 'with no revision named'}, not as declared at revision ${declared}, which is this one` }
  return approval
}

/** Whether a person closed the graph `record`: its last close counts (`closeApproval()`). */
export const isClosed = (record) => Boolean(record?.closed) && closeApproval(record).counts

/** A close recorded on `record` that does not count, as `{ at, why }`, or `null`. */
function unclosedOf(record) {
  if (!record?.closed) return null
  const approval = closeApproval(record)
  return approval.counts ? null : { at: record.closed.at, why: approval.why }
}

/** The state of `node` of the graph `record` now, as `liveStatus()` reads it. */
export const liveState = (record, node, root) => liveStatus(record, node, root).state

/** Whether a node in `state` has passed and was not reopened, whether or not its files changed since: its label and its files are then as it passed. */
export const hasPassed = (state) => state === 'passed' || state === 'needs_review'

/** `graphView()` with every node as it is now, in the repository of the checkout `root`. */
export const liveView = (record, root) => ({ ...graphView(record, (node) => liveStatus(record, node, root)), unclosed: unclosedOf(record) })

/**
 * `path` as the file system names it, with every link on the way resolved:
 * the part of it that is there is resolved, and the rest, a file that does
 * not exist yet, is put back on. Git names the top of a checkout this way,
 * so a path is only compared with one named the same way. The system's own
 * resolution is used, which also gives each name the letter case the disk
 * keeps it in: on a disk that does not tell case apart, `SRC/total/index.mjs`
 * is `src/total/index.mjs`, and is owned as it is.
 */
export function realOf(path) {
  let there = path
  const rest = []
  while (!existsSync(there)) {
    const up = dirname(there)
    if (up === there) return path
    rest.unshift(basename(there))
    there = up
  }
  try {
    return join(realpathSync.native(there), ...rest)
  } catch {
    return path
  }
}

/** The checkout that holds `path`, a file that may not exist yet: the nearest folder above it that is there, and its work tree. */
function checkoutHolding(path) {
  let there = path
  while (!existsSync(there)) {
    const up = dirname(there)
    if (up === there) return null
    there = up
  }
  return workTreeOf(there)
}

/**
 * The nodes of the open graphs of the repository that holds `path` that own
 * it: `{ record, node, state, changed, lost, damaged, pass, file, ctx, ownCheckout, unreadable }`
 * each (`state`, `changed`, `lost` and `damaged` as `liveStatus()` gives them), where
 * `file` is the path from the top of the repository and `ownCheckout` says
 * whether the checkout that holds `path` is filed under the issue of the
 * node (`lib/checkout.mjs`), else on a branch named for it, where its own
 * work is done. When the record of that checkout cannot be read, which task
 * it is filed under is not known: `ownCheckout` is `null`, and `unreadable`
 * is `{ file, why, root }`, else `null`; it is not taken as a node's checkout
 * by its branch. `cache` keeps what git said of each checkout,
 * for the paths of one call. `[]` when the path is in no repository or the
 * repository has no graph.
 */
export function ownersOf(home, path, cache = new Map()) {
  const at = isAbsolute(path) ? path : null
  if (!at) return []
  const checkout = checkoutHolding(at)
  if (!checkout) return []
  if (!cache.has(checkout)) {
    const ctx = repoContext(checkout)
    const unreadable = ctx?.root ? unreadableCheckout(ctx, home) : null
    cache.set(checkout, ctx ? { ctx, graphs: graphsOf(home, ctx.name).filter((found) => found.record && !isClosed(found.record)), root: realOf(ctx.root), issue: unreadable ? null : (taskOfCheckout(ctx)?.issue ?? null), unreadable: unreadable && { ...unreadable, root: ctx.root } } : null)
  }
  const known = cache.get(checkout)
  if (!known || !known.graphs.length) return []
  const file = relative(known.root, realOf(resolve(at)))
  if (!file || file === '..' || file.startsWith(`..${sep}`) || isAbsolute(file)) return []
  const posix = file.split(sep).join('/')
  const owners = []
  for (const { record } of known.graphs) {
    for (const node of record.nodes) {
      if (inFiles(node.files, posix)) owners.push({ record, node, ...liveStatus(record, node, known.ctx.root), pass: standingPass(node), file: posix, ctx: known.ctx, ownCheckout: known.unreadable ? null : known.issue === node.issue, unreadable: known.unreadable })
    }
  }
  return owners
}
