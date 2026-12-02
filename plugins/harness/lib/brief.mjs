/**
 * #23 · Subagent brief-shape validator.
 *
 * Checks a subagent brief before the subagent starts (Claude Code `Agent` or
 * Google Antigravity `invoke_subagent` via `lib/antigravity.mjs`). A brief
 * missing any required field (`Mission`, `Files`, `Tests`, `Escalation`) is
 * refused by name so the subagent never has to guess scope, verification, or
 * when to escalate.
 */

export const REQUIRED_BRIEF_FIELDS = Object.freeze([
  { key: 'mission', label: 'Mission', aliases: ['mission', 'goal', 'objective', 'task'] },
  { key: 'files', label: 'Files', aliases: ['files', 'scope', 'paths', 'target files'] },
  { key: 'tests', label: 'Tests', aliases: ['tests', 'verification', 'verify', 'checks', 'acceptance'] },
  { key: 'escalation', label: 'Escalation', aliases: ['escalation', 'escalate', 'blockers', 'stop conditions'] },
])

export const OPTIONAL_BRIEF_FIELDS = Object.freeze(['Role', 'Tools', 'Context', 'Handoff'])

/** Match Markdown headings (`## Mission`), bold labels (`**Mission:**`), or plain `Mission:` lines with non-empty content. */
function hasField(brief, aliases) {
  for (const alias of aliases) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // Heading with content on the next non-blank line
    const headingRx = new RegExp(`^#{1,6}\\s+${escaped}\\b[^\\n]*\\n+(?:\\s*\\n)*\\s*\\S`, 'im')
    if (headingRx.test(brief)) return true
    // Inline or bulleted label (`- **Mission:** ...` or `Mission: ...`) with non-empty text
    const labelRx = new RegExp(`^(?:[-*]\\s*)?(?:\\*\\*)?${escaped}(?:\\*\\*)?\\s*:\\s*\\S`, 'im')
    if (labelRx.test(brief)) return true
  }
  return false
}

/**
 * Inspect `brief` text and return `{ valid, missing, present }`.
 * `missing` lists canonical field labels (e.g. `['Files', 'Escalation']`).
 */
export function validateBrief(brief) {
  if (typeof brief !== 'string' || brief.trim() === '') {
    return {
      valid: false,
      missing: REQUIRED_BRIEF_FIELDS.map((f) => f.label),
      present: [],
    }
  }
  const present = []
  const missing = []
  for (const field of REQUIRED_BRIEF_FIELDS) {
    if (hasField(brief, field.aliases)) present.push(field.label)
    else missing.push(field.label)
  }
  return { valid: missing.length === 0, missing, present }
}

/** Format a clear refusal message naming every missing field. */
export function briefRefusalMessage(missing, subagentType) {
  const who = subagentType ? ` (${subagentType})` : ''
  return [
    `Refused by the harness: subagent brief${who} is missing required contract field(s): ${missing.join(', ')}.`,
    '',
    'Include explicit sections or labels for every required field before launching the subagent:',
    '- Mission: concrete outcome and acceptance criteria',
    '- Files: exact paths/scope owned (or read-only scope)',
    '- Tests: verification commands or evidence required',
    '- Escalation: blockers or ambiguity that must stop and return to the orchestrator',
  ].join('\n')
}
