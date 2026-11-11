#!/usr/bin/env node
/**
 * The rules hook for the end of a turn. Runs on `Stop` and `SubagentStop` and
 * sends the agent back to work when the turn would end with a mechanical rule
 * broken. The agent reads the rule, quoted, as its next instruction.
 *
 * An agent is sent back once per turn. Claude Code marks the stop that follows
 * a send-back with `stop_hook_active`, and that stop is let through whatever
 * state things are in: a rule that cannot be satisfied must not keep a person
 * from getting their turn back.
 *
 * It is a guard: if it breaks, the turn ends and the reason is one line in
 * `<harness home>/logs/errors.log`.
 */

import { logError } from '../lib/home.mjs'
import { guard, pass, sendBack, tellPerson } from '../lib/hook.mjs'
import { STOP_CHECKS } from '../lib/rules/stop.mjs'
import { judge, turnSentBack, turnWarned } from '../lib/rules/verdict.mjs'

guard('rules-stop', (input) => {
  if (input.stop_hook_active === true) return pass()
  // Claude Code also runs agents of its own (prompt suggestions, side
  // questions) and reports their stop as a subagent's, with no agent type.
  // They do no work for a person, so no rule is held against them.
  if (input.hook_event_name === 'SubagentStop' && !input.agent_type) return pass()

  // One check that breaks must not switch the others off.
  const findings = []
  for (const check of STOP_CHECKS) {
    try {
      findings.push(...check(input))
    } catch (error) {
      logError('rules-stop', error, { event: input.hook_event_name ?? null, check: check.name })
    }
  }
  if (!findings.length) return pass()

  const verdict = judge(findings, input.cwd ?? process.cwd())
  if (verdict.blocked.length) return sendBack(turnSentBack(verdict))
  if (verdict.warned.length) return tellPerson(turnWarned(verdict))
  return pass()
})
