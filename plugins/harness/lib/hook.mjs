/**
 * The contract between Claude Code and a hook script, in one place.
 *
 * Claude Code starts a hook as a child process, writes one JSON object to its
 * stdin and reads its exit code and stdout. Exit 0 lets the action proceed; on
 * `Stop` and `SubagentStop`, exit 2 or a `decision: "block"` on stdout sends
 * the agent back to work.
 */

import { readFileSync, writeSync } from 'node:fs'
import {
  antigravityEventOf,
  formatAntigravityOutput,
  isAntigravityInput,
  isFromAntigravity,
  normalizeAntigravityInput,
} from './antigravity.mjs'
import { logError } from './home.mjs'

/** The JSON object Claude Code or Antigravity wrote to this hook's stdin. Throws when it is not one. */
export function readHookInput() {
  const raw = readFileSync(0, 'utf8')
  let input
  try {
    input = JSON.parse(raw)
  } catch (error) {
    throw new Error(`hook input is not JSON: ${error.message}`)
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('hook input is not a JSON object')
  return isAntigravityInput(input) ? normalizeAntigravityInput(input) : input
}

/**
 * Run a hook that only records what happened.
 *
 * An observer can never hold Claude Code up. Whatever `handler` does, the
 * process exits 0 and prints nothing (or `{}` for Antigravity, which expects
 * a JSON object on stdout), and anything it throws goes to the error
 * log under the harness home. Use it for hooks whose failure must not cost the
 * person their turn; a hook that exists to refuse an action needs the opposite
 * guarantee and must not use this.
 */
export function observe(name, handler) {
  let event = null
  let fromAgy = false
  try {
    const input = readHookInput()
    fromAgy = isFromAntigravity(input)
    event = input.hook_event_name ?? null
    handler(input)
  } catch (error) {
    logError(name, error, { event })
  }
  if (fromAgy) print('{}')
  process.exit(0)
}

/*
 * What a hook that may refuse answers with. Each function returns the JSON
 * Claude Code reads from the hook's stdout, or `null` for nothing to say. A
 * handler run by `guard` returns one of them.
 */

/** Nothing to say: the action proceeds as if the hook were not there. */
export function pass() {
  return null
}

/**
 * Refuse a tool call. For `PreToolUse`. Claude Code does not run the call, in
 * any permission mode, and hands `reason` to the agent in place of a result.
 */
export function denyToolCall(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
}

/**
 * Let a tool call go ahead and say what is wrong with it. For `PreToolUse`.
 * The agent reads `message` beside the result of the call and the person is
 * shown it. It decides nothing about permission: a call that would have been
 * asked for is still asked for.
 */
export function warnToolCall(message) {
  return { systemMessage: message, hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: message } }
}

/**
 * Send an agent that is stopping back to work. For `Stop` and `SubagentStop`.
 * `reason` is the agent's next instruction. `guard` lets this happen once: see
 * there.
 */
export function sendBack(reason) {
  return { decision: 'block', reason }
}

/** Show the person `message` and hold nothing up. For any event. */
export function tellPerson(message) {
  return { systemMessage: message }
}

/**
 * Run a hook that may refuse.
 *
 * `handler` is given the hook's input and returns one of the answers above.
 * The process always exits 0: a refusal is in the answer, never in the exit
 * code. Two guarantees hold for every hook built on this, because a hook that
 * refuses must never be the reason a person cannot get on:
 *
 * - A hook that breaks lets the action proceed. Whatever `handler` throws, and
 *   input that cannot be read, goes to the error log under the harness home,
 *   and nothing is printed.
 * - A turn can always end. When Claude Code says the agent is already
 *   continuing because a stop hook sent it back (`stop_hook_active`), an
 *   answer that would send it back again is dropped.
 */
export function guard(name, handler) {
  let event = null
  let answer = null
  let fromAgy = false
  let rawAgyEvent = null
  try {
    const input = readHookInput()
    fromAgy = isFromAntigravity(input)
    rawAgyEvent = antigravityEventOf(input)
    event = input.hook_event_name ?? null
    answer = handler(input) ?? null
    if (answer?.decision === 'block' && input.stop_hook_active === true) answer = null
    if (fromAgy) {
      print(JSON.stringify(formatAntigravityOutput(answer, rawAgyEvent)))
    } else if (answer !== null) {
      print(JSON.stringify(answer))
    }
  } catch (error) {
    logError(name, error, { event })
    if (fromAgy) print(JSON.stringify(rawAgyEvent === 'PreToolUse' ? { decision: 'allow' } : {}))
  }
  process.exit(0)
}

/**
 * Write the answer to stdout, all of it, before the process exits. Written
 * straight to the descriptor: `process.stdout` may still hold text when
 * `process.exit` is called, and half an answer is not JSON.
 */
function print(text) {
  const bytes = Buffer.from(text, 'utf8')
  for (let sent = 0; sent < bytes.length; ) sent += writeSync(1, bytes, sent)
}

/**
 * Hold a tool call until a person approves it. For `PreToolUse`, and one of
 * the answers a handler run by `guard` returns. Claude Code asks the person in
 * any permission mode, bypass included, and shows them `reason` in the prompt.
 * In a run with nobody there to answer, the call is not made and the agent
 * reads `reason` in place of a result. A refusal from another hook wins over
 * this: Claude Code takes `deny` before `ask`.
 */
export function askToolCall(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } }
}
