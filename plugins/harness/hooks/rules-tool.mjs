#!/usr/bin/env node
/**
 * The rules hook for tool calls. Runs on `PreToolUse` for Bash, in the session
 * and in every subagent, and refuses a command that breaks a mechanical rule
 * before it runs. The agent is handed the rule, quoted, in place of a result.
 * A rule a person set to `warn` lets the command run and says so to the agent
 * and the person; one set to `off` says nothing.
 *
 * It reads the command line and nothing else: see `lib/rules/command.mjs` for
 * what it can and cannot see. A command no rule is about gets no answer at
 * all, so Claude Code treats it exactly as it would without the harness.
 *
 * When git gives no answer, a rule that needs no git is still held, and a
 * command that needs git to be judged is refused with that reason. If the
 * hook itself breaks, the command proceeds and the reason is one line in
 * `<harness home>/logs/errors.log`.
 */

import { logError } from '../lib/home.mjs'
import { denyToolCall, guard, pass, warnToolCall } from '../lib/hook.mjs'
import { gitSilence } from '../lib/rules/ask.mjs'
import { invocations } from '../lib/rules/command.mjs'
import { TOOL_CHECKS } from '../lib/rules/tool.mjs'
import { commandRefused, commandWarned, judge } from '../lib/rules/verdict.mjs'

guard('rules-tool', (input) => {
  const line = input.tool_name === 'Bash' ? input.tool_input?.command : null
  if (typeof line !== 'string') return pass()

  const cwd = input.cwd ?? process.cwd()
  const calls = invocations(line, cwd)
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
  if (gitSilence()) logError('rules-tool', new Error(gitSilence()), { event: input.hook_event_name ?? null })
  if (!findings.length) return pass()

  // The settings are read only now, so a command no rule is about costs no more than reading it.
  const verdict = judge(findings, cwd)
  if (verdict.blocked.length) return denyToolCall(commandRefused(verdict))
  if (verdict.warned.length) return warnToolCall(commandWarned(verdict))
  return pass()
})
