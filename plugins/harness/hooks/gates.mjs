#!/usr/bin/env node
/**
 * The gates hook. Runs on `PreToolUse` for Bash, in the session and in every
 * subagent, and holds a command whose cost falls on the person when it was a
 * mistake. A gate set to `ask` makes Claude Code prompt the person, in any
 * permission mode, bypass included; with nobody there to answer, the command
 * does not run. A gate set to `block` refuses the command, and there is
 * nothing to approve. The gates and the modes they ship with are in
 * `lib/gates/catalog.mjs`; who may change a mode is in `lib/gates/settings.mjs`.
 *
 * It reads the command line and nothing else: see `lib/gates/commands.mjs`
 * for what it can and cannot see. A command no gate is about gets no answer
 * at all, so Claude Code treats it exactly as it would without the harness.
 *
 * It is an authorization gate, so which way it fails depends on what it
 * already knows. Before a command has been recognised as gated, a fault lets
 * the command proceed and is one line in `<harness home>/logs/errors.log`,
 * as with every `guard`. Once a gate has recognised a command, nothing lets
 * it through unasked: a gate that cannot judge it, and a fault in putting the
 * answer together, both hold it for a person.
 */

import { logError } from '../lib/home.mjs'
import { askToolCall, denyToolCall, guard, pass } from '../lib/hook.mjs'
import { findingsFor } from '../lib/gates/judge.mjs'
import { Settings } from '../lib/gates/settings.mjs'
import { commandHeld, commandRefused, decide } from '../lib/gates/verdict.mjs'

guard('gates', (input) => {
  const line = input.tool_name === 'Bash' ? input.tool_input?.command : null
  if (typeof line !== 'string') return pass()

  const settings = new Settings()
  const findings = findingsFor(line, input.cwd ?? process.cwd(), settings)
  if (!findings.length) return pass()

  try {
    const verdict = decide(findings, settings)
    if (verdict.refused.length) return denyToolCall(commandRefused(verdict))
    if (verdict.held.length) return askToolCall(commandHeld(verdict))
    return pass()
  } catch (error) {
    logError('gates', error, { event: input.hook_event_name ?? null, gates: findings.map((finding) => finding.gate) })
    const gates = [...new Set(findings.map((finding) => `\`${finding.gate}\``))].join(', ')
    return askToolCall(`Held by the harness for a person's approval. This command met ${gates}, and the harness failed while working out what to do about it (${error.message}), so it is held rather than let through. The fault is in the harness error log.`)
  }
})
