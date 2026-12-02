/**
 * Deterministic circuit breakers for the #25 fresh-pass Loop runner.
 *
 * Covers every breaker in Bear's 4-layer Loop specification:
 *   - wall-clock time (`maxWallMs`)
 *   - max passes / iterations (`maxPasses`)
 *   - cumulative turns (`maxTurns`)
 *   - cumulative tool calls (`maxToolCalls`)
 *   - cumulative tokens (`maxTokens`)
 *   - no-progress detector (`maxIdenticalCalls` across ALL tools + `maxNoProgressPasses`)
 *   - human approval gate hold (`waiting_for_person`)
 */

import { createHash } from 'node:crypto'
import { HELD } from './check-hold.mjs'

export const DEFAULT_LIMITS = Object.freeze({
  maxWallMs: 30 * 60 * 1000, // 30 minutes
  maxPasses: 5,
  maxTurns: 40,
  maxToolCalls: 150,
  maxTokens: 400_000,
  maxIdenticalCalls: 3,
  maxNoProgressPasses: 2,
})

/** Stable signature for any tool invocation (`name` + canonicalized JSON args). */
export function callSignature(call) {
  const name = typeof call?.name === 'string' ? call.name : ''
  const args = call?.args && typeof call.args === 'object' ? stableStringify(call.args) : String(call?.args ?? '')
  return createHash('sha256').update(`${name}\0${args}`).digest('hex').slice(0, 16)
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',') + '}'
}

/** Detect whether a pass output hit a harness human approval gate (`HELD`). */
export function hitApprovalGate(text) {
  if (typeof text !== 'string' || !text) return false
  return text.includes(HELD)
}

/**
 * Extract usage totals (`turns`, `toolCalls`, `tokens`, `calls`) from either a
 * headless CLI JSON result object or parsed transcript JSONL entries.
 */
export function extractPassMetrics(passResult) {
  let turns = Number(passResult?.turns) || 0
  let toolCalls = Number(passResult?.toolCalls) || 0
  let tokens = Number(passResult?.tokens) || 0
  const calls = Array.isArray(passResult?.calls) ? [...passResult.calls] : []

  const usage = passResult?.usage
  if (usage && typeof usage === 'object' && tokens === 0) {
    tokens =
      (Number(usage.input_tokens) || 0) +
      (Number(usage.output_tokens) || 0) +
      (Number(usage.cache_read_input_tokens) || 0) +
      (Number(usage.cache_creation_input_tokens) || 0) +
      (Number(usage.total_tokens) || 0)
    if (usage.total_tokens) tokens = Number(usage.total_tokens) || tokens
  }

  if (Array.isArray(passResult?.transcriptEntries)) {
    let tTurns = 0
    let tTools = 0
    let tTokens = 0
    for (const entry of passResult.transcriptEntries) {
      const msg = entry?.message
      if (!msg || typeof msg !== 'object') continue
      if (msg.role === 'assistant') tTurns++
      if (msg.usage && typeof msg.usage === 'object') {
        tTokens +=
          (Number(msg.usage.input_tokens) || 0) +
          (Number(msg.usage.output_tokens) || 0) +
          (Number(msg.usage.cache_read_input_tokens) || 0) +
          (Number(msg.usage.cache_creation_input_tokens) || 0)
      }
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block?.type === 'tool_use') {
            tTools++
            calls.push({ name: block.name, args: block.input })
          }
        }
      }
    }
    if (turns === 0) turns = tTurns
    if (toolCalls === 0) toolCalls = tTools
    if (tokens === 0) tokens = tTokens
  }

  if (toolCalls === 0 && calls.length > 0) toolCalls = calls.length
  return { turns, toolCalls, tokens, calls }
}

/**
 * Evaluate all circuit breakers after a pass completes (or before starting the
 * next pass). Returns `null` when the loop may continue, or `{ status, breaker, reason }`.
 */
export function checkBreakers(state, limits = DEFAULT_LIMITS) {
  const cfg = { ...DEFAULT_LIMITS, ...limits }

  if (state.waitingForPerson) {
    return {
      status: 'waiting_for_person',
      breaker: 'waiting_for_person',
      reason: 'A headless pass hit a harness approval gate and requires human approval before continuing.',
    }
  }

  if (cfg.maxWallMs > 0 && state.elapsedMs >= cfg.maxWallMs) {
    return {
      status: 'stopped',
      breaker: 'max_wall_ms',
      reason: `Wall-clock limit reached (${state.elapsedMs}ms >= ${cfg.maxWallMs}ms).`,
    }
  }

  if (cfg.maxTurns > 0 && state.totals.turns >= cfg.maxTurns) {
    return {
      status: 'stopped',
      breaker: 'max_turns',
      reason: `Turn cap reached (${state.totals.turns} >= ${cfg.maxTurns}).`,
    }
  }

  if (cfg.maxToolCalls > 0 && state.totals.toolCalls >= cfg.maxToolCalls) {
    return {
      status: 'stopped',
      breaker: 'max_tool_calls',
      reason: `Tool-call cap reached (${state.totals.toolCalls} >= ${cfg.maxToolCalls}).`,
    }
  }

  if (cfg.maxTokens > 0 && state.totals.tokens >= cfg.maxTokens) {
    return {
      status: 'stopped',
      breaker: 'max_tokens',
      reason: `Token cap reached (${state.totals.tokens} >= ${cfg.maxTokens}).`,
    }
  }

  if (cfg.maxIdenticalCalls > 0 && state.repeatedCall) {
    return {
      status: 'stopped',
      breaker: 'no_progress',
      reason: `No progress: tool "${state.repeatedCall.name}" was invoked ${state.repeatedCall.count} times with identical arguments (limit ${cfg.maxIdenticalCalls}).`,
    }
  }

  if (cfg.maxNoProgressPasses > 0 && state.noProgressStreak >= cfg.maxNoProgressPasses) {
    return {
      status: 'stopped',
      breaker: 'no_progress',
      reason: `No progress across ${state.noProgressStreak} consecutive passes (unchanged working tree and check failure).`,
    }
  }

  if (cfg.maxPasses > 0 && state.passes.length >= cfg.maxPasses) {
    return {
      status: 'stopped',
      breaker: 'max_passes',
      reason: `Max pass limit reached (${state.passes.length} >= ${cfg.maxPasses}).`,
    }
  }

  return null
}

/** Update repeated identical `(tool, args)` detector across all tools. */
export function trackRepeatedCalls(callCounts, calls, maxIdenticalCalls) {
  if (!Array.isArray(calls)) return null
  for (const call of calls) {
    const sig = callSignature(call)
    const next = (callCounts.get(sig) || 0) + 1
    callCounts.set(sig, next)
    if (maxIdenticalCalls > 0 && next >= maxIdenticalCalls) {
      return { name: call?.name || 'unknown', count: next, signature: sig }
    }
  }
  return null
}
