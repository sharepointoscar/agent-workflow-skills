#!/usr/bin/env node
/**
 * The receipt hook. Runs on `Stop` and `SubagentStop` and writes the task's
 * change receipt to `<harness home>/receipts/<repo>/<task>.json`.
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
 */

import { existsSync } from 'node:fs'
import { repoContext, rollbackPoint, uncommittedCount } from '../lib/git.mjs'
import { harnessHome, logError } from '../lib/home.mjs'
import { observe } from '../lib/hook.mjs'
import { buildRun, didWork, isReceipt, localize, mergeReceipt, receiptPath, rulesVersion } from '../lib/receipt.mjs'
import { readJson, withLock, writeJsonAtomic } from '../lib/store.mjs'
import { NoTask, taskFor } from '../lib/task.mjs'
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

/** The session's own agent stopped: record its run and refresh its subagents'. */
function onStop(input) {
  const ctx = repoContext(input.cwd)
  if (!ctx) return // not in a git repository: there is no task to file the work under
  const task = taskOf(ctx)

  const main = buildRun({
    transcriptPath: input.transcript_path,
    role: 'main',
    sessionId: input.session_id,
    agentType: input.agent_type || null,
    effort: input.effort?.level ?? null,
    lastMessage: input.last_assistant_message ?? null,
  })
  if (!main.found) throw new Error(`transcript not found: ${input.transcript_path}`)

  // One receipt per task: the session's own first, then one for each other
  // place a subagent of this session worked in.
  const own = task ? { ctx, task, runs: [main.run] } : null
  const receipts = new Map(own ? [[receiptPath(harnessHome(), ctx.name, task.key), own]] : [])
  const placeOf = placer(input.cwd, ctx)
  for (const subagent of listSubagents(input.transcript_path)) {
    const built = buildRun({ transcriptPath: subagent.path, role: 'subagent', sessionId: input.session_id, agentId: subagent.agentId, agentType: subagent.agentType })
    const place = built.found ? placeOf(built.cwd) : null
    const there = place ? taskOf(place) : null
    if (!there) continue
    const file = receiptPath(harnessHome(), place.name, there.key)
    if (!receipts.has(file)) receipts.set(file, { ctx: place, task: there, runs: [] })
    receipts.get(file).runs.push(built.run)
  }
  for (const receipt of receipts.values()) {
    // A session that did nothing but print the receipt leaves it as it was.
    if (receipt === own && own.runs.length === 1 && !didWork(main.run)) continue
    save(receipt.ctx, receipt.task, receipt.runs)
  }
}

/** A subagent stopped: record its run under the task of the directory it worked in. */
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

  const ctx = (built.cwd && built.cwd !== input.cwd ? repoContext(built.cwd) : null) ?? repoContext(input.cwd)
  const task = ctx ? taskOf(ctx) : null
  if (task) save(ctx, task, [built.run])
}

/**
 * Where the work of a subagent that ended in `cwd` is filed when the session
 * stops: the repository context to file it under, or `null` to leave it out.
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

/** Fold the runs into the task's receipt on disk. */
function save(ctx, task, runs) {
  const file = receiptPath(harnessHome(), ctx.name, task.key)
  const facts = {
    rules: rulesVersion(),
    rollback: rollbackPoint(ctx.root, ctx.branch),
    uncommitted: uncommittedCount(ctx.root),
    now: new Date().toISOString(),
  }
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
    writeJsonAtomic(file, receipt)
  })
}

// Last, once everything above is defined: this runs the hook and ends the process.
observe('receipt', (input) => {
  event = input.hook_event_name ?? null
  if (event === 'Stop') onStop(input)
  else if (event === 'SubagentStop') onSubagentStop(input)
})
