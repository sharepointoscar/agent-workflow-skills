/**
 * The rules hooks, as functions: `hooks/rules-tool.mjs` is `rulesToolHook()`
 * and nothing else, and `hooks/rules-stop.mjs` is `rulesStopHook()`. What
 * each hook is for is said in its script.
 *
 * They are functions so that the tests can start the same hooks with the one
 * thing a test cannot have for real handed in: the root-owned settings file
 * (`lib/gates/root-settings.mjs`), the only place a rule is softened or
 * switched off. Each script hands its hook the one fixed path,
 * `ROOT_SETTINGS_FILE`. Nothing here reads an environment variable or an
 * argument of the process.
 */

import { readRootFile } from '../gates/root-settings.mjs'
import { logError } from '../home.mjs'
import { denyToolCall, guard, pass, sendBack, tellPerson, warnToolCall } from '../hook.mjs'
import { gitSilence } from './ask.mjs'
import { invocations } from './command.mjs'
import { STOP_CHECKS } from './stop.mjs'
import { TOOL_CHECKS } from './tool.mjs'
import { commandRefused, commandWarned, judge, turnEndedBroken, turnSentBack, turnUnchecked, turnWarned } from './verdict.mjs'

/**
 * Read one Bash call from stdin, answer it, and exit 0. `rootFile` is the
 * root-owned settings file, read through the checks the gates use, and only
 * for a command a rule is about; `null` reads none, so no rule is softened.
 * `ownerOf` is that file's owner check, left to the system's but for a test.
 */
export function rulesToolHook(rootFile = null, ownerOf = undefined) {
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
    const verdict = judge(findings, cwd, readRootFile(rootFile, ownerOf))
    if (verdict.blocked.length) return denyToolCall(commandRefused(verdict))
    if (verdict.warned.length) return warnToolCall(commandWarned(verdict))
    return pass()
  })
}

/** Read one stop from stdin, answer it, and exit 0. `rootFile` and `ownerOf` are as `rulesToolHook()` takes them. */
export function rulesStopHook(rootFile = null, ownerOf = undefined) {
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

    const verdict = judge(findings, input.cwd ?? process.cwd(), readRootFile(rootFile, ownerOf))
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
}
