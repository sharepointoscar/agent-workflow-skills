/**
 * What is done about a command a gate holds, and what the harness says.
 *
 * A gate only finds. Here each finding is sorted by the mode of its gate, and
 * the words are put together: the same lines for every finding, so a person
 * at a prompt and an agent reading a refusal always meet the gate's name, the
 * gate itself word for word, and the command that met it.
 */

import { tildify } from '../home.mjs'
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
  const read = [files?.person, files?.repo].filter(Boolean).map(tildify).join(' and ')
  return `\n\nThe harness settings have a mistake, and a setting that cannot be used never switches a gate off or softens it. Tell the person. Settings are read from ${read}.\n${problems.map((problem) => `- ${problem}`).join('\n')}`
}

/** The findings, each as its gate quoted, what was found, and what is known about it. */
function explain(findings, { withInstead }) {
  return findings
    .map(({ gate, found, unjudged }) => {
      const lines = [`Gate \`${gate}\`: "${GATES[gate].text}"`, `Found: ${found}`]
      if (unjudged) lines.push(`Could not be judged: ${unjudged} A gate that cannot tell holds the command for a person rather than let it through.`)
      else if (withInstead && GATES[gate].instead) lines.push(`Instead: ${GATES[gate].instead}`)
      return lines.join('\n')
    })
    .join('\n\n')
}

/** What an agent reads in place of the result of a command that was refused. */
export function commandRefused(verdict) {
  const also = verdict.held.length ? `\n\nAlso on this line, and held for a person's approval once nothing on it is refused:\n\n${explain(verdict.held, { withInstead: false })}` : ''
  return `Refused by the harness: this command was not run.\n\n${explain(verdict.refused, { withInstead: true })}${also}${settingsNote(verdict)}`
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
