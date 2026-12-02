/**
 * #24 · Per-call context window measurement.
 *
 * Reads a Claude Code or Antigravity `transcript.jsonl` and measures, for
 * every assistant call, how much of the context window was used (from
 * `message.usage` when present, else estimated from character counts) and
 * which tool outputs / turns consumed the most space.
 *
 * Per Bear's 2026-11-13 decision: token counts are reported; cost and price
 * figures stay out.
 */

import { existsSync, readFileSync } from 'node:fs'

export const DEFAULT_WINDOW_TOKENS = 200_000
export const DEFAULT_WARN_RATIO = 0.70
export const DEFAULT_CRITICAL_RATIO = 0.85

/** Conservative token estimate when `message.usage` is absent (~4 chars/token). */
export function estimateTokens(text) {
  if (!text) return 0
  return Math.ceil(String(text).length / 4)
}

function contentChars(content) {
  if (typeof content === 'string') return content.length
  if (!Array.isArray(content)) return 0
  let total = 0
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (typeof block.text === 'string') total += block.text.length
    else if (typeof block.content === 'string') total += block.content.length
    else if (Array.isArray(block.content)) total += contentChars(block.content)
    else if (block.input !== undefined) total += JSON.stringify(block.input).length
  }
  return total
}

/**
 * Parse a transcript JSONL file and return per-call window measurements,
 * category breakdown, and largest tool-output consumers.
 */
export function measureTranscript(transcriptPath, { windowTokens = DEFAULT_WINDOW_TOKENS } = {}) {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return {
      transcriptPath: transcriptPath || '',
      exists: false,
      windowTokens,
      calls: [],
      peakInputTokens: 0,
      peakRatio: 0,
      totalOutputTokens: 0,
      breakdown: { userTokens: 0, assistantTokens: 0, toolResultTokens: 0, systemTokens: 0 },
      topToolOutputs: [],
    }
  }

  const lines = readFileSync(transcriptPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)

  const toolNamesById = new Map()
  const toolOutputs = []
  const calls = []
  const breakdown = { userTokens: 0, assistantTokens: 0, toolResultTokens: 0, systemTokens: 0 }

  let runningEstimatedContext = 0
  let callIndex = 0
  let peakInputTokens = 0
  let totalOutputTokens = 0

  for (const line of lines) {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const msg = entry?.message || entry
    if (!msg || typeof msg !== 'object') continue

    const role = msg.role
    const chars = contentChars(msg.content)

    if (role === 'system') {
      const tok = estimateTokens('x'.repeat(chars))
      breakdown.systemTokens += tok
      runningEstimatedContext += tok
      continue
    }

    if (role === 'user') {
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block?.type === 'tool_result') {
            const c = contentChars(block.content)
            const tok = Math.ceil(c / 4)
            breakdown.toolResultTokens += tok
            runningEstimatedContext += tok
            toolOutputs.push({
              toolUseId: block.tool_use_id || null,
              tool: toolNamesById.get(block.tool_use_id) || 'tool_result',
              chars: c,
              estimatedTokens: tok,
            })
          } else {
            const c = contentChars([block])
            const tok = Math.ceil(c / 4)
            breakdown.userTokens += tok
            runningEstimatedContext += tok
          }
        }
      } else {
        const tok = Math.ceil(chars / 4)
        breakdown.userTokens += tok
        runningEstimatedContext += tok
      }
      continue
    }

    if (role === 'assistant') {
      callIndex++
      const toolsCalled = []
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block?.type === 'tool_use') {
            if (block.id && block.name) toolNamesById.set(block.id, block.name)
            toolsCalled.push(block.name || 'unknown')
          }
        }
      }

      const usage = msg.usage && typeof msg.usage === 'object' ? msg.usage : null
      const measuredInput = usage
        ? (Number(usage.input_tokens) || 0) +
          (Number(usage.cache_read_input_tokens) || 0) +
          (Number(usage.cache_creation_input_tokens) || 0)
        : 0
      const measuredOutput = usage ? Number(usage.output_tokens) || 0 : 0

      const inputTokens = measuredInput > 0 ? measuredInput : runningEstimatedContext
      const outputTokens = measuredOutput > 0 ? measuredOutput : Math.ceil(chars / 4)
      const source = measuredInput > 0 ? 'usage' : 'estimated'

      breakdown.assistantTokens += outputTokens
      runningEstimatedContext = inputTokens + outputTokens
      totalOutputTokens += outputTokens
      if (inputTokens > peakInputTokens) peakInputTokens = inputTokens

      calls.push({
        call: callIndex,
        source,
        inputTokens,
        outputTokens,
        windowRatio: windowTokens > 0 ? Number((inputTokens / windowTokens).toFixed(4)) : 0,
        toolsCalled,
      })
    }
  }

  toolOutputs.sort((a, b) => b.estimatedTokens - a.estimatedTokens)

  return {
    transcriptPath,
    exists: true,
    windowTokens,
    calls,
    peakInputTokens,
    peakRatio: windowTokens > 0 ? Number((peakInputTokens / windowTokens).toFixed(4)) : 0,
    totalOutputTokens,
    breakdown,
    topToolOutputs: toolOutputs.slice(0, 10),
  }
}

/** Format a concise, plain-English window measurement summary (no cost/price fields). */
export function formatContextReport(report) {
  if (!report.exists) return `No transcript found at ${report.transcriptPath}`
  const pct = (report.peakRatio * 100).toFixed(1)
  const lines = [
    `Context Window Report (${report.calls.length} model call(s))`,
    `Peak window: ${report.peakInputTokens.toLocaleString()} / ${report.windowTokens.toLocaleString()} tokens (${pct}%)`,
    `Breakdown (est.): tool_results=${report.breakdown.toolResultTokens}, user=${report.breakdown.userTokens}, assistant=${report.breakdown.assistantTokens}, system=${report.breakdown.systemTokens}`,
  ]
  if (report.topToolOutputs.length > 0) {
    lines.push('Top tool-output consumers:')
    for (const item of report.topToolOutputs.slice(0, 5)) {
      lines.push(`  - ${item.tool}: ~${item.estimatedTokens.toLocaleString()} tokens (${item.chars.toLocaleString()} chars)`)
    }
  }
  return lines.join('\n')
}
