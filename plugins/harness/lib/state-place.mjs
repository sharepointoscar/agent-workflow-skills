/**
 * Which task's state an agent is working on: where what it records is filed,
 * and which record it is handed.
 *
 * The task is named the way the receipt names it, from the directory the
 * agent works in: the issue its branch is named for, else the feature number,
 * else the branch itself. A directory outside any repository, and a detached
 * HEAD, name no task.
 */

import { repoContext } from './git.mjs'
import { NoTask, taskFor } from './task.mjs'

/** A reason nothing can be filed for an agent. The message is one sentence, for the agent. */
export class NoPlace extends Error {
  name = 'NoPlace'
}

/**
 * The repository and task of an agent working in `cwd`: `{ ctx, task }`.
 * Throws `NoPlace` when nothing names a task there; `outcome` ends the
 * sentence that says so ("nothing was recorded").
 */
export function placeOf(cwd, outcome) {
  const ctx = repoContext(cwd)
  if (!ctx) throw new NoPlace(`This agent is not working inside a git repository and its prompt or brief does not start with a HARNESS-TASK line, so there is no task to keep state for and ${outcome}.`)
  try {
    return { ctx, task: taskFor(ctx) }
  } catch (error) {
    if (!(error instanceof NoTask)) throw error
    throw new NoPlace(`HEAD is on no branch (a detached HEAD) and this agent's prompt or brief does not start with a HARNESS-TASK line, so there is no task to keep state for and ${outcome}.`)
  }
}
