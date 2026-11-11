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
 *
 * One task is one file. A line names an owner and a name, and the host is the
 * checkout's. Where an agent worked in no checkout and its line names no host,
 * the host is looked for (`withHost()`), and once the stop is filed, what the
 * same session left in another file of the same task is brought into line with
 * it (`settle()`).
 */

import { existsSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { branchTip, repoContext, rollbackPoint, uncommittedCount, workTreeOf } from '../lib/git.mjs'
import { foldersHolding, harnessHome, logError } from '../lib/home.mjs'
import { observe } from '../lib/hook.mjs'
import { buildRun, commitDirs, didWork, firstPromptOf, isReceipt, isSameRun, localize, mergeReceipt, receiptPath, rulesVersion, runKey, withAgents, workedDirs } from '../lib/receipt.mjs'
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
 * the host the line names; a line that names none leaves the host unknown
 * here, and `withHost()` looks for it. For a branch that is not checked out
 * anywhere the agent worked, the commit is the branch's.
 *
 * What is returned says it was `named` by a line: such work is filed whole,
 * in this one place.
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
    return { ctx, task: { key: String(line.issue), issue: line.issue, feature: null, branch: ctx.branch }, named: true }
  }
  const task = taskFor({ branch: line.branch })
  const ctx = same.find((c) => c.branch === line.branch) ?? (same[0] ? notCheckedOut(same[0], line.branch) : unfound)
  return { ctx, task, named: true }
}

/** The repository of `ctx` seen as its branch `branch`, which is not the one checked out there. */
function notCheckedOut(ctx, branch) {
  return { ...ctx, branch, head: branchTip(ctx.root, branch), left: true }
}

/** Whether nothing told the host of the repository a line names: it names an owner and a name, no host, and no checkout was found. */
const hostUnknown = (ctx) => ctx.root === null && ctx.host === null && ctx.remote !== null

/** Whether two filings are for one task of one owner and name, whatever the host and the letter case. */
const isSameTask = (a, b) => a.ctx.remote !== null && b.ctx.remote !== null && a.ctx.remote.toLowerCase() === b.ctx.remote.toLowerCase() && a.task.key === b.task.key

/** The agents this hook run files by a `HARNESS-TASK` line: each is filed whole, in one place. */
const filedByLine = new Set()

/**
 * A filing whose host nothing told, filed under the host that can be found
 * for it. One task must not end up in two files, so the host is looked for:
 *
 * 1. Among `others`, what the other agents of the session are filed under in
 *    this hook run: the host they found for the same repository and task, by
 *    a checkout or by a line that names it, when they found one and the same.
 *    A session started elsewhere is then filed with the subagent it sent into
 *    a checkout.
 * 2. In the harness home: the one host folder that already holds that owner
 *    and name, when exactly one does. The receipt says that is why.
 *
 * With neither, or when the session's agents found more than one host, the
 * filing is returned as it is: none is guessed, the work is filed by owner and
 * name alone, and the summary says the host is not known.
 */
function withHost(filing, others) {
  if (!hostUnknown(filing.ctx)) return filing
  const found = others.filter((other) => other.ctx.host !== null && isSameTask(other, filing))
  const hosts = new Set(found.map((other) => other.ctx.host))
  if (hosts.size > 1) return filing
  if (hosts.size === 1) return { ...filing, ctx: (found.find((other) => other.ctx.root !== null && !other.ctx.left) ?? found[0]).ctx }

  const held = foldersHolding(harnessHome(), 'receipts', filing.ctx.remote).filter((folder) => folder.host !== null)
  if (held.length !== 1) return filing
  return { ...filing, ctx: { ...filing.ctx, name: held[0].name, host: held[0].host, remote: held[0].remote, lookedUp: true } }
}

/**
 * The filings of a hook run as they are filed: each whose host nothing told
 * under the host found for it. The agents filed by a line are noted, for
 * `settle()`.
 */
function hosted(filings) {
  for (const filing of filings) if (filing.named) filedByLine.add(runKey(filing.run))
  return filings.map((filing) => withHost(filing, filings))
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
  const filings = filingsOf(main, true, session)
  for (const subagent of listSubagents(input.transcript_path)) {
    const built = buildRun({ transcriptPath: subagent.path, role: 'subagent', sessionId: input.session_id, agentId: subagent.agentId, agentType: subagent.agentType })
    if (built.found) filings.push(...filingsOf(built, false, session))
  }
  // An agent whose host nothing told goes where the others of its session are filed, or where the harness home says.
  hosted(filings).forEach(file)

  const saved = []
  for (const receipt of receipts.values()) {
    // A session that did nothing but print the receipt leaves it as it was.
    if (receipt.runs.length === 1 && receipt.runs[0].role === 'main' && !didWork(receipt.runs[0])) continue
    saved.push({ ...receipt, file: save(receipt.ctx, receipt.task, receipt.runs) })
  }
  settle(saved, input.session_id)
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
  const saved = hosted(filingsOf(built, false, session)).map(({ ctx, task, run }) => ({ ctx, task, runs: [run], file: save(ctx, task, [run]) }))
  settle(saved, input.session_id)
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
  if (ctx.root === null) {
    const basis = 'no checkout of the repository named by the HARNESS-TASK line was found among the directories the agent worked in'
    const under = ctx.lookedUp ? `; the line names no host, and the work is filed under ${ctx.host}, the one host the harness home holds the repository under` : ''
    return { rollback: { sha: null, basis: `${basis}${under}` }, uncommitted: null }
  }
  if (ctx.left) return { rollback: ctx.head ? rollbackPoint(ctx.root, ctx.branch, ctx.head) : { sha: null, basis: 'the branch is not in the repository' }, uncommitted: null }
  return { rollback: rollbackPoint(ctx.root, ctx.branch), uncommitted: uncommittedCount(ctx.root) }
}

/** Fold the runs into the task's receipt on disk, and say which file that is. */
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
  return file
}

/** What tells one file of a task from another, however its path is spelled: the folder it is in, and its name. */
function whichFile(file) {
  const folder = statSync(dirname(file))
  return `${folder.dev}:${folder.ino}/${basename(file)}`
}

/**
 * A receipt at `file` that this version wrote and that says its host (`null`
 * for none), or `null`. One written before receipts said their host is not
 * such a receipt: those files are left as they are.
 */
function receiptAt(file) {
  try {
    const value = readJson(file)
    return isReceipt(value) && Object.hasOwn(value, 'host') ? value : null
  } catch {
    return null
  }
}

/**
 * One task is one file. `saved` is what this hook run filed. The host of a
 * line that names none can become known later, or turn out to be another: so
 * once a stop is filed, the other files of the same owner, name and task (the
 * one without a host, and those under other hosts) are brought into line.
 *
 * - An agent this hook run filed is taken out of the file without a host:
 *   what is there is the same run as an earlier stop saw it, before its host
 *   was known. One filed by a `HARNESS-TASK` line is taken out of the files
 *   under other hosts too. A line files a run whole, in one place, so what is
 *   under another host is the same run as an earlier stop filed it: under the
 *   one host the harness home held then, or by a checkout that fitted the
 *   line less well. An agent filed by its directory or by its commits is
 *   never taken out of another host's file.
 * - When this hook run filed the session under one host for the task, what
 *   the session earlier filed without a host is carried there: the entries of
 *   its other agents move into the host's file. An entry the host's file has
 *   already is not written over. It is dropped from the host-less file when
 *   the two are the same, and left where it is when they differ: the next
 *   stop of that agent files it afresh and settles it.
 *
 * Only this session's entries are touched: another session in a file is not
 * this one's to move. A file left with no entry is removed. A file that does
 * not say its host is left alone.
 *
 * Nothing here can lose the stop, which is filed already: a failure is logged
 * and the files stay as they are, to be settled by a later stop.
 */
function settle(saved, sessionId) {
  const filed = new Map() // file -> the agents this hook run filed in it
  const filedIn = (file) => {
    const which = whichFile(file)
    if (!filed.has(which)) filed.set(which, new Set())
    return filed.get(which)
  }
  try {
    for (const { file, runs } of saved) for (const run of runs) filedIn(file).add(runKey(run))
  } catch (error) {
    return logError('receipt', error, { event, note: 'the stop is filed; the other files of its tasks were not looked at' })
  }

  for (const here of saved) {
    if (here.ctx.remote === null) continue
    try {
      const underHosts = saved.filter((other) => other.ctx.host !== null && isSameTask(other, here))
      const isTheHost = here.ctx.host !== null && underHosts.length === 1
      for (const folder of foldersHolding(harnessHome(), 'receipts', here.ctx.remote)) {
        const there = join(folder.dir, basename(here.file))
        if (!existsSync(there) || whichFile(there) === whichFile(here.file)) continue
        align(here, there, { mine: filedIn(here.file), theirs: filedIn(there), carries: isTheHost && folder.host === null, sessionId })
      }
    } catch (error) {
      logError('receipt', error, { event, file: here.file, note: 'the stop is filed; another file of the same task could not be brought into line with it' })
    }
  }
}

/**
 * Bring the receipt at `there` into line with `here`, which this hook run
 * filed: see `settle()`. `mine` and `theirs` are the agents this hook run
 * filed in each. With `carries`, the session's other entries in `there` move
 * into `here`, and both files are locked, always in the same order.
 */
function align(here, there, { mine, theirs, carries, sessionId }) {
  const now = new Date().toISOString()
  const work = () => {
    const from = receiptAt(there)
    if (!from || from.task !== here.task.key || typeof from.remote !== 'string' || from.remote.toLowerCase() !== here.ctx.remote.toLowerCase()) return
    const into = carries && from.host === null ? receiptAt(here.file) : null
    const has = new Map((into?.agents ?? []).map((run) => [runKey(run), run]))

    const moved = []
    const kept = from.agents.filter((run) => {
      const key = runKey(run)
      if (run.session_id !== sessionId || theirs.has(key)) return true
      if (mine.has(key)) return from.host !== null && !filedByLine.has(key)
      if (!into) return true
      if (has.has(key)) return !isSameRun(has.get(key), run)
      moved.push(run)
      return false
    })
    if (kept.length === from.agents.length) return

    if (moved.length) writeJsonAtomic(here.file, withAgents(into, [...into.agents, ...moved], now))
    if (kept.length) writeJsonAtomic(there, withAgents(from, kept, now))
    else unlinkSync(there)
  }

  if (!carries) return withLock(there, work)
  const [first, second] = [here.file, there].sort()
  withLock(first, () => withLock(second, work))
}

// Last, once everything above is defined: this runs the hook and ends the process.
observe('receipt', (input) => {
  event = input.hook_event_name ?? null
  if (event === 'Stop') onStop(input)
  else if (event === 'SubagentStop') onSubagentStop(input)
})
