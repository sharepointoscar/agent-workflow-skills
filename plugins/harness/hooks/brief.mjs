#!/usr/bin/env node
/**
 * #23 · PreToolUse brief-shape gate for subagents (`Agent` on Claude Code,
 * `invoke_subagent` on Google Antigravity via `lib/antigravity.mjs`).
 */

import { briefRefusalMessage, validateBrief } from '../lib/brief.mjs'
import { denyToolCall, guard, pass } from '../lib/hook.mjs'

guard('brief', (input) => {
  if (input.hook_event_name !== 'PreToolUse') return pass()
  if (input.tool_name !== 'Agent') return pass()

  const prompt = input.tool_input?.prompt
  const subagentType = input.tool_input?.subagent_type || ''
  const result = validateBrief(prompt)
  if (result.valid) return pass()

  return denyToolCall(briefRefusalMessage(result.missing, subagentType))
})
