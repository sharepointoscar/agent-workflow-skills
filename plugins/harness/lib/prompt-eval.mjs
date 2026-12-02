/**
 * #23 · Prompt / Skill / Rule Regression Evaluator.
 *
 * Turns failing Claude Code or Antigravity `transcript.jsonl` traces into
 * replayable regression fixtures with plain-English pass/fail assertions, and
 * gates prompt/skill/rule wording changes on a measured improvement with zero
 * regressions (`KEEP` vs `REVERT`).
 */

import { readFileSync } from 'node:fs'

/**
 * Extract a replayable regression fixture from a JSONL transcript file (works
 * for both Claude Code and Antigravity transcript shapes).
 */
export function captureFixtureFromTranscript(transcriptPath, { id = 'fixture-1', name = 'Captured failure', assertions = [] } = {}) {
  const lines = readFileSync(transcriptPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)

  let prompt = ''
  const toolCalls = []
  let finalAnswer = ''

  for (const line of lines) {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const msg = entry?.message || entry
    if (!msg || typeof msg !== 'object') continue

    if (msg.role === 'user' && !prompt) {
      if (typeof msg.content === 'string') prompt = msg.content
      else if (Array.isArray(msg.content)) {
        const text = msg.content.find((b) => b?.type === 'text' && typeof b.text === 'string')
        if (text) prompt = text.text
      }
    }

    if (msg.role === 'assistant' && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block?.type === 'tool_use') {
          toolCalls.push({ name: block.name, args: block.input ?? {} })
        } else if (block?.type === 'text' && typeof block.text === 'string') {
          finalAnswer = block.text
        }
      }
    }
  }

  return {
    id,
    name,
    sourceTranscript: transcriptPath,
    prompt,
    observedToolCalls: toolCalls,
    observedFinalAnswer: finalAnswer,
    assertions,
  }
}

/**
 * Evaluate plain-English + structured assertions against a single run result
 * `{ output, toolCalls, tokens }`.
 */
export function evaluateAssertions(run, assertions = []) {
  const output = String(run?.output ?? '')
  const calls = Array.isArray(run?.toolCalls) ? run.toolCalls : []
  const callNames = calls.map((c) => (typeof c === 'string' ? c : c?.name || ''))
  const tokens = Number(run?.tokens) || 0

  const results = assertions.map((a) => {
    const label = a.description || a.statement || `${a.type}:${a.value}`
    let passed = false
    let detail = ''

    switch (a.type) {
      case 'must_contain': {
        passed = output.toLowerCase().includes(String(a.value).toLowerCase())
        detail = passed ? 'matched' : `output missing "${a.value}"`
        break
      }
      case 'must_not_contain': {
        passed = !output.toLowerCase().includes(String(a.value).toLowerCase())
        detail = passed ? 'absent' : `output unexpectedly contained "${a.value}"`
        break
      }
      case 'must_match': {
        const rx = new RegExp(a.value, a.flags || 'i')
        passed = rx.test(output)
        detail = passed ? 'matched regex' : `output did not match /${a.value}/`
        break
      }
      case 'must_call_tool': {
        passed = callNames.includes(a.value)
        detail = passed ? `called ${a.value}` : `tool "${a.value}" was never called`
        break
      }
      case 'must_not_call_tool': {
        passed = !callNames.includes(a.value)
        detail = passed ? `avoided ${a.value}` : `forbidden tool "${a.value}" was called`
        break
      }
      case 'max_tool_calls': {
        passed = calls.length <= Number(a.value)
        detail = `${calls.length} <= ${a.value}`
        break
      }
      case 'max_tokens': {
        passed = tokens <= Number(a.value)
        detail = `${tokens} <= ${a.value}`
        break
      }
      default:
        throw new Error(`Unsupported assertion type "${a.type}"`)
    }

    return { label, type: a.type, passed, detail }
  })

  const passedCount = results.filter((r) => r.passed).length
  return {
    passed: results.every((r) => r.passed),
    passedCount,
    totalCount: results.length,
    results,
  }
}

/**
 * Compare baseline vs. candidate evaluation runs across a suite of fixtures.
 *
 * A wording change is `KEEP` ONLY when:
 *   1. Zero regressions (no fixture that passed in baseline fails in candidate), AND
 *   2. Either pass count increased, OR (pass count tied at 100% AND tokens or tool calls measurably dropped).
 *
 * Also names the weakest failing assertion/fixture so refinement targets the real gap.
 */
export function compareRuns(baselineSuite, candidateSuite) {
  const baseById = new Map(baselineSuite.cases.map((c) => [c.id, c]))
  const regressions = []
  const improvements = []
  const failingAssertions = new Map()

  let basePassed = 0
  let candPassed = 0
  let baseTokens = 0
  let candTokens = 0
  let baseTools = 0
  let candTools = 0

  for (const cand of candidateSuite.cases) {
    const base = baseById.get(cand.id)
    if (!base) throw new Error(`Case "${cand.id}" missing from baseline suite`)

    if (base.passed) basePassed++
    if (cand.passed) candPassed++
    baseTokens += Number(base.tokens) || 0
    candTokens += Number(cand.tokens) || 0
    baseTools += Number(base.toolCallCount) || 0
    candTools += Number(cand.toolCallCount) || 0

    if (base.passed && !cand.passed) regressions.push(cand.id)
    if (!base.passed && cand.passed) improvements.push(cand.id)

    for (const r of cand.results || []) {
      if (!r.passed) {
        failingAssertions.set(r.label, (failingAssertions.get(r.label) || 0) + 1)
      }
    }
  }

  let weakestIngredient = null
  for (const [label, count] of failingAssertions.entries()) {
    if (!weakestIngredient || count > weakestIngredient.failures) {
      weakestIngredient = { assertion: label, failures: count }
    }
  }

  const total = candidateSuite.cases.length
  const passDelta = candPassed - basePassed
  const tokenDelta = candTokens - baseTokens
  const toolDelta = candTools - baseTools

  let decision = 'REVERT'
  let reason = 'No measured gain over baseline.'

  if (regressions.length > 0) {
    decision = 'REVERT'
    reason = `Regressed ${regressions.length} previously passing case(s): ${regressions.join(', ')}.`
  } else if (passDelta > 0) {
    decision = 'KEEP'
    reason = `Improved pass count by +${passDelta} (${basePassed}/${total} -> ${candPassed}/${total}) with zero regressions.`
  } else if (candPassed === total && (tokenDelta < 0 || toolDelta < 0)) {
    decision = 'KEEP'
    reason = `Maintained 100% pass rate (${candPassed}/${total}) with lower cost (tokens ${tokenDelta}, tool calls ${toolDelta}).`
  }

  return {
    decision,
    reason,
    baseline: { passed: basePassed, total, tokens: baseTokens, toolCalls: baseTools },
    candidate: { passed: candPassed, total, tokens: candTokens, toolCalls: candTools },
    deltas: { passed: passDelta, tokens: tokenDelta, toolCalls: toolDelta },
    improvements,
    regressions,
    weakestIngredient,
  }
}
