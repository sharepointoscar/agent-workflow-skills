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

import { rulesStopHook } from '../lib/rules/hook.mjs'

rulesStopHook()
