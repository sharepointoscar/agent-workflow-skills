/**
 * The handoff line: how an independent agent tells the harness what it found.
 *
 * QA fixes, review findings and rule violations are judgements, so no
 * transcript holds them as numbers. The agent that made the judgement states
 * them on the last line of its handoff, in one fixed format, and the receipt
 * reads that line. The format is defined here and nowhere else.
 *
 *   HARNESS-HANDOFF qa_fixes=<n|na> review_findings=<n|na> rule_violations=<n|na>
 *
 * - It is the last non-empty line of the agent's final message.
 * - All three keys are present, in this order, separated by one space.
 * - `<n>` is a whole number, zero or more. `na` means the agent did not
 *   measure that count, which is not the same as zero.
 */

export const HANDOFF_PREFIX = 'HARNESS-HANDOFF'
export const HANDOFF_KEYS = ['qa_fixes', 'review_findings', 'rule_violations']
export const HANDOFF_FORMAT = `${HANDOFF_PREFIX} ${HANDOFF_KEYS.map((key) => `${key}=<n|na>`).join(' ')}`

const LINE = new RegExp(`^${HANDOFF_PREFIX} ${HANDOFF_KEYS.map((key) => `${key}=(\\d{1,6}|na)`).join(' ')}$`)
const CODE_FENCE = /^(`{3,}|~{3,})\w*$/

/**
 * The counts on the last line of `text`, as
 * `{ qa_fixes, review_findings, rule_violations }` with `null` for `na`, or
 * `null` when the text does not end with a handoff line.
 *
 * Backticks or asterisks around the line and a code fence closing after it are
 * looked past, because agents format. Nothing else is: a line that is not
 * last, or not exactly in the format, is not a handoff.
 */
export function parseHandoff(text) {
  if (typeof text !== 'string') return null
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !CODE_FENCE.test(line))
  if (!lines.length) return null
  const match = LINE.exec(lines[lines.length - 1].replace(/^[`*]+|[`*]+$/g, '').trim())
  if (!match) return null
  return Object.fromEntries(HANDOFF_KEYS.map((key, i) => [key, match[i + 1] === 'na' ? null : Number(match[i + 1])]))
}

/** The line for the counts given; a count that is `null` or missing is written `na`. */
export function formatHandoff(counts) {
  return `${HANDOFF_PREFIX} ${HANDOFF_KEYS.map((key) => `${key}=${Number.isInteger(counts?.[key]) && counts[key] >= 0 ? counts[key] : 'na'}`).join(' ')}`
}

/**
 * The totals over every handoff given: for each count, the sum of what the
 * agents measured, or `null` when no agent measured it.
 */
export function totalHandoffs(handoffs) {
  return Object.fromEntries(
    HANDOFF_KEYS.map((key) => {
      const measured = handoffs.map((handoff) => handoff?.[key]).filter((value) => Number.isInteger(value))
      return [key, measured.length ? measured.reduce((sum, value) => sum + value, 0) : null]
    }),
  )
}
