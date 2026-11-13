/**
 * Which task each checkout is filed under.
 *
 * A checkout's task is named by HEAD's branch, and any agent can rename the
 * branch, check out another or detach HEAD in one command. Left at that, a
 * new name would be a new task: a fresh round count, a fresh check record
 * and work filed nowhere. So the first time the harness files work for a
 * checkout (`lib/rounds-hook.mjs`), it records the checkout and the task HEAD
 * names then, in `<harness home>/checkouts/<work tree>.json`: at the first
 * change a file tool makes to its work tree, the first shell command whose
 * line spells out a write into it, or the first turn end that counts a round
 * of repair for it, whichever comes first. A command that only reads, such
 * as `git status`, files nothing. The checkout is the
 * top of its work tree as the file system names it (`realpath`), made safe
 * as a file name.
 *
 * From then on the rounds, the checks, the task state, the receipts and the
 * task graph take a checkout's task from its record (`pinnedTask()`), not
 * from the name of HEAD's branch. A checkout with no record is named by its
 * branch, as before. Work done on a branch that is no longer checked out
 * when a turn ends is filed under that branch's task only when the checkout
 * was filed under it at some time (`leftFiledUnder()`).
 *
 * A `HARNESS-TASK` line names the task of the agent whose prompt or brief it
 * opens, and a checkout with no record is filed under it at that agent's
 * first change there. It does not win over a record: the line is written by
 * the agent that starts a subagent, so a line naming another task would be
 * the same rename by another route. Work it names in a checkout filed under
 * another task is filed under the checkout's (`lineFiledUnder()`).
 *
 * When HEAD, or the line of the agent making the change, names another task
 * than the record, the next change a file tool makes to the work tree is
 * held at the person's approval prompt, naming both. That is a branch
 * renamed for another issue or for none, another branch checked out, a
 * detached HEAD, or a line for another task. A branch named again for the
 * same issue is the same task. A person's approval of that one call, as
 * `personApproved()` reads it from the transcript:
 *
 *   for a branch or a line that names another task, moves the checkout to
 *   it; what the old task has, its rounds, check, state and receipts, is kept
 *   for a detached HEAD, which names no task, keeps the checkout's task and
 *   lets work go on there until HEAD is on a branch again
 *
 * The record, only ever added to but for `task` and `detached`:
 *
 *   task         the task the checkout is filed under: `{ key, issue,
 *                feature, branch }`, `branch` being the one HEAD was on
 *                when it was filed
 *   detached     whether a person let work go on with HEAD detached
 *   holds        each change held for a person, with the task it was held
 *                from and the one it would move to (`null` for a detached
 *                HEAD)
 *   moves        each move a person approved, with the call they approved
 *   transcripts  where the sessions that were held write, so an approval
 *                can be read from them later
 *
 * No agent may write into the folder (`lib/rounds-hook.mjs`), and no tool
 * takes the record or a checkout's task as an argument. A record that is
 * there and cannot be read is never taken as none and written over: that
 * would file the checkout under whatever HEAD is called now. Every change a
 * file tool makes to its work tree is held for a person, naming the file,
 * and a turn that ends there is sent back once (`lib/rounds-hook.mjs`),
 * until a person puts the file right or removes it.
 */

import { readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { AGREED_BY } from './check.mjs'
import { callRecordOf } from './check-evidence.mjs'
import { HELD, TO_AN_AGENT } from './check-hold.mjs'
import { personApproved } from './check-state.mjs'
import { harnessHome, logError, tildify } from './home.mjs'
import { NO_PERSON, repairParagraphs } from './rounds-hold.mjs'
import { taskLabel } from './state.mjs'
import { withLock, writeJsonAtomic } from './store.mjs'
import { NoTask, fileSafe, taskFor } from './task.mjs'

export const SCHEMA = 'harness-checkout/1'
/** The settled holds kept: a hold whose call has a result can no longer move anything. Unsettled ones are all kept. */
const SETTLED_HOLDS_MAX = 100
const TRANSCRIPTS_MAX = 50

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isTask = (task) => isPlainObject(task) && typeof task.key === 'string' && task.key !== ''

/** The folder the record of every checkout is kept in. No agent may write into it (`lib/rounds-hook.mjs`). */
export const checkoutsDir = (home) => join(home, 'checkouts')

/** The top of a work tree as the file system names it: every link resolved, and each name in the letter case the disk keeps it in. */
export function realRoot(root) {
  try {
    return realpathSync.native(root)
  } catch {
    return resolve(root)
  }
}

/** The file of the record of the checkout whose work tree is `root`. */
export function checkoutPath(home, root) {
  return join(checkoutsDir(home), `${fileSafe(realRoot(root))}.json`)
}

/** A record file that is there and is not the record of a checkout. */
export class UnreadableCheckout extends Error {}

/** Whether `value` is the record of a checkout this version wrote. */
export function isCheckout(value) {
  return (
    isPlainObject(value) &&
    value.schema === SCHEMA &&
    typeof value.root === 'string' &&
    isTask(value.task) &&
    typeof value.detached === 'boolean' &&
    ['holds', 'moves', 'transcripts'].every((key) => Array.isArray(value[key])) &&
    value.holds.every((hold) => isPlainObject(hold) && typeof hold.tool_use_id === 'string' && (hold.to === null || isTask(hold.to))) &&
    value.moves.every((move) => isPlainObject(move) && isTask(move.from) && isTask(move.to))
  )
}

/** The record in `file`, or `null` when there is none. Throws `UnreadableCheckout` when there is a file and it is not a record. */
export function readCheckout(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new UnreadableCheckout(`it could not be opened (${error.code ?? 'no reason given'})`)
  }
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new UnreadableCheckout('it is not valid JSON')
  }
  if (!isCheckout(value)) throw new UnreadableCheckout('it is not the record of a checkout this version of the harness wrote')
  return value
}

/** What is kept of a task from `taskFor()`. */
const kept = (task) => ({ key: task.key, issue: task.issue ?? null, feature: task.feature ?? null, branch: task.branch ?? null })

/** The task HEAD names in the checkout `ctx` (from `repoContext()`), or `null` on a detached HEAD. */
export const headTask = (ctx) => (ctx.branch ? kept(taskFor(ctx)) : null)

/**
 * What a change would be filed under against the record: `{ to, line }`, the
 * task the checkout would move to, and whether a `HARNESS-TASK` line named
 * it; or `{ to: null }` for a detached HEAD a person has not let work go on
 * with; or `null` when the change is the checkout's task's. `head` is HEAD's
 * task (`headTask()`), and `named` the task the line of the agent making the
 * change names, when it names this checkout's work, else `null`: the line
 * names it in place of HEAD. A branch named again for the same issue is the
 * same task: tasks are told apart by `key`.
 */
export function changeOf(record, head, named = null) {
  const wanted = named ? kept(named) : head
  if (wanted && wanted.key !== record.task.key) return { to: wanted, line: Boolean(named) }
  if (head) return null
  return record.detached ? null : { to: null }
}

/**
 * `record` brought up to date with the approvals the transcripts show, in
 * the order the changes were held, and with HEAD's task `head`. Returns `{
 * record, changed }`. Nothing is written here.
 */
export function settle(record, { head, transcripts, now }) {
  let task = record.task
  let detached = record.detached
  const moves = [...record.moves]
  let changed = false
  const holds = record.holds.map((hold) => {
    if (hold.settled_at) return hold
    const call = callRecordOf(transcripts, hold.tool_use_id)
    if (!call?.result) return hold
    changed = true
    const { approved, why } = personApproved(call, hold.tool_use_id)
    if (approved && hold.to && hold.to.key !== task.key) {
      moves.push({ from: task, to: hold.to, tool_use_id: hold.tool_use_id, session_id: hold.session_id ?? null, by: AGREED_BY, at: now })
      task = hold.to
      detached = false
    } else if (approved && !hold.to) detached = true
    return { ...hold, settled_at: now, released: approved, why: approved ? null : why }
  })
  // HEAD back on a branch of the checkout's task: a later detached HEAD is asked about again.
  if (detached && head && head.key === task.key) {
    detached = false
    changed = true
  }
  return { record: changed ? { ...record, task, detached, holds, moves } : record, changed }
}

/** The transcripts an approval of a held change is read from: the record's, and the one of the call being answered. */
const transcriptsOf = (record, transcriptPath) => [...record.transcripts, ...(transcriptPath ? [{ session_id: null, path: transcriptPath }] : [])]

/**
 * The record of the checkout `ctx`, brought up to date and written when it
 * changed: `{ file, record }`, `record` being `null` when the checkout has
 * none. `onUnreadable` is told when the file is there and is not a record:
 * `record` is then `null` too, and the file is left as it is.
 */
export function settleCheckout({ ctx, home = harnessHome(), transcriptPath = null, onUnreadable = () => {} }) {
  const file = checkoutPath(home, ctx.root)
  let told = false
  const read = () => {
    try {
      return readCheckout(file)
    } catch (error) {
      if (!(error instanceof UnreadableCheckout)) throw error
      if (!told) onUnreadable(error, file)
      told = true
      return null
    }
  }
  const stored = read()
  if (!stored) return { file, record: null }
  const head = headTask(ctx)
  const now = new Date().toISOString()
  const work = (record) => settle(record, { head, transcripts: transcriptsOf(record, transcriptPath), now })
  let found = work(stored)
  if (found.changed) {
    found = withLock(file, () => {
      const again = read()
      if (!again) return { record: null, changed: false }
      const done = work(again)
      if (done.changed) writeJsonAtomic(file, { ...done.record, updated_at: now })
      return done
    })
  }
  return { file, record: found.record }
}

/**
 * File the checkout `ctx` under the task HEAD names, or `task` when the line
 * of the agent making the change names one, when it has no record: the first
 * change made to its work tree. Returns the record, the one already there
 * when another call filed it first. Nothing is filed on a detached HEAD with
 * no line, which names no task, and nothing is written over a record that
 * cannot be read: `null` is returned for both.
 */
export function pinCheckout({ ctx, home = harnessHome(), task = null }) {
  const head = task ? kept(task) : headTask(ctx)
  if (!head) return null
  const file = checkoutPath(home, ctx.root)
  const there = () => {
    try {
      return readCheckout(file) ?? false
    } catch (error) {
      if (!(error instanceof UnreadableCheckout)) throw error
      return null
    }
  }
  // Filed already, as it is at most calls: no lock is taken to find that out.
  const found = there()
  if (found !== false) return found
  return withLock(file, () => {
    const again = there()
    if (again !== false) return again
    const now = new Date().toISOString()
    const record = { schema: SCHEMA, root: realRoot(ctx.root), repo: ctx.name, task: head, pinned_at: now, detached: false, holds: [], moves: [], transcripts: [], updated_at: now }
    writeJsonAtomic(file, record)
    return record
  })
}

/**
 * Keep the change `call` (`{ tool_use_id, tool, session_id, agent_id,
 * transcript_path }`), held for a person, in the record in `file`, with the
 * task `to` it would move the checkout to (`null` for a detached HEAD), so
 * that their answer can be read later.
 */
export function holdCheckout(file, call, to) {
  withLock(file, () => {
    let record
    try {
      record = readCheckout(file)
    } catch (error) {
      if (!(error instanceof UnreadableCheckout)) throw error
      return
    }
    if (!record) return
    const now = new Date().toISOString()
    const path = call.transcript_path
    const transcripts = typeof path === 'string' && path && !record.transcripts.some((known) => known.path === path) ? [...record.transcripts, { session_id: call.session_id ?? null, path }].slice(-TRANSCRIPTS_MAX) : record.transcripts
    const settled = new Set(record.holds.filter((hold) => hold.settled_at).slice(-SETTLED_HOLDS_MAX))
    const holds = [...record.holds.filter((hold) => !hold.settled_at || settled.has(hold)), { tool_use_id: call.tool_use_id, tool: call.tool ?? null, session_id: call.session_id ?? null, agent_id: call.agent_id ?? null, transcript_path: path ?? null, from: record.task, to, at: now }]
    writeJsonAtomic(file, { ...record, holds, transcripts, updated_at: now })
  })
}

/**
 * The task the checkout `ctx` is filed under, or `null` when it has no
 * record, for every reader of a checkout's task: the task HEAD names when it
 * is that task, so its branch is the one checked out now, else the record's.
 * `ctx` needs only `root` and `branch`. A record that cannot be read is
 * logged and taken as none here, and left as it is. The receipt then names
 * the checkout by its branch, and so does the graph where it looks for the
 * files a passed node changed since (`changedAfterPass()` in
 * `lib/graph-state.mjs`) and in its edit gate (`ownersOf()`). The check, the
 * state and the graph's tools never get that far: `placeOf()` in
 * `lib/state-place.mjs`, and `checkoutSearch()` in `lib/graph-state.mjs` where
 * the graph reads a node's work, ask `unreadableCheckout()` first and name no
 * task.
 */
export function pinnedTask(ctx, { home = harnessHome(), transcriptPath = null } = {}) {
  if (!ctx?.root) return null
  const { record } = settleCheckout({ ctx, home, transcriptPath, onUnreadable: (error, file) => logError('checkout', error, { file, note: 'the checkout was named by its branch here, the file is left as it is, and every change to its work is held for a person until the file is put right' }) })
  if (!record) return null
  const head = headTask(ctx)
  return head && head.key === record.task.key ? head : record.task
}

/**
 * The task the work done on a branch of the checkout `ctx` that is not
 * checked out now (`ctx.left`) is filed under: the branch's own task when the
 * checkout was filed under it at some time, before or after a move a person
 * approved, else the task the checkout is filed under. A branch switched to
 * and back from within one turn was never one a person filed the checkout
 * under, so its work is the checkout's. `null` when the checkout has no
 * record, or one that cannot be read, which is logged. The record is only
 * read here, not brought up to date.
 */
export function leftFiledUnder(ctx, { home = harnessHome() } = {}) {
  if (!ctx?.root) return null
  const file = checkoutPath(home, ctx.root)
  let record
  try {
    record = readCheckout(file)
  } catch (error) {
    if (!(error instanceof UnreadableCheckout)) throw error
    logError('checkout', error, { file, note: 'the work of a branch not checked out was named by its branch here, and the file is left as it is' })
    return null
  }
  if (!record) return null
  let own = null
  try {
    own = headTask(ctx)
  } catch (error) {
    if (!(error instanceof NoTask)) throw error
  }
  const filed = [record.task, ...record.moves.flatMap((move) => [move.from, move.to])]
  return own && filed.some((task) => task.key === own.key) ? own : record.task
}

/**
 * The task work a `HARNESS-TASK` line names as `task` is filed under in the
 * checkout `ctx`: the checkout's own when it is filed under another task, as
 * it is until a person moves it there, else the line's. `ctx` with no `root`
 * is no checkout, and the line's task stands.
 */
export function lineFiledUnder(ctx, task, options = {}) {
  if (!ctx?.root) return task
  const pinned = pinnedTask(ctx, options)
  return pinned && pinned.key !== task.key ? pinned : task
}

const labelOf = (task) => taskLabel({ task: task.key, issue: task.issue ?? null, branch: task.branch ?? null })
const roundsOf = (count) => `${count} round${count === 1 ? '' : 's'}`

/**
 * What approving a move releases: how many rounds of repair each task has
 * used, `rounds` being `{ limit, from, to }` with `from` and `to` a count, or
 * `null` for a task whose rounds file cannot be read.
 */
function releasedParagraph(was, now, { limit, from, to }) {
  const used = (count) => (count === 0 ? 'none' : String(count))
  const leaves =
    from === null
      ? `The rounds file of the task ${was} cannot be read, so how many of its limit of ${roundsOf(limit)} of repair it has used is not known`
      : `The task ${was} has used ${used(from)} of its limit of ${roundsOf(limit)} of repair${from >= limit ? ", so its next repair is a person's to allow" : ''}`
  const goes = to === null ? `the rounds file of the task ${now} cannot be read` : `the task ${now} has used ${used(to)}`
  return `${leaves}, and ${goes}.${to === 0 ? ` Approving this lets the work go on under ${now}, whose count starts from none.` : ''}`
}

/**
 * What a person reads at the prompt of a change in a checkout whose HEAD
 * names another task than the one it is filed under. `rounds` is what the
 * move releases (`releasedParagraph()`), or `null` when it is not known.
 */
export function heldMove({ from, to, repo, root, rounds = null, line = false }) {
  const was = labelOf(from)
  const now = labelOf(to)
  const names = line
    ? `the HARNESS-TASK line that opens the prompt or brief of the agent making this change names ${now}. An agent wrote that line, for itself or for a subagent it started, so a line does not move a checkout either`
    : `HEAD now names ${now}: its branch was renamed, or another branch was checked out in it`
  return [
    HELD,
    `The checkout ${tildify(root)} is filed under the task ${was} in ${repo}, and ${names}. A checkout's task is what its round limit, its check, its state and its receipts are kept under, so a new name does not start them over. Until a person moves the checkout, its work stays ${was}'s.`,
    ...(rounds ? [releasedParagraph(was, now, rounds)] : []),
    `Approve and the change goes ahead, and the checkout is filed under ${now} from now on. What ${was} has, its rounds, its check, its state and its receipts, is kept as it is. Decline, or leave it unanswered in a run with nobody there, and nothing is changed: the checkout stays ${was}'s, and its next change is asked about again.`,
    TO_AN_AGENT,
  ].join('\n\n')
}

/**
 * What a person reads at the prompt of a change in a checkout with HEAD
 * detached. `repair` is the task's rounds as the rounds hook found them,
 * when the change is also a repair past the limit, or `null`: one approval
 * answers both.
 */
export function heldDetached({ task, repo, root, repair = null }) {
  const label = labelOf(task)
  return [
    HELD,
    `HEAD is on no branch (a detached HEAD) in the checkout ${tildify(root)}, which is filed under the task ${label} in ${repo}. A detached HEAD names no task, so the work here is still ${label}'s: its round limit, its check, its state and its receipt go on as they were. A checkout does not leave its task without a person.`,
    `Approve and the change goes ahead under ${label}, and work goes on here with HEAD detached without asking again, until HEAD is on a branch again: a branch for another task is asked about as a move. Decline, or leave it unanswered in a run with nobody there, and nothing is changed.`,
    ...(repair ? repairParagraphs(repair) : []),
    repair ? NO_PERSON : TO_AN_AGENT,
  ].join('\n\n')
}

/** Why the record of the checkout `ctx` cannot be read, as `{ file, why }`, or `null` when it can or there is none. */
export function unreadableCheckout(ctx, home = harnessHome()) {
  const file = checkoutPath(home, ctx.root)
  try {
    readCheckout(file)
    return null
  } catch (error) {
    if (error instanceof UnreadableCheckout) return { file, why: error.message }
    throw error
  }
}

/** What a person reads at the prompt of a change in a checkout whose record cannot be read: `why` is what is wrong with the file. */
export function heldUnreadable({ file, why, repo, root }) {
  return [
    HELD,
    `The record of which task the checkout ${tildify(root)} in ${repo} is filed under cannot be read: ${why}. It is ${tildify(file)}, where no agent may write. A checkout's task is what its round limit, its check, its state and its receipts are kept under, so the harness does not take the checkout as filed under nothing and start it over under the name of its branch.`,
    'Approve and this one change goes ahead, and the next one is asked about again. The file is left as it is. To file the checkout again, put the file right or remove it from your own terminal: the checkout is then filed under the task HEAD names at its next change. Decline, or leave it unanswered in a run with nobody there, and nothing is changed.',
    TO_AN_AGENT,
  ].join('\n\n')
}

/** What an agent reads when its turn ends in a checkout whose record cannot be read. */
export function sentBackUnreadable({ file, why, repo, root }) {
  return `The harness cannot read the record of which task the checkout ${tildify(root)} in ${repo} is filed under: ${why}. It is ${tildify(file)}. Until a person puts it right or removes it, which task the work here belongs to is not known, so its round limit cannot be kept. Do not change, move or remove the file, and do not change the work again. End the turn saying that the record cannot be read and that it is waiting for a person.`
}

/** What a person is told when a turn sent back for a record that cannot be read ends anyway. */
export function toldPersonUnreadable({ file, why, repo, root }) {
  return `The record of which task the checkout ${tildify(root)} in ${repo} is filed under cannot be read: ${why}. It is ${tildify(file)}, where no agent may write. Until you put it right or remove it from your own terminal, every change a file tool makes there is held for you, and every turn that ends there is sent back once.`
}

/** The refusal of a call that would write where the record of each checkout is kept. */
export function deniedCheckoutWrite(what, dir) {
  return `Refused by the harness: ${what} would write into ${tildify(dir)}, where the harness keeps which task each checkout is filed under: the task its round limit, its check, its state and its receipts are kept under. No agent sets it, and no tool or argument sets it. A person moves a checkout to another task by approving the change the harness holds for them when HEAD names another task, or changes the record from their own terminal.`
}
