/**
 * #24 · Context selection and deterministic head+tail output trimming.
 *
 * Keeps what applies to the task in hand under a strict token budget and
 * trims or drops bulky middle output and unrelated material so the context
 * window is not spent on noise.
 */

import { estimateTokens } from './context-measure.mjs'

export const DEFAULT_MAX_TOOL_CHARS = 12_000
export const DEFAULT_HEAD_CHARS = 4_000
export const DEFAULT_TAIL_CHARS = 6_000

/**
 * Deterministically trim oversized tool output while preserving both the
 * opening header (`headChars`) and final error/summary (`tailChars`).
 */
export function trimToolOutput(
  text,
  {
    maxChars = DEFAULT_MAX_TOOL_CHARS,
    headChars = DEFAULT_HEAD_CHARS,
    tailChars = DEFAULT_TAIL_CHARS,
  } = {},
) {
  const raw = String(text ?? '')
  if (raw.length <= maxChars) {
    return { text: raw, trimmed: false, originalChars: raw.length, removedChars: 0 }
  }
  const safeHead = Math.min(headChars, Math.floor(maxChars * 0.45))
  const safeTail = Math.min(tailChars, maxChars - safeHead)
  const removedChars = raw.length - safeHead - safeTail
  const removedTokens = estimateTokens('x'.repeat(removedChars))
  const marker = `\n\n[... harness trimmed ${removedChars.toLocaleString()} chars (~${removedTokens.toLocaleString()} tokens) from middle ...]\n\n`
  return {
    text: raw.slice(0, safeHead) + marker + raw.slice(raw.length - safeTail),
    trimmed: true,
    originalChars: raw.length,
    removedChars,
  }
}

function relevanceScore(item, keywords) {
  if (item.pinned) return 10_000
  let score = Number(item.priority) || 0
  if (typeof item.recency === 'number') score += item.recency
  if (keywords.length > 0) {
    const haystack = `${item.id || ''} ${item.path || ''} ${item.content || ''}`.toLowerCase()
    for (const kw of keywords) {
      if (kw && haystack.includes(kw)) score += 20
    }
  }
  return score
}

/**
 * Select and pack context items (`{ id, content, path?, pinned?, priority?, recency? }`)
 * into `budgetTokens`, prioritizing pinned and task-relevant items and
 * trimming or dropping the rest.
 */
export function selectContextItems(items, { budgetTokens = 16_000, taskKeywords = [] } = {}) {
  const normalizedKeywords = taskKeywords
    .map((k) => String(k || '').trim().toLowerCase())
    .filter((k) => k.length >= 2)

  const scored = items.map((item, idx) => ({
    item,
    idx,
    score: relevanceScore(item, normalizedKeywords),
    tokens: estimateTokens(item.content),
  }))

  // Pinned first, then highest relevance score, then original order for determinism.
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx)

  const kept = []
  const trimmed = []
  const dropped = []
  let usedTokens = 0

  for (const entry of scored) {
    const remaining = budgetTokens - usedTokens
    if (remaining <= 0) {
      dropped.push({ id: entry.item.id, tokens: entry.tokens, reason: 'over_budget' })
      continue
    }

    if (entry.tokens <= remaining) {
      kept.push({ id: entry.item.id, tokens: entry.tokens, content: entry.item.content })
      usedTokens += entry.tokens
      continue
    }

    // If meaningful room remains (>= 250 tokens), trim to fit instead of dropping completely.
    if (remaining >= 250) {
      const charBudget = remaining * 4
      const cut = trimToolOutput(entry.item.content, {
        maxChars: charBudget,
        headChars: Math.floor(charBudget * 0.45),
        tailChars: Math.floor(charBudget * 0.45),
      })
      const newTokens = estimateTokens(cut.text)
      kept.push({ id: entry.item.id, tokens: newTokens, content: cut.text, trimmed: true })
      trimmed.push({
        id: entry.item.id,
        originalTokens: entry.tokens,
        keptTokens: newTokens,
      })
      usedTokens += newTokens
    } else {
      dropped.push({ id: entry.item.id, tokens: entry.tokens, reason: 'insufficient_remaining_budget' })
    }
  }

  return { kept, trimmed, dropped, usedTokens, budgetTokens }
}
