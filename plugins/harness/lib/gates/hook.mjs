/**
 * The gates hook, as a function: `hooks/gates.mjs` is this and nothing else.
 * What the hook is for, and which way it fails, is said there.
 *
 * It is a function so that the tests can start the same hook with the one
 * thing a test cannot have for real handed in. Nothing here reads an
 * environment variable or an argument of the process.
 */

import { startGitBudget } from '../git.mjs'
import { askToolCall, denyToolCall, guard, pass } from '../hook.mjs'
import { findingsFor } from './judge.mjs'
import { ownSettingsWrite } from './own-settings.mjs'
import { Settings } from './settings.mjs'
import { COMMAND_NOT_RUN, FILE_NOT_WRITTEN, answerFor } from './verdict.mjs'

/**
 * Read one tool call from stdin, answer it, and exit 0.
 *
 * `rootFile` is the root-owned settings file and `ownerOf` says who owns a
 * path: see `root-settings.mjs`. Left out, no such file is read, and no gate
 * can be softened.
 */
export function gatesHook(rootFile = null, ownerOf = undefined) {
  // Every git call the gates make counts against one budget, so the hook answers before Claude Code stops it.
  startGitBudget()
  guard('gates', (input) => {
    const cwd = input.cwd ?? process.cwd()
    const settings = new Settings(rootFile, ownerOf)
    const line = input.tool_name === 'Bash' ? input.tool_input?.command : null
    const { decision, reason } =
      typeof line === 'string'
        ? answerFor(findingsFor(line, cwd, settings), settings, COMMAND_NOT_RUN)
        : answerFor(ownSettingsWrite(input.tool_name, input.tool_input, cwd), settings, FILE_NOT_WRITTEN)
    if (decision === 'deny') return denyToolCall(reason)
    if (decision === 'ask') return askToolCall(reason)
    return pass()
  })
}
