#!/usr/bin/env node
/**
 * The rules hook for the end of a turn. Runs on `Stop` and `SubagentStop` and
 * sends the agent back to work when the turn would end with a mechanical rule
 * broken. The agent reads the rule, quoted, as its next instruction.
 *
 * An agent is sent back once per turn. Claude Code marks the stop that follows
 * a send-back with `stop_hook_active`, and that stop is let through whatever
 * state things are in: a rule that cannot be satisfied must not keep a person
 * from getting their turn back. The person is told, one line for each rule
 * still broken, what was left.
 *
 * A rule that needs git and gets no answer never holds the turn: the turn
 * ends and the person is told what was not checked. If the hook itself
 * breaks, the turn ends and the reason is one line in
 * `<harness home>/logs/errors.log`.
 */

import { logError } from '../lib/home.mjs'
import { guard, pass, sendBack, tellPerson } from '../lib/hook.mjs'
import { gitSilence } from '../lib/rules/ask.mjs'
import { STOP_CHECKS } from '../lib/rules/stop.mjs'
import { judge, turnEndedBroken, turnSentBack, turnUnchecked, turnWarned } from '../lib/rules/verdict.mjs'

guard('rules-stop', (input) => {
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
  if (gitSilence()) logError('rules-stop', new Error(gitSilence()), { event: input.hook_event_name ?? null })
  if (!findings.length) return pass()

  const verdict = judge(findings, input.cwd ?? process.cwd())
  const unchecked = verdict.unchecked.length ? turnUnchecked(verdict) : null
  // The stop after a send-back: the turn ends, and the person learns what is still wrong.
  if (input.stop_hook_active === true) {
    const told = [verdict.blocked.length ? turnEndedBroken(verdict) : null, unchecked].filter(Boolean).join('\n')
    return told ? tellPerson(told) : pass()
  }
  if (verdict.blocked.length) return { ...sendBack(turnSentBack(verdict)), ...(unchecked ? tellPerson(unchecked) : {}) }
  if (verdict.warned.length) return tellPerson([turnWarned(verdict), unchecked].filter(Boolean).join('\n\n'))
  if (unchecked) return tellPerson(unchecked)
  return pass()
})
