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

import { rulesToolHook } from '../lib/rules/hook.mjs'

rulesToolHook()
