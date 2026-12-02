/**
 * The repair rounds of a task, and the limit that hands the task to a person.
 *
 * A round is QA failing the work and the work changing after it. QA's fail
 * is what a verifying agent recorded through the check server
 * (`lib/check-tools.mjs`), which takes no result from an agent that edited
 * the work, and records it against a commit with a clean tree. The work
 * changed after it when a later fail was recorded against another commit, or
 * when the tree is no longer that commit, clean. Whoever made the change is a
 * builder in the check's terms: the check server takes no result from them
 * after it.
 *
 * The rounds are kept by the harness, per task, in
 * `<harness home>/rounds/<repo>/<task>.json`, and only ever added to:
 *
 *   rounds       each round counted, with the fails QA recorded for it
 *   holds        each change the hook held for a person, with the round it
 *                would start or go on with
 *   releases     each hold a person approved at the prompt: the round it
 *                gave the task
 *   transcripts  where the sessions that were held write, so an approval
 *                can be read from them later
 *
 * The count is the task's: a new session, a new subagent or a branch named
 * again for the same issue starts nothing over, and nor does a rename,
 * another branch or a detached HEAD, since a checkout keeps the task it was
 * filed under (`lib/checkout.mjs`). No tool sets it, and no agent may write
 * into the folder (`hooks/rounds.mjs`).
 *
 * The limit is 2 rounds. The root-owned settings file
 * (`lib/gates/root-settings.mjs`) may set it to any whole number of 0 or
 * more. The person-wide file and the repository's may lower it, as
 * `{ "rounds": { "limit": 1 } }`, and never raise it: an agent runs as the
 * account that can write them, and a higher limit is softening (`limitOf`).
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGREED_BY, UnreadableCheck, checkPath, readCheck } from './check.mjs'
import { callRecordOf } from './check-evidence.mjs'
import { personApproved } from './check-state.mjs'
import { readConfig } from './config.mjs'
import { readRootFile, softenedIn } from './gates/root-settings.mjs'
import { git } from './git.mjs'
import { harnessHome, tildify } from './home.mjs'
import { taskFolder } from './receipt-place.mjs'
import { withLock, writeJsonAtomic } from './store.mjs'
import { fileSafe } from './task.mjs'

export const SCHEMA = 'harness-rounds/1'
export const RESULT_SCHEMA = 'harness-rounds-result/1'
/** The rounds a task has before the next repair is a person's to allow. */
export const DEFAULT_LIMIT = 2
/** The settled holds kept: a hold whose call has a result can no longer release anything. Unsettled ones are all kept. */
const SETTLED_HOLDS_MAX = 100
const TRANSCRIPTS_MAX = 50

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The folder every task's rounds are kept under. No agent may write into it (`hooks/rounds.mjs`). */
export const roundsDir = (home) => join(home, 'rounds')

/**
 * The file of the rounds of one task, filed as its receipt and its state are
 * (`taskFolder()`): in lower case, where rounds counted in a mixed-case
 * folder before are still found. `disk` stands in for the disk in a test.
 */
export function roundsPath(home, repoName, taskKey, disk) {
  const file = `${fileSafe(taskKey)}.json`
  return join(taskFolder(home, 'rounds', repoName, file, disk), file)
}

/** A rounds file that is there and is not a record of rounds. */
export class UnreadableRounds extends Error {}

/** Whether `value` is a record of rounds this version wrote: its rounds numbered from 1, in order. */
export function isRounds(value) {
  return (
    isPlainObject(value) &&
    value.schema === SCHEMA &&
    ['rounds', 'holds', 'releases', 'transcripts'].every((key) => Array.isArray(value[key])) &&
    value.rounds.every((round, index) => isPlainObject(round) && round.round === index + 1 && Array.isArray(round.failures)) &&
    value.holds.every((hold) => isPlainObject(hold) && typeof hold.tool_use_id === 'string' && Number.isSafeInteger(hold.round)) &&
    value.releases.every((release) => isPlainObject(release) && Number.isSafeInteger(release.round))
  )
}

/** The rounds in `file`, or `null` when there is no file. Throws `UnreadableRounds` when there is one and it is not a record of rounds. */
export function readRounds(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new UnreadableRounds(`it could not be opened (${error.code ?? 'no reason given'})`)
  }
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new UnreadableRounds('it is not valid JSON')
  }
  if (!isRounds(value)) throw new UnreadableRounds('it is not a record of repair rounds this version of the harness wrote')
  return value
}

/** A task with no round, no hold and no release yet. */
export const emptyRounds = (ctx, task) => ({ schema: SCHEMA, repo: ctx.name, task: task.key, issue: task.issue ?? null, rounds: [], holds: [], releases: [], transcripts: [], updated_at: null })

/** What tells one recorded fail from another, wherever in the check it is kept. */
const failureId = (failure) => [failure.at, failure.check, failure.commit, failure.session_id, failure.agent_id].map((part) => part ?? '').join('|')

/**
 * Every fail QA recorded in the check `record`, the check as it is and every
 * check it replaced, oldest first: what a round is counted from. A check an
 * agent declared again keeps the fails recorded against the one before it,
 * so declaring again gives no round back.
 */
export function failuresOf(record) {
  if (!record) return []
  const recorded = [...(record.replaced ?? []).flatMap((old) => old?.verifications ?? []), ...(record.verifications ?? [])]
  const seen = new Set()
  const failures = []
  for (const verification of recorded) {
    if (verification?.result !== 'fail') continue
    const failure = {
      check: verification.check ?? null,
      note: verification.note ?? null,
      commit: verification.commit ?? null,
      at: verification.at ?? null,
      session_id: verification.session_id ?? null,
      agent_id: verification.agent_id ?? null,
      agent_type: verification.agent_type ?? null,
      evidence: verification.evidence ?? null,
    }
    const id = failureId(failure)
    if (seen.has(id)) continue
    seen.add(id)
    failures.push(failure)
  }
  return failures.sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')))
}

/** The fails no round was counted from yet, oldest first. */
export function pendingOf(record, failures) {
  const counted = new Set(record.rounds.flatMap((round) => round.failures.map(failureId)))
  return failures.filter((failure) => !counted.has(failureId(failure)))
}

/**
 * The commit the work tree of `root` is at and whether it is clean, as the
 * check server reads them for a result, or `null` when git gives no answer:
 * a change that cannot be seen is not counted yet.
 */
export function workTreeOf(root) {
  try {
    const status = git(root, 'status', '--porcelain')
    if (status === null) return null
    return { head: git(root, 'rev-parse', '--verify', '--quiet', 'HEAD'), clean: status === '' }
  } catch {
    return null
  }
}

/**
 * `record` brought up to date with the fails in `failures`, the work tree
 * `tree` (from `workTreeOf`, or `null` when it is not known) and the
 * approvals the transcripts show. Returns `{ record, open, changed }`: `open`
 * is the fails QA recorded that nothing has changed after yet, as `{ commit,
 * failures }`, or `null`. Nothing is written here.
 *
 * Fails recorded one after another against one commit are one round. Each
 * group of them is a round once a later fail is recorded against another
 * commit, or once the tree is not that commit, clean.
 */
export function advance(record, { failures, tree, transcripts, now }) {
  const groups = []
  for (const failure of pendingOf(record, failures)) {
    const last = groups.at(-1)
    if (last && last.commit === failure.commit) last.failures.push(failure)
    else groups.push({ commit: failure.commit, failures: [failure] })
  }

  const rounds = [...record.rounds]
  let open = null
  groups.forEach((group, index) => {
    const after = groups[index + 1]
    const round = { round: rounds.length + 1, commit: group.commit, failures: group.failures }
    if (after) rounds.push({ ...round, counted_at: after.failures[0].at, seen: 'failed-again' })
    else if (tree && (tree.head !== group.commit || !tree.clean)) rounds.push({ ...round, counted_at: now, seen: 'tree-changed' })
    else open = group
  })

  // A hold is settled once its call has a result: approved by a person for that one call, or not. Only an approval releases a round.
  const releases = [...record.releases]
  let settled = false
  const holds = record.holds.map((hold) => {
    if (hold.settled_at) return hold
    const call = callRecordOf(transcripts, hold.tool_use_id)
    if (!call?.result) return hold
    settled = true
    const { approved, why } = personApproved(call, hold.tool_use_id)
    if (approved && !releases.some((release) => release.round === hold.round)) releases.push({ round: hold.round, tool_use_id: hold.tool_use_id, session_id: hold.session_id ?? null, by: AGREED_BY, seen_at: now })
    return { ...hold, settled_at: now, released: approved, why: approved ? null : why }
  })

  const changed = rounds.length !== record.rounds.length || settled
  return { record: changed ? { ...record, rounds, holds, releases } : record, open, changed }
}

/**
 * Where the task stands against `limit`: `{ used, limit, next, held,
 * unreleased }`. `next` is the round a change to the work now belongs to:
 * the one after the last when QA has failed the work since, the last one
 * when it has not, and `null` before QA failed anything. `held` is whether
 * that change is a person's to allow. `unreleased` is each round counted past
 * the limit that no person released, made another way than a file tool.
 *
 * A round past the limit is allowed when a person released it, or a later
 * one: approving a held change, they were shown every round before it.
 */
export function standingOf(record, open, limit) {
  const used = record.rounds.length
  const allowed = (round) => round <= limit || record.releases.some((release) => release.round >= round)
  const next = open ? used + 1 : used > 0 ? used : null
  return { used, limit, next, held: next !== null && !allowed(next), unreleased: record.rounds.filter((round) => !allowed(round.round)).map((round) => round.round) }
}

/** `record` with the change of `hold` held for a person, for the round `round`. */
export function withHold(record, hold, round, now) {
  const transcripts = typeof hold.transcript_path === 'string' && hold.transcript_path && !record.transcripts.some((known) => known.path === hold.transcript_path) ? [...record.transcripts, { session_id: hold.session_id ?? null, path: hold.transcript_path }].slice(-TRANSCRIPTS_MAX) : record.transcripts
  const settled = record.holds.filter((known) => known.settled_at)
  const kept = new Set(settled.slice(-SETTLED_HOLDS_MAX))
  const holds = [...record.holds.filter((known) => !known.settled_at || kept.has(known)), { tool_use_id: hold.tool_use_id, round, tool: hold.tool ?? null, session_id: hold.session_id ?? null, agent_id: hold.agent_id ?? null, transcript_path: hold.transcript_path ?? null, at: now }]
  return { ...record, holds, transcripts }
}

const NAMED = { root: 'the root-owned settings', person: 'the person-wide settings', repo: "the repository's settings" }
const LOWERS = { person: 'The person-wide settings', repo: "A repository's settings" }

/**
 * The limit for the settings `person` and `repo` (each file's own object, as
 * `readConfig` gives it, or `null`), and `root`, the whole object of the
 * root-owned settings file when it counts, or `null`. `files` names the files
 * by the same keys, `files.root` the root-owned file's path, or `null` where
 * the system has none. Returns `{ limit, problems }`, with `problems` each
 * setting that was not used, as a sentence.
 *
 * The limit starts at 2, and `root` may set it to any whole number of 0 or
 * more. The person-wide and then the repository's settings may lower it, and
 * never raise it: an agent can write both, and a higher limit is softening.
 */
export function limitOf({ person = null, repo = null, root = null } = {}, files = {}) {
  let limit = DEFAULT_LIMIT
  const problems = []
  for (const [which, settings] of [['root', root], ['person', person], ['repo', repo]]) {
    if (!isPlainObject(settings) || !Object.hasOwn(settings, 'rounds')) continue
    const named = files[which] ? tildify(files[which]) : NAMED[which]
    const rounds = settings.rounds
    if (!isPlainObject(rounds)) {
      problems.push(`"rounds" in ${named} must be an object such as { "limit": 1 }, so it was ignored.`)
      continue
    }
    for (const key of Object.keys(rounds)) if (key !== 'limit') problems.push(`${named} has "rounds.${key}", which is not a setting, so it does nothing. The setting is "rounds.limit".`)
    if (!Object.hasOwn(rounds, 'limit')) continue
    const asked = rounds.limit
    // A number too large for JSON to hold reads as `Infinity`, which `JSON.stringify` would print as `null`, a value the person never wrote.
    if (!Number.isSafeInteger(asked) || asked < 0) problems.push(`${named} sets "rounds.limit" to ${typeof asked === 'number' && !Number.isFinite(asked) ? String(asked) : JSON.stringify(asked)}, which is not a whole number of 0 or more, so it was ignored.`)
    else if (which === 'root' || asked <= limit) limit = asked
    else problems.push(`${named} sets "rounds.limit" to ${asked}. ${LOWERS[which]} can lower the limit and never raise it, so the limit stays at ${limit}. ${softenedIn(files.root ?? null, process.platform, 'rounds')}`)
  }
  return { limit, problems }
}

/**
 * The limit for the place `cwd` is in, and the settings files that said
 * something that was not used. `root` is the root-owned settings file as
 * `readRootFile()` reads it; left out, none is read, and nothing raises the
 * limit. With no `cwd` only the root-owned file is read.
 */
export function roundsLimit(cwd, root = readRootFile(null)) {
  const { own, problems, files } = cwd ? readConfig(cwd) : { own: {}, problems: [], files: {} }
  const found = limitOf({ person: own.person ?? null, repo: own.repo ?? null, root: root.counts ? root.settings : null }, { ...files, root: root.file })
  return { limit: found.limit, problems: [...root.problems, ...problems, ...found.problems] }
}

/** The fails of the check of the task, or none when it has no check or the check cannot be read: the check hook says which. */
function checkFailures(home, ctx, task) {
  try {
    return failuresOf(readCheck(checkPath(home, ctx.name, task.key)))
  } catch (error) {
    if (error instanceof UnreadableCheck) return []
    throw error
  }
}

/**
 * The rounds of a task brought up to date, and written when they changed:
 * `{ file, record, open, standing, problems }`, or `null` for a task QA
 * never failed. `hold` is the change about to be made, `{ tool_use_id, tool,
 * session_id, agent_id, transcript_path }`, or `null`: when it is a person's
 * to allow, it is kept with the round it belongs to, under the same lock.
 * `onUnreadable` is told when the file is there and not a record of rounds:
 * the rounds are then counted again from the check's fails, and written over
 * it. `root` is the root-owned settings file as `readRootFile()` reads it.
 */
export function settleRounds({ ctx, task, transcriptPath = null, home = harnessHome(), root = readRootFile(null), hold = null, onUnreadable = () => {} }) {
  const file = roundsPath(home, ctx.name, task.key)
  const failures = checkFailures(home, ctx, task)
  // The file is read again under the lock before it is written: a damaged file is told of once for the call, not once for each read.
  let told = false
  const read = () => {
    try {
      return { record: readRounds(file), unreadable: false }
    } catch (error) {
      if (!(error instanceof UnreadableRounds)) throw error
      if (!told) onUnreadable(error, file)
      told = true
      return { record: null, unreadable: true }
    }
  }
  const stored = read()
  if (!stored.record && !stored.unreadable && !failures.length) return null

  const { limit, problems } = roundsLimit(ctx.root, root)
  const work = ({ record, unreadable }) => {
    const base = record ?? emptyRounds(ctx, task)
    const tree = pendingOf(base, failures).length && ctx.root ? workTreeOf(ctx.root) : null
    const transcripts = [...base.transcripts, ...(transcriptPath ? [{ session_id: null, path: transcriptPath }] : [])]
    const now = new Date().toISOString()
    const done = advance(base, { failures, tree, transcripts, now })
    const standing = standingOf(done.record, done.open, limit)
    const held = Boolean(hold && standing.held)
    const next = held ? withHold(done.record, hold, standing.next, now) : done.record
    return { record: next, open: done.open, standing, write: done.changed || held || unreadable, now }
  }

  let found = work(stored)
  if (found.write) {
    found = withLock(file, () => {
      const again = work(read())
      if (again.write) writeJsonAtomic(file, { ...again.record, updated_at: again.now })
      return again
    })
  }
  return { file, record: found.record, open: found.open, standing: found.standing, problems }
}

/**
 * What a task's receipt stores of its rounds (`mergeReceipt()` in
 * `lib/receipt.mjs`): `{ schema, used, limit, releases, unreleased, held }`.
 * `held` is whether the task waits for a person. Read only: nothing is
 * written, and no lock is taken. `root` is the root-owned settings file as
 * `readRootFile()` reads it, so the limit is the one the rounds hook holds.
 */
export function roundsResult({ ctx, task, transcriptPath = null, home = harnessHome(), root = readRootFile(null) }) {
  const stored = readRounds(roundsPath(home, ctx.name, task.key))
  const failures = checkFailures(home, ctx, task)
  const { limit } = roundsLimit(ctx.root, root)
  if (!stored && !failures.length) return { schema: RESULT_SCHEMA, used: 0, limit, releases: [], unreleased: [], held: false }
  const base = stored ?? emptyRounds(ctx, task)
  const tree = pendingOf(base, failures).length && ctx.root ? workTreeOf(ctx.root) : null
  const transcripts = [...base.transcripts, ...(transcriptPath ? [{ session_id: null, path: transcriptPath }] : [])]
  const { record, open } = advance(base, { failures, tree, transcripts, now: new Date().toISOString() })
  const standing = standingOf(record, open, limit)
  return {
    schema: RESULT_SCHEMA,
    used: standing.used,
    limit,
    releases: record.releases.map((release) => ({ round: release.round, tool_use_id: release.tool_use_id ?? null, seen_at: release.seen_at ?? null })),
    unreleased: standing.unreleased,
    held: standing.held || standing.unreleased.length > 0,
  }
}
