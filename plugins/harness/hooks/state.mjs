#!/usr/bin/env node
/**
 * The state hook. Runs on `SessionStart` and puts the recorded state of the
 * current branch's task into the session's context, so a new session inherits
 * the record instead of a retelling: the step the work is on, the decisions
 * made, what failed and what is waiting for approval.
 *
 * Claude Code runs `SessionStart` when a session starts, is resumed or forked,
 * after `/clear`, and after its context was compacted. The hook answers all of
 * them the same way, because in each the state is either missing from the
 * context or may have changed since it was put there.
 *
 * It can never keep a session from starting. Whatever happens it exits 0. A
 * branch with no state file adds nothing and logs nothing. A state file that
 * cannot be read is not passed over in silence, which would look like no
 * state at all: the agent is told the file could not be read. Any other
 * failure is one line in `<harness home>/logs/errors.log`.
 *
 * Unlike the receipt hook this one prints, so it does not use `observe()`. It
 * does not call `process.exit()` either: the process ends by itself once the
 * context has been written out whole.
 */

import { fileURLToPath } from 'node:url'
import { repoContext } from '../lib/git.mjs'
import { harnessHome, logError } from '../lib/home.mjs'
import { readHookInput } from '../lib/hook.mjs'
import { UnreadableState, readState, renderContext, renderUnreadable, statePath } from '../lib/state.mjs'
import { taskFor } from '../lib/task.mjs'

/** The state command that ships beside this hook, which the context tells the agent how to run. */
const COMMAND = fileURLToPath(new URL('../scripts/state.mjs', import.meta.url))

/** The text to put into the context of the session starting in `cwd`, or `null` for nothing. */
function stateContext(cwd) {
  const ctx = repoContext(cwd)
  if (!ctx) return null // not in a git repository: there is no task to have state
  const task = taskFor(ctx)
  const file = statePath(harnessHome(), ctx.name, task.key)
  try {
    const state = readState(file)
    return state ? renderContext(state, { command: COMMAND }) : null
  } catch (error) {
    if (!(error instanceof UnreadableState)) throw error
    logError('state', error, { event: 'SessionStart', file })
    return renderUnreadable({ ctx, task, file, reason: error.message, command: COMMAND })
  }
}

let event = null
try {
  // A reader that goes away early must not turn into a crash.
  process.stdout.on('error', () => {})
  const input = readHookInput()
  event = input.hook_event_name ?? null
  const additionalContext = event === 'SessionStart' ? stateContext(input.cwd) : null
  if (additionalContext) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }))
} catch (error) {
  logError('state', error, { event })
}
