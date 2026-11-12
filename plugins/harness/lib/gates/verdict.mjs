/**
 * What is done about a command a gate holds, and what the harness says.
 *
 * A gate only finds. Here each finding is sorted by the mode of its gate, and
 * the words are put together: the same lines for every finding, so a person
 * at a prompt and an agent reading a refusal always meet the gate's name, the
 * gate itself word for word, and the command that met it.
 */

import { logError, tildify } from '../home.mjs'
import { GATES } from './catalog.mjs'

/**
 * Sort `findings` by the mode of each one's gate, as `settings` has it for
 * the repository the command runs in.
 *
 * Returns `{ refused, held, problems, files }`. A finding of a gate that is
 * switched off is dropped. A finding the gate could not judge is held,
 * whatever the gate's mode: there is not enough known to refuse it, and too
 * little to let it through. The same finding twice is reported once.
 * `problems` are the settings that were ignored, for the repositories of the
 * findings that are kept.
 */
export function decide(findings, settings) {
  const verdict = { refused: [], held: [], problems: [], files: null }
  const seen = new Set()
  for (const finding of findings) {
    const key = `${finding.gate}\n${finding.found}\n${finding.unjudged ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    const mode = settings.modeOf(finding.gate, finding.dir)
    if (mode === 'off') continue
    if (mode === 'block' && !finding.unjudged) verdict.refused.push(finding)
    else verdict.held.push(finding)
    const { problems, files } = settings.for(finding.dir)
    verdict.files ??= files
    for (const problem of problems) if (!verdict.problems.includes(problem)) verdict.problems.push(problem)
  }
  return verdict
}

/**
 * What the harness adds when a settings file holds something it could not
 * use, so that a gate nobody meant to be on, or one that was meant to be
 * softer, is explained where it bites.
 */
function settingsNote({ problems, files }) {
  if (!problems.length) return ''
  const paths = [files?.root, files?.person, files?.repo].filter(Boolean).map(tildify)
  const read = paths.length > 2 ? `${paths.slice(0, -1).join(', ')} and ${paths.at(-1)}` : paths.join(' and ')
  return `\n\nThe harness settings have a mistake, and a setting that cannot be used never switches a gate off or softens it. Tell the person. Settings are read from ${read}.\n${problems.map((problem) => `- ${problem}`).join('\n')}`
}

/** The findings, each as its gate quoted, what was found, and what is known about it. */
function explain(findings, { withInstead }) {
  return findings
    .map(({ gate, found, unjudged, instead = GATES[gate].instead }) => {
      const lines = [`Gate \`${gate}\`: "${GATES[gate].text}"`, `Found: ${found}`]
      if (unjudged) lines.push(`Could not be judged: ${unjudged} A gate that cannot tell holds the command for a person rather than let it through.`)
      else if (withInstead && instead) lines.push(`Instead: ${instead}`)
      return lines.join('\n')
    })
    .join('\n\n')
}

/** What was refused, said as what it is: a Bash command, or a file one of the file tools was about to write. */
export const COMMAND_NOT_RUN = 'this command was not run'
export const FILE_NOT_WRITTEN = 'this file was not written'

/** What an agent reads in place of the result of a call that was refused. `notDone` is one of the two above. */
export function commandRefused(verdict, notDone = COMMAND_NOT_RUN) {
  const also = verdict.held.length ? `\n\nAlso on this line, and held for a person's approval once nothing on it is refused:\n\n${explain(verdict.held, { withInstead: false })}` : ''
  return `Refused by the harness: ${notDone}.\n\n${explain(verdict.refused, { withInstead: true })}${also}${settingsNote(verdict)}`
}

/**
 * What a person reads in the approval prompt for a command that is held. In a
 * run with nobody there to answer, Claude Code does not run the command and
 * the agent reads the same words in place of a result, so the last lines are
 * for the agent.
 */
export function commandHeld(verdict) {
  const said = [
    "Held by the harness for a person's approval.",
    explain(verdict.held, { withInstead: false }),
    'Approve and the command runs as written. Decline, or leave it unanswered in a run with nobody there, and it does not run.',
    'To an agent reading this in place of a result: the command did not run, and that is not a failure to work around. Do not reach the same result another way. Say that it is waiting for a person.',
  ].join('\n\n')
  return `${said}${settingsNote(verdict)}`
}

/**
 * What the hook answers for the findings of one tool call: `{ decision,
 * reason }`, with `decision` one of `'deny'`, `'ask'` or `null` for no answer
 * at all. `notDone` says what a refusal stopped: see `commandRefused`.
 *
 * A refusal wins over a prompt. This is called only once a gate has
 * recognised a command, so nothing here lets the command through because
 * something broke: a fault in reading the settings or in putting the words
 * together is logged, and the command is held for a person.
 */
export function answerFor(findings, settings, notDone = COMMAND_NOT_RUN) {
  if (!findings.length) return { decision: null, reason: null }
  try {
    const verdict = decide(findings, settings)
    if (verdict.refused.length) return { decision: 'deny', reason: commandRefused(verdict, notDone) }
    if (verdict.held.length) return { decision: 'ask', reason: commandHeld(verdict) }
    return { decision: null, reason: null }
  } catch (error) {
    logError('gates', error, { gates: findings.map((finding) => finding.gate) })
    const gates = [...new Set(findings.map((finding) => `\`${finding.gate}\``))].join(', ')
    return { decision: 'ask', reason: `Held by the harness for a person's approval.\n\nThis command met ${gates}, and the harness failed while working out what to do about it (${error.message}), so it is held rather than let through. The fault is in the harness error log.` }
  }
}
