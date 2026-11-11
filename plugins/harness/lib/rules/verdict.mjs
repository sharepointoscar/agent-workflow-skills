/**
 * What the harness says when a rule is broken.
 *
 * The same three lines for every finding, so an agent that is refused always
 * reads the rule's name, the rule itself word for word, what it did that
 * broke it, and what to do instead.
 */

import { RULES } from './catalog.mjs'

/** The findings, each as its rule quoted, what was found and what to do instead. */
export function explain(findings) {
  return findings.map(({ rule, found, instead }) => [`Rule \`${rule}\`: "${RULES[rule].text}"`, `Found: ${found}`, `Instead: ${instead}`].join('\n')).join('\n\n')
}

/** What an agent reads in place of the result of a command that was refused. */
export function commandRefused(findings) {
  return `Refused by the harness: this command was not run.\n\n${explain(findings)}`
}
