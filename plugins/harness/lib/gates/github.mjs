/**
 * The gates about GitHub, through the `gh` CLI: merging a pull request,
 * closing an issue, opening a pull request.
 *
 * A `gh` command is known by the words that are its command, wherever flags
 * sit among them: `gh pr merge 12`, `gh pr --repo o/r merge 12`. What is read
 * is the command gh itself would run, so `gh pr new`, which gh takes for
 * `gh pr create`, is the same gate, and a search for the word "merge" is not.
 */

import { found, unjudged } from './finding.mjs'

/** The flags that may stand ahead of gh's command words and take the next word as their value. */
const TAKES_VALUE_AHEAD = new Set(['-R', '--repo'])

/**
 * The words after `gh` that are its command and arguments: neither a flag nor
 * the value of `-R` or `--repo`. Only the first words matter here, and those
 * two flags are the only ones gh takes ahead of them.
 */
function namedWords(args) {
  const named = []
  for (let i = 0; i < args.length; i += 1) {
    const { text } = args[i]
    if (TAKES_VALUE_AHEAD.has(text)) i += 1
    else if (!text.startsWith('-')) named.push(args[i])
  }
  return named
}

/** The gates a `gh <group> <command>` belongs to. */
const COMMANDS = {
  pr: { merge: 'pr-merge', create: 'pr-create', new: 'pr-create' },
  issue: { close: 'issue-close' },
}
const gatesOf = (...groups) => [...new Set(groups.flatMap((actions) => Object.values(actions)))]

/**
 * The findings of every GitHub gate for one command, which is known to be a
 * `gh` command. Never throws.
 */
export function githubGates(command) {
  const [group, action] = namedWords(command.args)
  if (!group) return []

  // `gh "$GROUP" …` or `gh pr "$ACTION"`: the command is made when the line runs, and may be any of the gated ones.
  if (!group.exact) return unjudged(gatesOf(...Object.values(COMMANDS)), command, "gh's command is made when the line runs, so it cannot be told apart from a merge, a close or a new pull request.")
  const actions = COMMANDS[group.text]
  if (!actions || !action) return []
  if (!action.exact) return unjudged(gatesOf(actions), command, `what \`gh ${group.text}\` is asked to do is made when the line runs, so it cannot be told apart from a gated command.`)

  const gate = actions[action.text]
  return gate ? found(gate, command) : []
}
