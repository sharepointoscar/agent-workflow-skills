/**
 * The contract between Claude Code and a hook script, in one place.
 *
 * Claude Code starts a hook as a child process, writes one JSON object to its
 * stdin and reads its exit code and stdout. Exit 0 lets the action proceed; on
 * `Stop` and `SubagentStop`, exit 2 or a `decision: "block"` on stdout sends
 * the agent back to work.
 */

import { readFileSync } from 'node:fs'
import { logError } from './home.mjs'

/** The JSON object Claude Code wrote to this hook's stdin. Throws when it is not one. */
export function readHookInput() {
  const raw = readFileSync(0, 'utf8')
  let input
  try {
    input = JSON.parse(raw)
  } catch (error) {
    throw new Error(`hook input is not JSON: ${error.message}`)
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('hook input is not a JSON object')
  return input
}

/**
 * Run a hook that only records what happened.
 *
 * An observer can never hold Claude Code up. Whatever `handler` does, the
 * process exits 0 and prints nothing, and anything it throws goes to the error
 * log under the harness home. Use it for hooks whose failure must not cost the
 * person their turn; a hook that exists to refuse an action needs the opposite
 * guarantee and must not use this.
 */
export function observe(name, handler) {
  let event = null
  try {
    const input = readHookInput()
    event = input.hook_event_name ?? null
    handler(input)
  } catch (error) {
    logError(name, error, { event })
  }
  process.exit(0)
}
