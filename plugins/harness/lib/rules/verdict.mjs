/**
 * What is done about a broken rule, and what the harness says about it.
 *
 * A check only finds. Here each finding is sorted by the mode its rule has in
 * the person's settings, and the words are put together: the same three lines
 * for every finding, so an agent always reads the rule's name, the rule itself
 * word for word, what it did that broke it, and what to do instead.
 */

import { readConfig } from '../config.mjs'
import { readRootFile } from '../gates/root-settings.mjs'
import { logError, tildify } from '../home.mjs'
import { lessonsForNaming, ruleLessonLines } from '../lesson.mjs'
import { RULES, ruleModes } from './catalog.mjs'

/**
 * Sort `findings` by the mode of each one's rule, for the place a session is
 * working in.
 *
 * Returns `{ blocked, warned, unchecked, problems, files }`. Findings of a
 * rule that is `off` are dropped. `unchecked` holds the findings marked as
 * not checked, because git gave no answer, of a rule that is not `off`. `problems` is what is wrong with the settings, as
 * sentences, each already in the error log: a settings file that was ignored,
 * or a setting that could not be used. Wrong settings never soften a rule, so
 * the sentences go into whatever is said about the findings, where the person
 * who expected a rule to be off will meet them. `files` is where the settings
 * were read from, so that text can say which files to look in.
 *
 * `root` is the root-owned settings file as `readRootFile()` reads it: the
 * only file a rule is softened or switched off in. Left out, none is read.
 */
export function judge(findings, cwd, root = readRootFile(null)) {
  const { own, problems: fromFiles, files: read } = readConfig(cwd)
  const files = { root: root.file, ...read }
  const ruled = ruleModes({ ...own, root: root.counts ? root.settings : null }, files)
  const { modes } = ruled
  const fromRules = [...root.problems, ...ruled.problems]
  for (const problem of fromRules) logError('rules', new Error(problem), { files })
  const checked = findings.filter((finding) => !finding.unchecked)
  return {
    blocked: checked.filter((finding) => modes[finding.rule] === 'block'),
    warned: checked.filter((finding) => modes[finding.rule] === 'warn'),
    unchecked: findings.filter((finding) => finding.unchecked && modes[finding.rule] !== 'off'),
    problems: [...fromFiles, ...fromRules],
    files,
  }
}

/**
 * The findings, each as its rule quoted, what was found and what to do
 * instead. Given `lessons`, a refusal also names each lesson that points at
 * the rule, so the agent reads which failure the rule is there to stop (#15).
 */
function explain(findings, lessons = []) {
  return findings.map(({ rule, found, instead }) => [`Rule \`${rule}\`: "${RULES[rule].text}"`, `Found: ${found}`, `Instead: ${instead}`, ...ruleLessonLines(lessons, rule)].join('\n')).join('\n\n')
}

/**
 * The lessons a refusal names, or none. Naming a lesson never stops a
 * refusal: the rules hook lets a command through when it breaks, so whatever
 * goes wrong in reading the lessons is caught here, the reason goes to the
 * error log, and the refusal stands without them.
 */
function lessonsToName() {
  try {
    return lessonsForNaming()
  } catch (error) {
    logError('rules', error, { note: 'a refusal was made without naming its lessons' })
    return []
  }
}

/**
 * What is wrong with the settings; empty when nothing is. An agent is asked to
 * pass it on. A person reading it themselves is not.
 */
function settingsNote({ problems, files }, forAgent = true) {
  if (!problems.length) return ''
  const named = [files.root, files.person, files.repo].filter(Boolean).map(tildify)
  const read = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named.join('')
  return `\n\nThe harness settings have a mistake, and a setting that cannot be used never switches a rule off or softens it.${forAgent ? ' Tell the person.' : ''} Settings are read from ${read}.\n${problems.map((problem) => `- ${problem}`).join('\n')}`
}

/** What an agent reads in place of the result of a command that was refused. */
export function commandRefused(verdict) {
  const also = verdict.warned.length ? `\n\nAlso found, and not what stopped the command, because the rule is set to warn:\n\n${explain(verdict.warned)}` : ''
  return `Refused by the harness: this command was not run.\n\n${explain(verdict.blocked, lessonsToName())}${also}${settingsNote(verdict)}`
}

/** What an agent and the person read about a command that broke a rule set to warn. */
export function commandWarned(verdict) {
  return `Harness warning: this command was not stopped, because the rule it breaks is set to warn.\n\n${explain(verdict.warned)}${settingsNote(verdict)}`
}

/** What an agent reads as its next instruction when its turn is not allowed to end. */
export function turnSentBack(verdict) {
  const also = verdict.warned.length ? `\n\nAlso found, and not what holds the turn, because the rule is set to warn:\n\n${explain(verdict.warned)}` : ''
  return `Sent back by the harness: the turn has not ended.\n\n${explain(verdict.blocked, lessonsToName())}${also}${settingsNote(verdict)}`
}

/**
 * What the person is shown when a turn ends still breaking a rule after its
 * agent was sent back once: one line for each rule, naming it and what was
 * left. The agent has stopped and reads nothing.
 */
export function turnEndedBroken(verdict) {
  return verdict.blocked
    .map(({ rule, found }) => {
      const [first, ...rest] = found.split('\n').map((line) => line.trim()).filter(Boolean)
      return `Harness: the turn ended with the rule \`${rule}\` still broken after the agent was sent back once: ${[first, rest.join(', ')].filter(Boolean).join(' ')}`
    })
    .join('\n')
}

/** What the person is shown about the end-of-turn rules that could not be checked: one line each. */
export function turnUnchecked(verdict) {
  return verdict.unchecked.map(({ rule, found }) => `Harness: the rule \`${rule}\` was not checked when the turn ended, because ${found}.`).join('\n')
}

/** What the person is shown when a turn ended with a rule set to warn broken. The agent has stopped and reads nothing. */
export function turnWarned(verdict) {
  return `Harness warning: the turn ended with a rule broken, because the rule is set to warn.\n\n${explain(verdict.warned)}${settingsNote(verdict, false)}`
}
