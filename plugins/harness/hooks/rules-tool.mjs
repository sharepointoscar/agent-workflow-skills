#!/usr/bin/env node
/**
 * The rules hook for tool calls. Runs on `PreToolUse` for Bash, in the session
 * and in every subagent, and refuses a command that breaks a mechanical rule
 * before it runs. The agent is handed the rule, quoted, in place of a result.
 *
 * It reads the command line and nothing else: see `lib/rules/command.mjs` for
 * what it can and cannot see. A command no rule is about gets no answer at
 * all, so Claude Code treats it exactly as it would without the harness.
 *
 * It is a guard: if it breaks, the command proceeds and the reason is one line
 * in `<harness home>/logs/errors.log`.
 */

import { logError } from '../lib/home.mjs'
import { denyToolCall, guard, pass } from '../lib/hook.mjs'
import { invocations } from '../lib/rules/command.mjs'
import { TOOL_CHECKS } from '../lib/rules/tool.mjs'
import { commandRefused } from '../lib/rules/verdict.mjs'

guard('rules-tool', (input) => {
  const line = input.tool_name === 'Bash' ? input.tool_input?.command : null
  if (typeof line !== 'string') return pass()

  const calls = invocations(line, input.cwd ?? process.cwd())
  if (!calls.length) return pass()

  // One check that breaks must not switch the others off.
  const findings = []
  for (const check of TOOL_CHECKS) {
    try {
      findings.push(...check(calls))
    } catch (error) {
      logError('rules-tool', error, { event: input.hook_event_name ?? null, check: check.name })
    }
  }
  return findings.length ? denyToolCall(commandRefused(findings)) : pass()
})
