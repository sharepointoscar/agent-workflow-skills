#!/usr/bin/env node
/**
 * The receipt hook. Runs on `Stop` and `SubagentStop` and writes the task's
 * change receipt to `<harness home>/receipts/<host>/<owner>/<repo>/<task>.json`.
 *
 * It is an observer: whatever happens it exits 0 and prints nothing, so it can
 * never keep a turn from ending. A failure is one line in
 * `<harness home>/logs/errors.log`.
 *
 * Why both events. Claude Code hands a hook the last message of the agent that
 * is stopping, and at that moment the message has not reached the transcript
 * yet. So each agent's run is recorded when that agent stops. When the session
 * itself stops, every subagent transcript of the session is read again, which
 * completes any run that was recorded a line short and picks up any subagent
 * whose own stop was never seen, in whichever task's receipt it belongs.
 *
 * Which task a run belongs to is decided here, the same way at both events:
 *
 * 1. The `HARNESS-TASK` line that opens its prompt or brief names the task.
 * 2. A subagent with no line of its own is filed by the repository and branch
 *    its last commit landed in, when that is not the directory it ran in.
 * 3. A subagent with neither, working in the session's directory, follows
 *    the line that opens the session's first prompt.
 * 4. Otherwise the directory it worked in names the task, by its branch.
 *
 * A run filed by its directory is cut by branch: what it did on each branch
 * goes on that branch's task, so a session that changes branch leaves each
 * task only its own work. A run filed by a line or by its commits is whole.
 */

import { existsSync } from 'node:fs'
import { branchTip, repoContext, rollbackPoint, uncommittedCount, workTreeOf } from '../lib/git.mjs'
import { harnessHome, logError } from '../lib/home.mjs'
import { observe } from '../lib/hook.mjs'
import { buildRun, commitDirs, didWork, firstPromptOf, isReceipt, localize, mergeReceipt, receiptPath, rulesVersion, workedDirs } from '../lib/receipt.mjs'
import { readJson, withLock, writeJsonAtomic } from '../lib/store.mjs'
import { NoTask, TASK_LINE_FORMS, issueFromBranch, parseTaskLine, taskFor } from '../lib/task.mjs'
import { listSubagents } from '../lib/transcript.mjs'

let event = null

/**
 * The task of the place `ctx`, or `null` when nothing there names one, as on
 * a detached HEAD. That is not a failure of the hook: the reason is logged,
 * once for each place however many agents worked there, and nothing is filed.
 */
const notFiled = new Set()
function taskOf(ctx) {
  try {
    return taskFor(ctx)
  } catch (error) {
    if (!(error instanceof NoTask)) throw error
    if (!notFiled.has(ctx.root)) logError('receipt', error, { event, repository: ctx.name, root: ctx.root, note: 'no receipt was written for the work done here' })
    notFiled.add(ctx.root)
    return null
  }
}

/** Where work is filed when its directory names the task: `{ ctx, task }`, or `null`. */
function byPlace(ctx) {
  const task = ctx ? taskOf(ctx) : null
  return task ? { ctx, task } : null
}

/**
 * The `HARNESS-TASK` line that opens `text`, or `null` when it opens with
 * none. A first line that starts with `HARNESS-TASK` and is in neither form is
 * logged, once, and the work is filed as if the line were not there.
 */
const notInForm = new Set()
function taskLine(text, whose) {
  const line = parseTaskLine(text)
  if (!line?.malformed) return line
  if (!notInForm.has(line.malformed)) {
    logError('receipt', new Error(`the first line of ${whose} starts with HARNESS-TASK and is not in the form ${TASK_LINE_FORMS}. It was ignored: ${line.malformed}`), { event })
  }
  notInForm.add(line.malformed)
  return null
}

/** A repository is asked about once in a hook run, however many agents worked in it. */
const contexts = new Map()
function contextOf(root) {
  if (!contexts.has(root)) contexts.set(root, repoContext(root))
  return contexts.get(root)
}

/** How many checkouts are looked at to find the repository a line names. */
const MAX_CHECKOUTS = 24

/**
 * Where the work named by a `HARNESS-TASK` line is filed.
 *
 * The line names a repository, not a directory, so the checkout is looked for
 * among `dirs`, the directories the agent can be seen to have worked in, the
 * most telling first: the first one that is a checkout of the repository the
 * line names, in any letter case. Its branch and commit go on the receipt.
 * Among several, one whose branch names the line's issue, or is the line's
 * branch, is taken first.
 *
 * The host is the checkout's: a line names owner and name, and the remote of
 * the checkout says which host that is. A line that names a host itself is
 * matched only by a checkout on that host.
 *
 * When none is found the work is still filed, under the names as the line
 * spells them, and the receipt says no checkout was found. It is filed under
 * the host the line names; a line that names none leaves the host unknown,
 * and the work is filed by owner and name alone. For a branch that is not
 * checked out anywhere the agent worked, the commit is the branch's.
 */
function byLine(line, dirs) {
  const roots = [...new Set(dirs.map(workTreeOf).filter(Boolean))].slice(0, MAX_CHECKOUTS)
  const named = line.repo.toLowerCase()
  const isNamed = (ctx) => ctx && (ctx.remote ?? ctx.name).toLowerCase() === named && (line.host === undefined || ctx.host === line.host)
  const same = roots.map(contextOf).filter(isNamed)
  const unfound = {
    root: null,
    name: line.host ? `${line.host}/${line.repo}` : line.repo,
    host: line.host ?? null,
    remote: line.repo.includes('/') ? line.repo : null,
    branch: null,
    head: null,
  }
  if (line.issue !== undefined) {
    const ctx = same.find((c) => issueFromBranch(c.branch) === line.issue) ?? same[0] ?? unfound
    return { ctx, task: { key: String(line.issue), issue: line.issue, feature: null, branch: ctx.branch } }
  }
  const task = taskFor({ branch: line.branch })
  const ctx = same.find((c) => c.branch === line.branch) ?? (same[0] ? notCheckedOut(same[0], line.branch) : unfound)
  return { ctx, task }
}

/** The repository of `ctx` seen as its branch `branch`, which is not the one checked out there. */
function notCheckedOut(ctx, branch) {
  return { ...ctx, branch, head: branchTip(ctx.root, branch), left: true }
}

/**
 * Where a run is filed: a list of `{ ctx, task, run }`, one for each task it
 * worked on, empty when nothing names a task for it. `session` is what is
 * known of the session it belongs to: its directory `cwd`, that directory's
 * repository `ctx`, the task `line` of its first prompt, `startRoot`, the
 * work tree it started in, and `placeOf`, which gives the repository of a
 * directory.
 */
function filingsOf(built, isMain, session) {
  const whole = (filing) => (filing ? [{ ...filing, run: built.run }] : [])
  const dirs = [...workedDirs(built), session.cwd].filter(Boolean)
  const own = isMain ? session.line : taskLine(built.firstPrompt, "a subagent's brief")
  if (own) return whole(byLine(own, dirs))

  if (!isMain) {
    // No line of its own: the work tree its last commit landed in, when that
    // is not the one it ran in. What it did says more than a line it only
    // inherits from its session.
    const landed = commitDirs(built).map(workTreeOf).filter(Boolean).at(-1)
    if (landed && landed !== workTreeOf(built.cwd ?? session.cwd)) {
      const ctx = contextOf(landed)
      if (ctx?.branch) return whole({ ctx, task: taskFor(ctx) })
    }

    const here = !built.cwd || built.cwd === session.cwd || (session.ctx !== null && workTreeOf(built.cwd) === session.ctx.root)
    if (here && session.line) return whole(byLine(session.line, dirs))
  }
  const place = isMain ? session.ctx : session.placeOf(built.cwd)
  if (!place) return []
  // A subagent that ended outside any repository falls to the session's task, and is not in its work tree.
  const ranIn = isMain ? place.root : workTreeOf(built.cwd ?? session.cwd)
  return byBranch(built, place, ranIn === session.startRoot ? session.startRoot : null)
}

/**
 * A run filed by the directory `place`, cut by the branch that was checked
 * out there when each of its tool calls ran.
 *
 * The branch recorded on a transcript line is that of the work tree the
 * session started in, `startRoot`. A run in any other directory is not cut
 * (`startRoot` is `null` for it): it is filed whole under the branch checked
 * out in its place now, as git says.
 *
 * Each branch the run was on is filed as that branch is. Branches that name
 * one task are one entry in its receipt. A branch that is not the one checked
 * out now is recorded at its own commit. What was done on a detached HEAD
 * names no task and is not filed. A branch on which nothing was done gets no
 * entry, unless it is the only one.
 */
function byBranch(built, place, startRoot) {
  const now = place.branch ?? 'HEAD'
  const cut = startRoot !== null && place.root === startRoot ? built.split({ startRoot, nowBranch: now }) : null
  if (!cut || (cut.branches.length === 1 && cut.branches[0] === now)) {
    const filing = byPlace(place)
    return filing ? [{ ...filing, run: built.run }] : []
  }

  // An agent that did nothing on any branch, one that only answered, is filed where it ended.
  const worked = cut.branches.filter((branch) => cut.hasWork(new Set([branch])))
  const groups = new Map() // receipt file -> the branches filed there
  for (const branch of worked.length ? worked : [cut.final]) {
    const names = new Set([branch])
    const ctx = branch === now ? place : branch === 'HEAD' ? { ...place, branch: null, head: null, left: true } : notCheckedOut(place, branch)
    const filing = byPlace(ctx)
    if (!filing) continue
    const file = receiptPath(harnessHome(), ctx.name, filing.task.key)
    if (!groups.has(file)) groups.set(file, { ...filing, names })
    else groups.get(file).names.add(branch)
    // Of two branches that name one task, the receipt records the one checked out now, else the later.
    if (groups.get(file).ctx.left) groups.get(file).ctx = ctx
  }
  // What belongs to the run as a whole goes with the branch it ended on, or the last one it worked on.
  const filed = [...groups.values()]
  const last = filed.find(({ names }) => names.has(cut.final)) ?? filed.at(-1)
  return filed.map(({ ctx, task, names }) => ({ ctx, task, run: cut.runFor(names, names === last.names) }))
}

/** The session's own agent stopped: record its run and refresh its subagents'. */
function onStop(input) {
  const main = buildRun({
    transcriptPath: input.transcript_path,
    role: 'main',
    sessionId: input.session_id,
    agentType: input.agent_type || null,
    effort: input.effort?.level ?? null,
    lastMessage: input.last_assistant_message ?? null,
  })
  if (!main.found) throw new Error(`transcript not found: ${input.transcript_path}`)

  const ctx = repoContext(input.cwd)
  const session = { cwd: input.cwd, ctx, line: taskLine(main.firstPrompt, "the session's first prompt"), startRoot: workTreeOf(main.startCwd ?? input.cwd), placeOf: placer(input.cwd, ctx) }

  // One receipt per task: the session's own first, then one for each other
  // task a subagent of this session belongs to.
  const receipts = new Map()
  const file = ({ ctx, task, run }) => {
    const path = receiptPath(harnessHome(), ctx.name, task.key)
    if (!receipts.has(path)) receipts.set(path, { ctx, task, runs: [] })
    const receipt = receipts.get(path)
    // What one agent could not find, another may have: the checkout a line
    // names, or the branch as it is checked out now.
    if ((receipt.ctx.root === null && ctx.root !== null) || (receipt.ctx.left && !ctx.left && ctx.root !== null)) receipt.ctx = ctx
    receipt.runs.push(run)
  }
  filingsOf(main, true, session).forEach(file)
  for (const subagent of listSubagents(input.transcript_path)) {
    const built = buildRun({ transcriptPath: subagent.path, role: 'subagent', sessionId: input.session_id, agentId: subagent.agentId, agentType: subagent.agentType })
    if (built.found) filingsOf(built, false, session).forEach(file)
  }
  for (const receipt of receipts.values()) {
    // A session that did nothing but print the receipt leaves it as it was.
    if (receipt.runs.length === 1 && receipt.runs[0].role === 'main' && !didWork(receipt.runs[0])) continue
    save(receipt.ctx, receipt.task, receipt.runs)
  }
}

/** A subagent stopped: record its run under its task. */
function onSubagentStop(input) {
  if (!input.agent_id || !input.agent_transcript_path) throw new Error('SubagentStop arrived without agent_id or agent_transcript_path')

  const built = buildRun({
    transcriptPath: input.agent_transcript_path,
    role: 'subagent',
    sessionId: input.session_id,
    agentId: input.agent_id,
    agentType: input.agent_type || null,
    effort: input.effort?.level ?? null,
    lastMessage: input.last_assistant_message ?? null,
  })
  if (!built.found) throw new Error(`subagent transcript not found: ${input.agent_transcript_path}`)

  // The session's first prompt and the directory it started in are at the top
  // of its transcript: only that much of it is read.
  const first = input.transcript_path ? firstPromptOf(input.transcript_path) : { text: null, cwd: null }
  const session = {
    cwd: input.cwd,
    ctx: repoContext(input.cwd),
    line: taskLine(first.text, "the session's first prompt"),
    startRoot: workTreeOf(first.cwd ?? input.cwd),
    placeOf: (cwd) => (cwd && cwd !== input.cwd ? repoContext(cwd) : null) ?? session.ctx,
  }
  for (const { ctx, task, run } of filingsOf(built, false, session)) save(ctx, task, [run])
}

/**
 * Where the work of a subagent that ended in `cwd` is filed when the session
 * stops and nothing but its directory names its task: the repository context
 * to file it under, or `null` to leave it out.
 *
 * One that worked in the session's own directory belongs to the session's
 * task. One that worked elsewhere, in another worktree for instance, belongs
 * to whatever task that directory's branch names: the same answer its own stop
 * gives, so a subagent whose own stop was missed is not lost. A folder outside
 * any repository names no task, and the work falls to the session's. A
 * directory that is gone (a worktree Claude Code made for the subagent and has
 * removed since) can no longer say what it was: that subagent stays where its
 * own stop filed it.
 */
function placer(sessionCwd, sessionCtx) {
  const known = new Map([[sessionCwd, sessionCtx]])
  return (cwd) => {
    if (!cwd) return sessionCtx
    if (!known.has(cwd)) known.set(cwd, existsSync(cwd) ? (repoContext(cwd) ?? sessionCtx) : null)
    return known.get(cwd)
  }
}

/**
 * What git says of the place a receipt is for: the commit to roll back to and
 * how many files are uncommitted. Where no checkout was found, or the branch
 * is not the one checked out, the receipt says so instead of guessing.
 */
function gitFacts(ctx) {
  if (ctx.root === null) return { rollback: { sha: null, basis: 'no checkout of the repository named by the HARNESS-TASK line was found among the directories the agent worked in' }, uncommitted: null }
  if (ctx.left) return { rollback: ctx.head ? rollbackPoint(ctx.root, ctx.branch, ctx.head) : { sha: null, basis: 'the branch is not in the repository' }, uncommitted: null }
  return { rollback: rollbackPoint(ctx.root, ctx.branch), uncommitted: uncommittedCount(ctx.root) }
}

/** Fold the runs into the task's receipt on disk. */
function save(ctx, task, runs) {
  const file = receiptPath(harnessHome(), ctx.name, task.key)
  const facts = { rules: rulesVersion(), ...gitFacts(ctx), now: new Date().toISOString() }
  for (const run of runs) localize(run, ctx.root)

  const fresh = () => mergeReceipt(null, { ctx, task, runs, ...facts })
  const rebuilt = (error) => logError('receipt', error, { file, note: 'the existing receipt could not be read and was rebuilt from this stop' })

  withLock(file, () => {
    let existing = null
    try {
      existing = readJson(file)
      if (existing !== null && !isReceipt(existing)) throw new Error('the file is not a receipt this version of the harness wrote')
    } catch (error) {
      existing = null
      rebuilt(error)
    }
    if (existing === null) return writeJsonAtomic(file, fresh())

    let receipt
    try {
      receipt = mergeReceipt(existing, { ctx, task, runs, ...facts })
    } catch (error) {
      // Damage the check above cannot see, inside one of an entry's lists. A
      // receipt that cannot be added to is rebuilt like one that cannot be
      // read, or no later stop could ever write this task's receipt.
      rebuilt(error)
      receipt = fresh()
    }
    // A branch that is not checked out can only be told what its commit is,
    // not what is uncommitted on it. When its work is as the receipt already
    // has it, the receipt is left exactly as it was, with what was recorded
    // while the branch was checked out.
    if (ctx.left && JSON.stringify(receipt.agents) === JSON.stringify(existing.agents)) return
    writeJsonAtomic(file, receipt)
  })
}

// Last, once everything above is defined: this runs the hook and ends the process.
observe('receipt', (input) => {
  event = input.hook_event_name ?? null
  if (event === 'Stop') onStop(input)
  else if (event === 'SubagentStop') onSubagentStop(input)
})
