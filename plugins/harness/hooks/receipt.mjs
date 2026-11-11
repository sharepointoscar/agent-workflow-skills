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
 * whose own stop was never seen.
 */

import { repoContext, rollbackPoint, uncommittedCount } from '../lib/git.mjs'
import { harnessHome, logError } from '../lib/home.mjs'
import { observe } from '../lib/hook.mjs'
import { buildRun, didWork, localize, mergeReceipt, receiptPath, rulesVersion } from '../lib/receipt.mjs'
import { readJson, withLock, writeJsonAtomic } from '../lib/store.mjs'
import { taskFor } from '../lib/task.mjs'
import { listSubagents } from '../lib/transcript.mjs'

observe('receipt', (input) => {
  if (input.hook_event_name === 'Stop') onStop(input)
  else if (input.hook_event_name === 'SubagentStop') onSubagentStop(input)
})

/** The session's own agent stopped: record its run and refresh its subagents'. */
function onStop(input) {
  const ctx = repoContext(input.cwd)
  if (!ctx) return // not in a git repository: there is no task to file the work under
  const task = taskFor(ctx)

  const main = buildRun({
    transcriptPath: input.transcript_path,
    role: 'main',
    sessionId: input.session_id,
    agentType: input.agent_type || null,
    effort: input.effort?.level ?? null,
    lastMessage: input.last_assistant_message ?? null,
  })
  if (!main.found) throw new Error(`transcript not found: ${input.transcript_path}`)

  const runs = [main.run]
  const belongs = sameTask(input.cwd, ctx, task)
  for (const subagent of listSubagents(input.transcript_path)) {
    const built = buildRun({ transcriptPath: subagent.path, role: 'subagent', sessionId: input.session_id, agentId: subagent.agentId, agentType: subagent.agentType })
    if (built.found && belongs(built.cwd)) runs.push(built.run)
  }
  // A session that did nothing but print the receipt leaves it as it was.
  if (runs.length === 1 && !didWork(main.run)) return
  save(ctx, task, runs)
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
  if (!ctx) return
  save(ctx, taskFor(ctx), [built.run])
}

/**
 * Whether a subagent that worked in `cwd` belongs to this task. One that
 * worked in the session's own directory does. One that worked elsewhere, in
 * another worktree for instance, belongs to whatever task that directory's
 * branch names, and is filed there by its own stop.
 */
function sameTask(sessionCwd, ctx, task) {
  const known = new Map([[sessionCwd, true]])
  return (cwd) => {
    if (!cwd) return true
    if (!known.has(cwd)) {
      const other = repoContext(cwd)
      known.set(cwd, other !== null && other.name === ctx.name && taskFor(other).key === task.key)
    }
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

  withLock(file, () => {
    let existing = null
    try {
      existing = readJson(file)
    } catch (error) {
      logError('receipt', error, { file, note: 'the existing receipt could not be read and was rebuilt from this stop' })
    }
    writeJsonAtomic(file, mergeReceipt(existing, { ctx, task, runs, ...facts }))
  })
}
